import * as vscode from 'vscode';
import type { CampaignListItem, ExtensionStatePayload, SessionFollowMode } from './types';
import {
  buildOrchestratorStep1Snapshot,
  detectOrchestratorProgress,
} from './detect';
import { buildCatalogs } from './catalogs';
import { FlowLogStore } from './flowLog';
import {
  bootstrapSessionId,
  isBootstrapSlug,
  listCampaigns,
  makeBootstrapSlug,
  resolveBootstrapHandoffSlug,
  resolveCampaignSlugForFollow,
} from './campaigns';
import { inferOrchestratorFromTurns, resolveCampaignSlug } from './sessions';

const SELECTED_CAMPAIGN_KEY = 'workflowProgress.selectedCampaignSlug';
const OLD_SESSION_KEY = 'workflowProgress.selectedSessionId';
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
  private selectedCampaignSlug: string | null = null;
  private primarySessionId: string | null = null;
  private followMode: SessionFollowMode = 'follow';
  private readonly flowLog: FlowLogStore;

  constructor(private readonly context?: vscode.ExtensionContext) {
    this.followMode = parseFollowMode(
      context?.workspaceState.get<string>(FOLLOW_MODE_KEY),
    );
    this.flowLog = new FlowLogStore(context?.storageUri, context?.workspaceState);
    void this.migrateSelectedKey();
  }

  /** One-shot: old selectedSessionId → selectedCampaignSlug. */
  private async migrateSelectedKey(): Promise<void> {
    const existing = this.context?.workspaceState.get<string | null>(SELECTED_CAMPAIGN_KEY);
    if (existing) {
      this.selectedCampaignSlug = existing;
      return;
    }
    const oldSession = this.context?.workspaceState.get<string | null>(OLD_SESSION_KEY);
    if (!oldSession) {
      this.selectedCampaignSlug =
        this.context?.workspaceState.get<string | null>(SELECTED_CAMPAIGN_KEY) ?? null;
      return;
    }
    const slug =
      (await resolveCampaignSlugForFollow(oldSession)) ||
      (await resolveCampaignSlug(oldSession)) ||
      makeBootstrapSlug(oldSession);
    this.selectedCampaignSlug = slug;
    await this.context?.workspaceState.update(SELECTED_CAMPAIGN_KEY, slug);
    await this.context?.workspaceState.update(OLD_SESSION_KEY, undefined);
  }

  getFlowLog(): FlowLogStore {
    return this.flowLog;
  }

  get(): ExtensionStatePayload | null {
    return this.payload;
  }

  getSelectedCampaignSlug(): string | null {
    return this.selectedCampaignSlug;
  }

  /** Primary session for transcript bind / gate log (null when none). */
  getSelectedSessionId(): string | null {
    return this.primarySessionId;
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
    this.primarySessionId = p.meta.sessionId ?? this.primarySessionId;
    for (const l of this.listeners) l(this.payload);
  }

  private async persistCampaignSlug(slug: string | null): Promise<void> {
    this.selectedCampaignSlug = slug;
    await this.context?.workspaceState.update(SELECTED_CAMPAIGN_KEY, slug);
  }

  private async persistFollowMode(mode: SessionFollowMode): Promise<void> {
    this.followMode = mode;
    await this.context?.workspaceState.update(FOLLOW_MODE_KEY, mode);
  }

  /** Clear or hand off selection if saved slug is missing from current campaign list. */
  private async resolveSelection(campaigns: CampaignListItem[]): Promise<void> {
    const saved = this.selectedCampaignSlug;
    if (!saved || campaigns.some((c) => c.slug === saved)) return;

    if (isBootstrapSlug(saved)) {
      const next = await resolveBootstrapHandoffSlug(
        saved,
        campaigns.map((c) => c.slug),
      );
      if (next) {
        await this.persistCampaignSlug(next);
        return;
      }
    }

    await this.persistCampaignSlug(null);
    this.primarySessionId = null;
  }

  private emptyState(campaigns: CampaignListItem[]): ExtensionStatePayload {
    return {
      workflowId: null,
      gateStates: {},
      gateExecution: {},
      gateActors: {},
      stream: [],
      detailEvents: [],
      meta: emptyMeta(),
      catalogs: buildCatalogs(),
      campaigns,
      selectedCampaignSlug: this.selectedCampaignSlug,
      followMode: this.followMode,
    };
  }

  private withFollowMode(p: ExtensionStatePayload): ExtensionStatePayload {
    return { ...p, followMode: this.followMode };
  }

  /** Read path: latest flow-log line only. No detect fallback. */
  private async restoreFromLog(campaigns: CampaignListItem[]): Promise<ExtensionStatePayload> {
    const slug = this.selectedCampaignSlug;
    if (!slug) {
      return this.emptyState(campaigns);
    }

    const entries = await this.flowLog.readEntries(slug);
    const latest = entries.length ? entries[entries.length - 1] : null;
    if (!latest) {
      const bootId = bootstrapSessionId(slug);
      return this.withFollowMode({
        ...this.emptyState(campaigns),
        selectedCampaignSlug: slug,
        meta: {
          ...emptyMeta(),
          campaign: isBootstrapSlug(slug) ? '—' : slug,
          sessionId: bootId || undefined,
          sessionLabel: bootId
            ? bootId.length <= 12
              ? bootId
              : `${bootId.slice(0, 8)}…`
            : slug.length <= 24
              ? slug
              : `${slug.slice(0, 20)}…`,
          aiProcessing: 'flow log なし — skill-kit 成果物の更新を待機中…',
        },
      });
    }

    const restored = await this.flowLog.restorePayloadFromLog(
      latest,
      entries,
      buildCatalogs(),
      campaigns,
      slug,
    );
    this.primarySessionId = restored.meta.sessionId ?? null;
    return this.withFollowMode(restored);
  }

  /** Run detect for selected campaign, append if changed, then restore. */
  private async detectThenRestore(campaigns: CampaignListItem[]): Promise<ExtensionStatePayload> {
    const slug = this.selectedCampaignSlug;
    if (!slug) {
      return this.emptyState(campaigns);
    }

    let core = !isBootstrapSlug(slug)
      ? await detectOrchestratorProgress(slug)
      : null;

    if (!core) {
      const bootId = bootstrapSessionId(slug);
      if (bootId) {
        const turns = await inferOrchestratorFromTurns(bootId);
        if (turns.matched) {
          core = await buildOrchestratorStep1Snapshot(bootId, turns.hint);
        }
      }
    }

    if (core) {
      const payload: ExtensionStatePayload = this.withFollowMode({
        ...core,
        campaigns,
        selectedCampaignSlug: slug,
        followMode: this.followMode,
      });
      this.primarySessionId = payload.meta.sessionId ?? this.primarySessionId;
      try {
        await this.flowLog.appendIfChanged(slug, payload, 'detect');
      } catch {
        /* ignore log write failures */
      }
    }

    return this.restoreFromLog(campaigns);
  }

  /** Startup / panel open: restore from log when selected, else empty. */
  async hydrate(): Promise<ExtensionStatePayload> {
    await this.migrateSelectedKey();
    const campaigns = await listCampaigns();
    await this.resolveSelection(campaigns);
    const next = await this.restoreFromLog(campaigns);
    this.emit(next);
    return next;
  }

  /**
   * Switch to Follow mode (Pin 解除). Does not guess another campaign —
   * waits for the next prompt event to follow.
   */
  async setFollowMode(mode: SessionFollowMode): Promise<ExtensionStatePayload> {
    await this.persistFollowMode(mode);
    if (this.payload) {
      const next = this.withFollowMode({
        ...this.payload,
        campaigns: this.payload.campaigns,
      });
      this.emit(next);
      return next;
    }
    const campaigns = await listCampaigns();
    const next = await this.restoreFromLog(campaigns);
    this.emit(next);
    return next;
  }

  /**
   * Follow path: resolve session → campaign, then detectThenRestore.
   * No-op when not in follow mode. Same campaign → detect only.
   */
  async followCampaign(campaignSlug: string): Promise<ExtensionStatePayload> {
    if (this.followMode !== 'follow') {
      return this.payload ?? this.emptyState(await listCampaigns());
    }

    if (campaignSlug === this.selectedCampaignSlug) {
      const campaigns = await listCampaigns();
      const next = await this.detectThenRestore(campaigns);
      this.emit(next);
      return next;
    }

    await this.persistCampaignSlug(campaignSlug);
    const campaigns = await listCampaigns();
    const next = await this.detectThenRestore(campaigns);
    this.emit(next);
    return next;
  }

  /**
   * Progress prompt on a session → resolve campaign and follow.
   * Kept for watcher compatibility.
   */
  async followSession(sessionId: string): Promise<ExtensionStatePayload> {
    const slug =
      (await resolveCampaignSlugForFollow(sessionId)) || makeBootstrapSlug(sessionId);
    return this.followCampaign(slug);
  }

  /**
   * Manual campaign selection = Pin + detectThenRestore.
   */
  async setSelectedCampaign(campaignSlug: string | null): Promise<ExtensionStatePayload> {
    await this.persistFollowMode('pin');
    await this.persistCampaignSlug(campaignSlug);
    if (!campaignSlug) this.primarySessionId = null;
    const campaigns = await listCampaigns();
    const next = await this.detectThenRestore(campaigns);
    this.emit(next);
    return next;
  }

  /** Re-detect from workspace artifacts, then restore. */
  async refresh(): Promise<ExtensionStatePayload> {
    const campaigns = await listCampaigns();
    await this.resolveSelection(campaigns);
    const next = await this.detectThenRestore(campaigns);
    this.emit(next);
    return next;
  }

  /**
   * Write path (watcher only): campaign-scoped detect → appendIfChanged → emit from log.
   * Unselected → no-op.
   */
  async detectAndAppend(): Promise<void> {
    if (!this.selectedCampaignSlug) return;

    const campaigns = await listCampaigns();
    await this.resolveSelection(campaigns);
    const next = await this.detectThenRestore(campaigns);
    this.emit(next);
  }

  /** Clear selection and return to Follow mode. */
  async reset(): Promise<ExtensionStatePayload> {
    await this.persistCampaignSlug(null);
    this.primarySessionId = null;
    await this.persistFollowMode('follow');
    const campaigns = await listCampaigns();
    const next = this.emptyState(campaigns);
    this.emit(next);
    return next;
  }
}
