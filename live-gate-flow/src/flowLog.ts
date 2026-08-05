import * as vscode from 'vscode';
import type {
  ExtensionStatePayload,
  FlowLogEntry,
  FlowLogTrigger,
  GateExecutionStatus,
  GateStatus,
  StateMeta,
  StreamEvent,
  WorkflowId,
} from './types';
import { resolveGateExecution, type GateExecutionContext } from './gateExecution';
import { readPathConfig } from './detect';

const MAX_LINES = 500;
const SESSION_ID_RE = /^[A-Za-z0-9._-]+$/;

function fingerprint(
  workflowId: WorkflowId | null,
  gateStates: Record<string, GateStatus>,
  gateExecution: Record<string, GateExecutionStatus>,
  campaign: string,
): string {
  return JSON.stringify({ workflowId, gateStates, gateExecution, campaign });
}

/** Persist / restore per-session flow snapshots under ExtensionContext.storageUri. */
export class FlowLogStore {
  constructor(private readonly storageUri: vscode.Uri | undefined) {}

  private logsDir(): vscode.Uri | null {
    if (!this.storageUri) return null;
    return vscode.Uri.joinPath(this.storageUri, 'flow-logs');
  }

  private logUri(sessionId: string): vscode.Uri | null {
    if (!SESSION_ID_RE.test(sessionId)) return null;
    const dir = this.logsDir();
    if (!dir) return null;
    return vscode.Uri.joinPath(dir, `${sessionId}.jsonl`);
  }

  async ensureLogsDir(): Promise<vscode.Uri | null> {
    const dir = this.logsDir();
    if (!dir) return null;
    try {
      await vscode.workspace.fs.createDirectory(dir);
    } catch {
      /* may already exist */
    }
    return dir;
  }

  async readEntries(sessionId: string): Promise<FlowLogEntry[]> {
    const uri = this.logUri(sessionId);
    if (!uri) return [];
    try {
      const data = await vscode.workspace.fs.readFile(uri);
      const text = Buffer.from(data).toString('utf8');
      const out: FlowLogEntry[] = [];
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          out.push(JSON.parse(trimmed) as FlowLogEntry);
        } catch {
          /* skip bad line */
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  async readLatest(sessionId: string): Promise<FlowLogEntry | null> {
    const entries = await this.readEntries(sessionId);
    return entries.length ? entries[entries.length - 1] : null;
  }

  async appendIfChanged(
    sessionId: string,
    payload: ExtensionStatePayload,
    trigger: FlowLogTrigger,
  ): Promise<boolean> {
    if (!sessionId) return false;
    const uri = this.logUri(sessionId);
    if (!uri) return false;

    const campaign = payload.meta.campaign || '';
    const nextFp = fingerprint(
      payload.workflowId,
      payload.gateStates,
      payload.gateExecution,
      campaign,
    );
    const latest = await this.readLatest(sessionId);
    if (latest) {
      const prevFp = fingerprint(
        latest.workflowId,
        latest.gateStates,
        latest.gateExecution ?? {},
        latest.campaignSlug ?? latest.meta.campaign ?? '',
      );
      if (prevFp === nextFp) return false;
    }

    const entry: FlowLogEntry = {
      ts: new Date().toISOString(),
      sessionId,
      workflowId: payload.workflowId,
      campaignSlug: campaign !== '—' ? campaign : undefined,
      gateStates: payload.gateStates,
      gateExecution: payload.gateExecution,
      meta: payload.meta,
      stream: payload.stream,
      trigger,
    };

    await this.ensureLogsDir();
    const existing = await this.readEntries(sessionId);
    existing.push(entry);
    const kept = existing.length > MAX_LINES ? existing.slice(existing.length - MAX_LINES) : existing;
    const body = kept.map((e) => JSON.stringify(e)).join('\n') + '\n';
    await vscode.workspace.fs.writeFile(uri, Buffer.from(body, 'utf8'));
    return true;
  }

  /** Build stream for UI from all log lines (latest gate/meta taken separately). */
  streamFromEntries(entries: FlowLogEntry[]): StreamEvent[] {
    const events: StreamEvent[] = [];
    for (const e of entries) {
      for (const ev of e.stream || []) {
        events.push({
          ...ev,
          ts: ev.ts || e.ts,
        });
      }
    }
    return events;
  }

  restorePayloadFromLog(
    latest: FlowLogEntry,
    entries: FlowLogEntry[],
    catalogs: ExtensionStatePayload['catalogs'],
    sessions: ExtensionStatePayload['sessions'],
    selectedSessionId: string,
  ): ExtensionStatePayload {
    const stream = this.streamFromEntries(entries);
    const gateExecution =
      latest.gateExecution ??
      this.recomputeGateExecution(latest, stream, catalogs, sessions, selectedSessionId);
    return {
      workflowId: latest.workflowId,
      gateStates: latest.gateStates,
      gateExecution,
      stream: stream.length ? stream : latest.stream,
      meta: latest.meta as StateMeta,
      catalogs,
      sessions,
      selectedSessionId,
      restoredFromLog: true,
    };
  }

  /** Backfill execution badges for log lines written before 0.3.1. */
  private recomputeGateExecution(
    latest: FlowLogEntry,
    stream: StreamEvent[],
    catalogs: ExtensionStatePayload['catalogs'],
    sessions: ExtensionStatePayload['sessions'],
    sessionId: string,
  ): Record<string, GateExecutionStatus> {
    if (!latest.workflowId) return {};
    const meta = catalogs[latest.workflowId];
    if (!meta) return {};
    const paths = readPathConfig();
    const campaign = latest.campaignSlug ?? latest.meta.campaign ?? '';
    const ctx: GateExecutionContext = {
      workflowId: latest.workflowId,
      meta,
      gateStates: latest.gateStates,
      stream,
      artifactBasenames: [],
      campaignSlug: campaign === '—' ? '' : campaign,
      hasReport: !!campaign && campaign !== '—',
      hasSessionJson: !!sessionId,
      hasTracker: sessionsHasTracker(sessions, sessionId),
    };
    return resolveGateExecution(ctx);
  }
}

function sessionsHasTracker(
  sessions: ExtensionStatePayload['sessions'],
  sessionId: string,
): boolean {
  return sessions.some((s) => s.id === sessionId && s.hasTracker);
}
