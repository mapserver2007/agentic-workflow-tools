import * as vscode from 'vscode';
import type {
  CampaignListItem,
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
import { buildGateActorsMap, metaFromGate } from './gateActors';
import { loadModelConfig } from './modelConfig';
import { loadActorEvidence, type ActorEvidence } from './transcripts';
import {
  loadMergedDetailEvents,
  loadMergedEvidenceContext,
} from './campaignEvidence';
import {
  bootstrapSessionId,
  discoverCampaignSessions,
  isBootstrapSlug,
  isValidCampaignSlug,
} from './campaigns';
import { loadEvidenceContext, type LoadedEvidence } from './evidenceContext';
import { latchDoneExecution, refreshCurrentGateExecution } from './latchDone';
import { ORCH_CATALOG } from './catalogs';
import type { EvidenceContext } from './gateEvidence';

const MAX_LINES = 500;
const MIGRATED_KEY_PREFIX = 'workflowProgress.flowLogMigrated:';

function findGateDef(workflowId: WorkflowId | null, gateId: string) {
  if (workflowId !== 'orchestrator') return undefined;
  for (const phase of ORCH_CATALOG) {
    const g = phase.gates.find((x) => x.id === gateId);
    if (g) return g;
  }
  return undefined;
}

/** Recomputed actor values win; logged values (possibly `—` from older lines) are the fallback. */
function preferFresh<T extends string>(fresh: T | undefined, logged: T | undefined): T | undefined {
  if (fresh && fresh !== '—') return fresh;
  if (logged && logged !== '—') return logged;
  return fresh ?? logged;
}

function enrichMetaFromGate(
  meta: StateMeta,
  modelConfig: Awaited<ReturnType<typeof loadModelConfig>>,
  evidence?: ActorEvidence,
): StateMeta {
  const gateDef = findGateDef('orchestrator', meta.gate);
  const actor = metaFromGate(gateDef, modelConfig, evidence);
  const agentRole = preferFresh(actor.agentRole, meta.agentRole);
  const agentModel = preferFresh(actor.agentModel, meta.agentModel);
  const toolRole = preferFresh(actor.toolRole, meta.toolRole);
  const toolName = preferFresh(actor.toolName, meta.toolName);
  return {
    ...meta,
    skill: actor.skill,
    agentRole,
    agentModel,
    toolRole,
    toolName,
    modelRole: agentRole ?? toolRole,
    model: agentModel ?? toolName,
  };
}

function fingerprint(
  workflowId: WorkflowId | null,
  gateStates: Record<string, GateStatus>,
  gateExecution: Record<string, GateExecutionStatus>,
  campaign: string,
): string {
  return JSON.stringify({ workflowId, gateStates, gateExecution, campaign });
}

/** Persist / restore per-campaign flow snapshots under ExtensionContext.storageUri. */
export class FlowLogStore {
  constructor(
    private readonly storageUri: vscode.Uri | undefined,
    private readonly workspaceState?: vscode.Memento,
  ) {}

  private logsDir(): vscode.Uri | null {
    if (!this.storageUri) return null;
    return vscode.Uri.joinPath(this.storageUri, 'flow-logs');
  }

  private logUri(campaignSlug: string): vscode.Uri | null {
    if (!isValidCampaignSlug(campaignSlug)) return null;
    const dir = this.logsDir();
    if (!dir) return null;
    return vscode.Uri.joinPath(dir, `${campaignSlug}.jsonl`);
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

  private migratedKey(slug: string): string {
    return `${MIGRATED_KEY_PREFIX}${slug}`;
  }

  /** One-shot: copy matching lines from old session-keyed logs into campaign log. */
  private async migrateFromSessionLogs(campaignSlug: string): Promise<FlowLogEntry[]> {
    if (isBootstrapSlug(campaignSlug)) return [];
    if (this.workspaceState?.get<boolean>(this.migratedKey(campaignSlug))) return [];

    const dir = this.logsDir();
    if (!dir) return [];

    let names: [string, vscode.FileType][];
    try {
      names = await vscode.workspace.fs.readDirectory(dir);
    } catch {
      return [];
    }

    const collected: FlowLogEntry[] = [];
    for (const [name, typ] of names) {
      if (typ !== vscode.FileType.File || !name.endsWith('.jsonl')) continue;
      // Skip already-campaign files that match this slug / bootstrap.
      if (name === `${campaignSlug}.jsonl`) continue;
      const uri = vscode.Uri.joinPath(dir, name);
      try {
        const data = await vscode.workspace.fs.readFile(uri);
        const text = Buffer.from(data).toString('utf8');
        for (const line of text.split(/\r?\n/)) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          try {
            const entry = JSON.parse(trimmed) as FlowLogEntry;
            const entrySlug = entry.campaignSlug || entry.meta?.campaign || '';
            if (entrySlug === campaignSlug) collected.push(entry);
          } catch {
            /* skip */
          }
        }
      } catch {
        /* skip unreadable */
      }
    }

    collected.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
    await this.workspaceState?.update(this.migratedKey(campaignSlug), true);

    if (!collected.length) return [];

    const uri = this.logUri(campaignSlug);
    if (!uri) return collected;
    await this.ensureLogsDir();
    const kept =
      collected.length > MAX_LINES ? collected.slice(collected.length - MAX_LINES) : collected;
    const body = kept.map((e) => JSON.stringify(e)).join('\n') + '\n';
    await vscode.workspace.fs.writeFile(uri, Buffer.from(body, 'utf8'));
    return kept;
  }

  async readEntries(campaignSlug: string): Promise<FlowLogEntry[]> {
    const uri = this.logUri(campaignSlug);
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
      if (out.length) return out;
    } catch {
      /* missing */
    }
    return this.migrateFromSessionLogs(campaignSlug);
  }

  async readLatest(campaignSlug: string): Promise<FlowLogEntry | null> {
    const entries = await this.readEntries(campaignSlug);
    return entries.length ? entries[entries.length - 1] : null;
  }

  async appendIfChanged(
    campaignSlug: string,
    payload: ExtensionStatePayload,
    trigger: FlowLogTrigger,
  ): Promise<boolean> {
    if (!campaignSlug) return false;
    const uri = this.logUri(campaignSlug);
    if (!uri) return false;

    const campaign = payload.meta.campaign || campaignSlug;
    const existing = await this.readEntries(campaignSlug);
    const latchedExecution = latchDoneExecution(
      existing,
      payload.gateExecution ?? {},
      campaign,
    );
    const nextPayload: ExtensionStatePayload = {
      ...payload,
      gateExecution: latchedExecution,
    };

    const nextFp = fingerprint(
      nextPayload.workflowId,
      nextPayload.gateStates,
      nextPayload.gateExecution,
      campaign,
    );
    const latest = existing.length ? existing[existing.length - 1] : null;
    if (latest) {
      const prevFp = fingerprint(
        latest.workflowId,
        latest.gateStates,
        latest.gateExecution ?? {},
        latest.campaignSlug ?? latest.meta.campaign ?? '',
      );
      if (prevFp === nextFp) return false;
    }

    const primarySessionId =
      nextPayload.meta.sessionId ||
      (await discoverCampaignSessions(campaignSlug)).primarySessionId;

    const entry: FlowLogEntry = {
      ts: new Date().toISOString(),
      sessionId: primarySessionId,
      primarySessionId: primarySessionId || undefined,
      workflowId: nextPayload.workflowId,
      campaignSlug: campaign !== '—' ? campaign : campaignSlug,
      gateStates: nextPayload.gateStates,
      gateExecution: nextPayload.gateExecution,
      gateActors: nextPayload.gateActors,
      meta: nextPayload.meta,
      stream: nextPayload.stream,
      trigger,
    };

    await this.ensureLogsDir();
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

  async restorePayloadFromLog(
    latest: FlowLogEntry,
    entries: FlowLogEntry[],
    catalogs: ExtensionStatePayload['catalogs'],
    campaigns: CampaignListItem[],
    selectedCampaignSlug: string,
  ): Promise<ExtensionStatePayload> {
    const stream = this.streamFromEntries(entries);

    const modelConfig = await loadModelConfig();
    const wfId = latest.workflowId;
    const wfMeta = wfId ? catalogs[wfId] : null;
    const gates = wfMeta != null ? wfMeta.catalog.flatMap((p) => p.gates) : [];

    const campaignRaw = latest.campaignSlug ?? latest.meta.campaign ?? selectedCampaignSlug;
    const campaign = campaignRaw && campaignRaw !== '—' ? campaignRaw : selectedCampaignSlug;

    let primarySessionId =
      latest.primarySessionId ||
      latest.sessionId ||
      latest.meta.sessionId ||
      bootstrapSessionId(selectedCampaignSlug) ||
      undefined;

    let loaded: LoadedEvidence | null = null;
    let index = await discoverCampaignSessions(campaign || selectedCampaignSlug);
    if (!primarySessionId) primarySessionId = index.primarySessionId;

    if (campaign && wfId && !isBootstrapSlug(campaign)) {
      try {
        const merged = await loadMergedEvidenceContext(campaign, wfId);
        loaded = merged.loaded;
        index = merged.index;
        primarySessionId = index.primarySessionId ?? primarySessionId;
      } catch {
        loaded = null;
      }
    } else if (primarySessionId && wfId) {
      try {
        loaded = await loadEvidenceContext(primarySessionId, '', wfId);
      } catch {
        loaded = null;
      }
    }

    const evidence = primarySessionId
      ? await loadActorEvidence(primarySessionId, gates)
      : undefined;
    const gateActors =
      wfMeta != null ? buildGateActorsMap(gates, modelConfig, evidence) : {};

    const meta = enrichMetaFromGate(latest.meta as StateMeta, modelConfig, evidence);

    let detailEvents: StreamEvent[] = [];
    if (loaded && wfMeta && wfId) {
      detailEvents = await loadMergedDetailEvents(
        index,
        meta.gate,
        wfId,
        loaded,
        wfMeta,
      );
    }

    const currentExecution = loaded
      ? this.recomputeGateExecution(
          latest,
          stream,
          catalogs,
          primarySessionId || '',
          loaded,
        )
      : null;
    const rawExecution = latest.gateExecution
      ? currentExecution
        ? refreshCurrentGateExecution(latest.gateExecution, currentExecution, 'wait5')
        : { ...latest.gateExecution }
      : (currentExecution ?? {});
    const gateExecution = latchDoneExecution(entries, rawExecution, campaignRaw || campaign);

    return {
      workflowId: latest.workflowId,
      gateStates: latest.gateStates,
      gateExecution,
      gateActors,
      stream: stream.length ? stream : latest.stream,
      detailEvents,
      meta: {
        ...meta,
        sessionId: primarySessionId || meta.sessionId,
      },
      catalogs,
      campaigns,
      selectedCampaignSlug,
      restoredFromLog: true,
      followMode: 'follow',
      reviewGroupProgress: loaded?.reviewGroupProgress ?? undefined,
    };
  }

  /** Backfill execution badges for log lines written before 0.3.1. */
  private recomputeGateExecution(
    latest: FlowLogEntry,
    stream: StreamEvent[],
    catalogs: ExtensionStatePayload['catalogs'],
    primarySessionId: string,
    loaded: LoadedEvidence | null,
  ): Record<string, GateExecutionStatus> {
    if (!latest.workflowId) return {};
    const meta = catalogs[latest.workflowId];
    if (!meta) return {};
    const campaign = latest.campaignSlug ?? latest.meta.campaign ?? '';
    const campaignSlug = campaign === '—' ? '' : campaign;
    const evCtx: EvidenceContext = loaded?.context ?? {
      workflowId: latest.workflowId,
      campaignSlug,
      artifacts: [],
      shellRuns: [],
    };
    const ctx: GateExecutionContext = {
      workflowId: latest.workflowId,
      meta,
      gateStates: latest.gateStates,
      stream,
      artifactBasenames: loaded?.artifactBasenames ?? [],
      artifacts: evCtx.artifacts,
      shellRuns: evCtx.shellRuns,
      reportText: evCtx.reportText,
      trackerText: evCtx.trackerText,
      hasArchivedReport: evCtx.hasArchivedReport,
      po2Approved: evCtx.po2Approved,
      step1Acked: evCtx.step1Acked,
      analysisDepth: evCtx.analysisDepth,
      subagentRuns: evCtx.subagentRuns,
      reviewStarts: evCtx.reviewStarts,
      campaignSlug,
      hasReport: loaded?.hasReport ?? (!!campaignSlug && campaignSlug !== ''),
      hasTracker: loaded?.hasTracker ?? false,
      progressGates: loaded?.progressGates,
    };
    void primarySessionId;
    return resolveGateExecution(ctx);
  }
}
