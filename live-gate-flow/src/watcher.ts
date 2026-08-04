import * as vscode from 'vscode';
import { readPathConfig } from './detect';
import type { GateStateStore } from './state';

/** Debounced FileSystemWatcher over skill-kit paths. */
export class SkillKitWatcher implements vscode.Disposable {
  private disposables: vscode.Disposable[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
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
      paths.maintenanceDocsGlob,
      paths.gotchasPath,
    ];

    for (const pattern of patterns) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(root, pattern),
      );
      const bump = () => this.scheduleRefresh();
      watcher.onDidCreate(bump, null, this.disposables);
      watcher.onDidChange(bump, null, this.disposables);
      watcher.onDidDelete(bump, null, this.disposables);
      this.disposables.push(watcher);
    }

    this.disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration('workflowProgress')) {
          this.start();
          this.scheduleRefresh();
        }
      }),
    );
  }

  private scheduleRefresh(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.store.refresh();
    }, this.debounceMs);
  }

  private disposeWatchers(): void {
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.disposeWatchers();
  }
}
