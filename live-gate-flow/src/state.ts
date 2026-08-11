import * as vscode from 'vscode';
import type { ExtensionStatePayload, SessionFollowMode, SessionListItem } from './types';
import {
  buildOrchestratorStep1Snapshot,
  detectOrchestratorProgress,
} from './detect';
import { buildCatalogs } from './catalogs';
import { FlowLogStore } from './flowLog';
import { inferOrchestratorFromTurns, listSessions, resolveCampaignSlug } from './sessions';

const WORKSPACE_STATE_KEY = 'workflowProgress.selectedSessionId';
const FOLLOW_MODE_KEY = 'workflowProgress.sessionFollowMode';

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

function parseFollowMode(raw: unknown): SessionFollowMode {
  return raw === 'pin' ? 'pin' : 'follow';
}

/** In-memory snapshot shared by panel + watcher + flow log. */
export class GateStateStore {
  private payload: ExtensionStatePayload | null = null;
  private listeners = new Set<(p: ExtensionStatePayload) => void>();
  private selectedSessionId: string | null = null;
  private followMode: SessionFollowMode = 'follow';
  private readonly flowLog: FlowLogStore;

  constructor(private readonly context?: vscode.ExtensionContext) {
    this.selectedSessionId =
      context?.workspaceState.get<string | null>(WORKSPACE_STATE_KEY) ?? null;
    this.followMode = parseFollowMode(
      context?.workspaceState.get<string>(FOLLOW_MODE_KEY),
    );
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

  getFollowMode(): SessionFollowMode {
    return this.followMode;
  }

  isFollowMode(): boolean {
    return this.followMode === 'follow';
  }

  onChange(listener: (p: ExtensionStatePayload) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(p: ExtensionStatePayload): void {
    this.payload = { ...p, followMode: this.followMode };
    for (const l of this.listeners) l(this.payload);
  }

  private async persistSessionId(sessionId: string | null): Promise<void> {
    this.selectedSessionId = sessionId;
    await this.context?.workspaceState.update(WORKSPACE_STATE_KEY, sessionId);
  }

  private async persistFollowMode(mode: SessionFollowMode): Promise<void> {
    this.followMode = mode;
    await this.context?.workspaceState.update(FOLLOW_MODE_KEY, mode);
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
      gateActors: {},
      stream: [],
      detailEvents: [],
      meta: emptyMeta(),
      catalogs: buildCatalogs(),
      sessions,
      selectedSessionId: this.selectedSessionId,
      followMode: this.followMode,
    };
  }

  private withFollowMode(p: ExtensionStatePayload): ExtensionStatePayload {
    return { ...p, followMode: this.followMode };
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
      return this.withFollowMode({
        ...this.emptyState(sessions),
        selectedSessionId: sessionId,
        meta: {
          ...emptyMeta(),
          sessionId,
          sessionLabel:
            sessionId.length <= 12 ? sessionId : `${sessionId.slice(0, 8)}…`,
          aiProcessing: 'flow log なし — skill-kit 成果物の更新を待機中…',
        },
      });
    }

    const restored = await this.flowLog.restorePayloadFromLog(
      latest,
      entries,
      buildCatalogs(),
      sessions,
      sessionId,
    );
    return this.withFollowMode(restored);
  }

  /** Run detect for selected session, append if changed, then restore (Refresh / post-detect). */
  private async detectThenRestore(sessions: SessionListItem[]): Promise<ExtensionStatePayload> {
    const sessionId = this.selectedSessionId;
    if (!sessionId) {
      return this.emptyState(sessions);
    }

    const campaignSlug = await resolveCampaignSlug(sessionId);
    let core = campaignSlug
      ? await detectOrchestratorProgress(sessionId, campaignSlug)
      : null;

    // No sticky bootstrap: re-detect whenever slug resolves; otherwise bootstrap from
    // turns regardless of existing flow-log (artifacts appearing flip to detect above).
    if (!core) {
      const turns = await inferOrchestratorFromTurns(sessionId);
      if (turns.matched) {
        core = await buildOrchestratorStep1Snapshot(sessionId, turns.hint);
      }
    }

    if (core) {
      const payload: ExtensionStatePayload = this.withFollowMode({
        ...core,
        sessions,
        selectedSessionId: sessionId,
        followMode: this.followMode,
      });
      try {
        await this.flowLog.appendIfChanged(sessionId, payload, 'detect');
      } catch {
        /* ignore log write failures */
      }
    }

    return this.restoreFromLog(sessions);
  }

  /** Startup / panel open: restore from log when selected, else empty. */
  async hydrate(): Promise<ExtensionStatePayload> {
    const sessions = await listSessions();
    await this.resolveSelection(sessions);
    const next = await this.restoreFromLog(sessions);
    this.emit(next);
    return next;
  }

  /**
   * Switch to Follow mode (Pin 解除). Does not guess another session —
   * waits for the next prompt event to follow.
   */
  async setFollowMode(mode: SessionFollowMode): Promise<ExtensionStatePayload> {
    await this.persistFollowMode(mode);
    if (this.payload) {
      const next = this.withFollowMode({
        ...this.payload,
        sessions: this.payload.sessions,
      });
      this.emit(next);
      return next;
    }
    const sessions = await listSessions();
    const next = await this.restoreFromLog(sessions);
    this.emit(next);
    return next;
  }

  /**
   * Follow path: auto-select session on prompt + Refresh-equivalent detectThenRestore.
   * No-op when not in follow mode. Same session → detect only (no switch).
   */
  async followSession(sessionId: string): Promise<ExtensionStatePayload> {
    if (this.followMode !== 'follow') {
      return this.payload ?? this.emptyState(await listSessions());
    }

    if (sessionId === this.selectedSessionId) {
      const sessions = await listSessions();
      const next = await this.detectThenRestore(sessions);
      this.emit(next);
      return next;
    }

    await this.persistSessionId(sessionId);
    const sessions = await listSessions();
    const next = await this.detectThenRestore(sessions);
    this.emit(next);
    return next;
  }

  /**
   * Manual session selection = Pin + detectThenRestore（選んだら最新）.
   */
  async setSelectedSession(sessionId: string | null): Promise<ExtensionStatePayload> {
    await this.persistFollowMode('pin');
    await this.persistSessionId(sessionId);
    const sessions = await listSessions();
    const next = await this.detectThenRestore(sessions);
    this.emit(next);
    return next;
  }

  /** Re-detect from workspace artifacts, then restore (includes gateActors backfill). */
  async refresh(): Promise<ExtensionStatePayload> {
    const sessions = await listSessions();
    await this.resolveSelection(sessions);
    const next = await this.detectThenRestore(sessions);
    this.emit(next);
    return next;
  }

  /**
   * Write path (watcher only): session-scoped orchestrator detect → appendIfChanged → emit from log.
   * Unselected → no-op. No sticky bootstrap: artifacts resolve slug and re-detect; turns-only → Step ① tip=ga.
   */
  async detectAndAppend(): Promise<void> {
    if (!this.selectedSessionId) return;

    const sessions = await listSessions();
    await this.resolveSelection(sessions);
    const next = await this.detectThenRestore(sessions);
    this.emit(next);
  }

  /** Clear selection and return to Follow mode. */
  async reset(): Promise<ExtensionStatePayload> {
    await this.persistSessionId(null);
    await this.persistFollowMode('follow');
    const sessions = await listSessions();
    const next = this.emptyState(sessions);
    this.emit(next);
    return next;
  }
}
