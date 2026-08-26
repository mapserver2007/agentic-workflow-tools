import * as vscode from 'vscode';
import { readPathConfig } from './detect';
import {
  sessionIdFromProgressPath,
  shouldFollowFromProgressTail,
  sliceNewBytes,
} from './followActive';
import type { GateStateStore } from './state';
import { resolveTranscriptRoot } from './transcripts';

const MAX_PROGRESS_READ = 256 * 1024;

/** Debounced FileSystemWatcher — write path (artifacts + agent-transcripts). */
export class SkillKitWatcher implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private progressTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingProgressUri: vscode.Uri | null = null;
  private progressSizes = new Map<string, number>();
  private followInFlight: Promise<void> = Promise.resolve();
  private transcriptWatcher: vscode.FileSystemWatcher | undefined;
  private transcriptSessionId: string | null = null;
  private storeUnsub: (() => void) | undefined;
  private readonly debounceMs = 250;

  constructor(private readonly store: GateStateStore) {}

  start(): void {
    this.disposeWatchers();
    const folders = vscode.workspace.workspaceFolders;
    if (!folders?.length) return;

    const root = folders[0];
    const paths = readPathConfig();
    const patterns = [
      paths.reportsGlob,
      paths.artifactsGlob,
      `${paths.sessionDir}/*.json`,
      `${paths.sessionDir}/*.turns.jsonl`,
      `${paths.trackingDir}/tracker-*.md`,
      paths.reviewsGlob,
    ];

    for (const pattern of patterns) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(root, pattern),
      );
      const bump = () => this.scheduleDetectAndAppend();
      watcher.onDidCreate(bump, null, this.disposables);
      watcher.onDidChange(bump, null, this.disposables);
      watcher.onDidDelete(bump, null, this.disposables);
      this.disposables.push(watcher);
    }

    // progress.jsonl → Follow Active path (prompt → campaign).
    const progressWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(root, `${paths.sessionDir}/*.progress.jsonl`),
    );
    const onProgress = (uri: vscode.Uri) => this.scheduleProgressEvent(uri);
    progressWatcher.onDidCreate(onProgress, null, this.disposables);
    progressWatcher.onDidChange(onProgress, null, this.disposables);
    progressWatcher.onDidDelete((uri) => {
      const id = sessionIdFromProgressPath(uri.fsPath);
      if (id) this.progressSizes.delete(id);
      this.scheduleDetectAndAppend();
    }, null, this.disposables);
    this.disposables.push(progressWatcher);

    this.syncTranscriptWatcher();
    // Session selection is application state, not a filesystem event. Rebind
    // the external transcript watcher immediately when that selection changes.
    this.storeUnsub = this.store.onChange(() => this.syncTranscriptWatcher());

    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('workflowProgress')) {
          this.start();
          this.scheduleDetectAndAppend();
        }
      }),
    );
  }

  private syncTranscriptWatcher(): void {
    const sessionId = this.store.getSelectedSessionId();
    // Early-return only when a live watcher is already bound to this session.
    // Failed binds leave transcriptSessionId null so the next detect/onChange retries.
    if (sessionId === this.transcriptSessionId && this.transcriptWatcher) return;

    this.transcriptWatcher?.dispose();
    this.transcriptWatcher = undefined;
    this.transcriptSessionId = null;

    if (!sessionId) return;
    if (!/^[A-Za-z0-9._-]+$/.test(sessionId)) return;
    const root = resolveTranscriptRoot();
    if (!root) return;

    try {
      // Watch the parent agent-transcripts dir with a session-scoped pattern so
      // bind succeeds even before the per-session folder exists. No periodic fallback.
      const base = vscode.Uri.file(root);
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(base, `${sessionId}/**/*.jsonl`),
      );
      const bump = () => this.scheduleDetectAndAppend();
      watcher.onDidCreate(bump);
      watcher.onDidChange(bump);
      watcher.onDidDelete(bump);
      this.transcriptWatcher = watcher;
      this.transcriptSessionId = sessionId;
    } catch {
      /* No periodic fallback: Refresh remains available if the host cannot watch this URI. */
    }
  }

  private scheduleDetectAndAppend(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.syncTranscriptWatcher();
      void this.store.detectAndAppend();
    }, this.debounceMs);
  }

  private scheduleProgressEvent(uri: vscode.Uri): void {
    this.pendingProgressUri = uri;
    if (this.progressTimer) clearTimeout(this.progressTimer);
    this.progressTimer = setTimeout(() => {
      const pending = this.pendingProgressUri;
      this.pendingProgressUri = null;
      if (!pending) return;
      this.followInFlight = this.followInFlight
        .then(() => this.handleProgressEvent(pending))
        .catch(() => {
          /* ignore follow failures */
        });
    }, this.debounceMs);
  }

  private async handleProgressEvent(uri: vscode.Uri): Promise<void> {
    const id = sessionIdFromProgressPath(uri.fsPath);
    if (!id) {
      this.scheduleDetectAndAppend();
      return;
    }

    let buf: Uint8Array;
    try {
      const data = await vscode.workspace.fs.readFile(uri);
      // Cap to last 256KiB for huge logs.
      buf =
        data.byteLength > MAX_PROGRESS_READ
          ? data.subarray(data.byteLength - MAX_PROGRESS_READ)
          : data;
    } catch {
      this.scheduleDetectAndAppend();
      return;
    }

    const prevSize = this.progressSizes.get(id);
    const fullSize = (await this.statSize(uri)) ?? buf.byteLength;

    // First sighting: record size only — do not Follow on startup bulk touch.
    if (prevSize === undefined) {
      this.progressSizes.set(id, fullSize);
      this.scheduleDetectAndAppend();
      return;
    }

    // When we capped the buffer, slice against the capped view carefully:
    // if file grew past the cap, treat the whole capped tail as "new" for prompt scan.
    let newText: string;
    if (buf.byteLength < fullSize) {
      // Reading only the tail; any growth means the tail may contain new lines.
      newText =
        fullSize > prevSize
          ? Buffer.from(buf).toString('utf8')
          : '';
    } else {
      newText = sliceNewBytes(prevSize, buf);
    }
    this.progressSizes.set(id, fullSize);

    if (shouldFollowFromProgressTail(newText) && this.store.isFollowMode()) {
      await this.store.followSession(id);
      this.syncTranscriptWatcher();
      return;
    }

    await this.store.detectAndAppend();
  }

  private async statSize(uri: vscode.Uri): Promise<number | null> {
    try {
      const st = await vscode.workspace.fs.stat(uri);
      return st.size;
    } catch {
      return null;
    }
  }

  private disposeWatchers(): void {
    this.storeUnsub?.();
    this.storeUnsub = undefined;
    this.transcriptWatcher?.dispose();
    this.transcriptWatcher = undefined;
    this.transcriptSessionId = null;
    this.progressSizes.clear();
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.progressTimer) clearTimeout(this.progressTimer);
    this.disposeWatchers();
  }
}
