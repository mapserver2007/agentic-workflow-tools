import * as vscode from 'vscode';
import type { ExtensionStatePayload, SessionListItem } from './types';
import {
  buildOrchestratorStep1Snapshot,
  detectOrchestratorProgress,
} from './detect';
import { buildCatalogs } from './catalogs';
import { FlowLogStore } from './flowLog';
import { inferOrchestratorFromTurns, listSessions, resolveCampaignSlug } from './sessions';

const WORKSPACE_STATE_KEY = 'workflowProgress.selectedSessionId';

function emptyMeta() {
  return {
    campaign: '—',
    report: '—',
    phase: '—',
    phaseSub: '—',
    gate: '—',
    skill: '—',
    waitForUser: false,
    aiProcessing: 'ワークフローを検出待ち…',
  };
}

/** In-memory snapshot shared by panel + watcher + flow log. */
export class GateStateStore {
  private payload: ExtensionStatePayload | null = null;
  private listeners = new Set<(p: ExtensionStatePayload) => void>();
  private selectedSessionId: string | null = null;
  private readonly flowLog: FlowLogStore;

  constructor(private readonly context?: vscode.ExtensionContext) {
    this.selectedSessionId =
      context?.workspaceState.get<string | null>(WORKSPACE_STATE_KEY) ?? null;
    this.flowLog = new FlowLogStore(context?.storageUri);
  }

  getFlowLog(): FlowLogStore {
    return this.flowLog;
  }

  get(): ExtensionStatePayload | null {
    return this.payload;
  }

  getSelectedSessionId(): string | null {
    return this.selectedSessionId;
  }

  onChange(listener: (p: ExtensionStatePayload) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(p: ExtensionStatePayload): void {
    this.payload = p;
    for (const l of this.listeners) l(p);
  }

  private async persistSessionId(sessionId: string | null): Promise<void> {
    this.selectedSessionId = sessionId;
    await this.context?.workspaceState.update(WORKSPACE_STATE_KEY, sessionId);
  }

  /** Clear selection if saved id is missing from `.cursor/.session` (no auto-pick). */
  private async resolveSelection(sessions: SessionListItem[]): Promise<void> {
    if (
      this.selectedSessionId &&
      !sessions.some((s) => s.id === this.selectedSessionId)
    ) {
      await this.persistSessionId(null);
    }
  }

  private emptyState(sessions: SessionListItem[]): ExtensionStatePayload {
    return {
      workflowId: null,
      gateStates: {},
      gateExecution: {},
      stream: [],
      meta: emptyMeta(),
      catalogs: buildCatalogs(),
      sessions,
      selectedSessionId: this.selectedSessionId,
    };
  }

  /** Read path: latest flow-log line only. No detect fallback. */
  private async restoreFromLog(sessions: SessionListItem[]): Promise<ExtensionStatePayload> {
    const sessionId = this.selectedSessionId;
    if (!sessionId) {
      return this.emptyState(sessions);
    }

    const entries = await this.flowLog.readEntries(sessionId);
    const latest = entries.length ? entries[entries.length - 1] : null;
    if (!latest) {
      return {
        ...this.emptyState(sessions),
        selectedSessionId: sessionId,
        meta: {
          ...emptyMeta(),
          sessionId,
          sessionLabel:
            sessionId.length <= 12 ? sessionId : `${sessionId.slice(0, 8)}…`,
          aiProcessing: 'flow log なし — skill-kit 成果物の更新を待機中…',
        },
      };
    }

    return this.flowLog.restorePayloadFromLog(
      latest,
      entries,
      buildCatalogs(),
      sessions,
      sessionId,
    );
  }

  /** Startup / panel open: restore from log when selected, else empty. */
  async hydrate(): Promise<ExtensionStatePayload> {
    const sessions = await listSessions();
    await this.resolveSelection(sessions);
    const next = await this.restoreFromLog(sessions);
    this.emit(next);
    return next;
  }

  async setSelectedSession(sessionId: string | null): Promise<ExtensionStatePayload> {
    await this.persistSessionId(sessionId);
    const sessions = await listSessions();
    const next = await this.restoreFromLog(sessions);
    this.emit(next);
    return next;
  }

  /** Re-read flow log for the selected session (no detect). */
  async refresh(): Promise<ExtensionStatePayload> {
    const sessions = await listSessions();
    await this.resolveSelection(sessions);
    const next = await this.restoreFromLog(sessions);
    this.emit(next);
    return next;
  }

  /**
   * Write path (watcher only): session-scoped orchestrator detect → appendIfChanged → emit from log.
   * Unselected → no-op. Log empty + turns show orchestrator → Step ① bootstrap once.
   */
  async detectAndAppend(): Promise<void> {
    if (!this.selectedSessionId) return;

    const sessions = await listSessions();
    await this.resolveSelection(sessions);
    const sessionId = this.selectedSessionId;
    if (!sessionId) {
      this.emit(this.emptyState(sessions));
      return;
    }

    const campaignSlug = await resolveCampaignSlug(sessionId);
    let core = campaignSlug
      ? await detectOrchestratorProgress(sessionId, campaignSlug)
      : null;

    if (!core) {
      const existing = await this.flowLog.readLatest(sessionId);
      if (!existing) {
        const turns = await inferOrchestratorFromTurns(sessionId);
        if (turns.matched) {
          core = buildOrchestratorStep1Snapshot(sessionId, turns.hint);
        }
      }
    }

    if (core) {
      const payload: ExtensionStatePayload = {
        ...core,
        sessions,
        selectedSessionId: sessionId,
      };
      try {
        await this.flowLog.appendIfChanged(sessionId, payload, 'detect');
      } catch {
        /* ignore log write failures */
      }
    }

    const next = await this.restoreFromLog(sessions);
    this.emit(next);
  }

  async reset(): Promise<ExtensionStatePayload> {
    await this.persistSessionId(null);
    const sessions = await listSessions();
    const next = this.emptyState(sessions);
    this.emit(next);
    return next;
  }
}
