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
import { buildGateActorsMap, metaFromGate } from './gateActors';
import { loadModelConfig } from './modelConfig';
import { loadActorEvidence, type ActorEvidence } from './transcripts';
import { loadDetailEvents } from './progressLog';
import { loadEvidenceContext, type LoadedEvidence } from './evidenceContext';
import { buildEvidenceEvents, mergeDetailEvents } from './evidenceRows';
import { latchDoneExecution } from './latchDone';
import { ORCH_CATALOG } from './catalogs';
import type { EvidenceContext } from './gateEvidence';

const MAX_LINES = 500;
const SESSION_ID_RE = /^[A-Za-z0-9._-]+$/;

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
    const existing = await this.readEntries(sessionId);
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

    const entry: FlowLogEntry = {
      ts: new Date().toISOString(),
      sessionId,
      workflowId: nextPayload.workflowId,
      campaignSlug: campaign !== '—' ? campaign : undefined,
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
    sessions: ExtensionStatePayload['sessions'],
    selectedSessionId: string,
  ): Promise<ExtensionStatePayload> {
    const stream = this.streamFromEntries(entries);

    const modelConfig = await loadModelConfig();
    const wfId = latest.workflowId;
    const wfMeta = wfId ? catalogs[wfId] : null;
    const gates = wfMeta != null ? wfMeta.catalog.flatMap((p) => p.gates) : [];
    const evidence = await loadActorEvidence(selectedSessionId, gates);
    const gateActors =
      wfMeta != null ? buildGateActorsMap(gates, modelConfig, evidence) : {};

    const meta = enrichMetaFromGate(latest.meta as StateMeta, modelConfig, evidence);

    const campaignRaw = latest.campaignSlug ?? latest.meta.campaign ?? '';
    const campaign = campaignRaw && campaignRaw !== '—' ? campaignRaw : '';

    let loaded: LoadedEvidence | null = null;
    if (campaign && wfId) {
      try {
        loaded = await loadEvidenceContext(selectedSessionId, campaign, wfId);
      } catch {
        loaded = null;
      }
    }

    const progressEvents = await loadDetailEvents(
      selectedSessionId,
      meta.gate,
      wfId ?? 'orchestrator',
    );
    const evidenceEvents =
      loaded && wfMeta && wfId
        ? buildEvidenceEvents(wfId, wfMeta, loaded.context)
        : [];
    const detailEvents = mergeDetailEvents(progressEvents, evidenceEvents);

    const rawExecution =
      latest.gateExecution ??
      this.recomputeGateExecution(
        latest,
        stream,
        catalogs,
        sessions,
        selectedSessionId,
        loaded,
      );
    const gateExecution = latchDoneExecution(entries, rawExecution, campaignRaw || campaign);

    return {
      workflowId: latest.workflowId,
      gateStates: latest.gateStates,
      gateExecution,
      gateActors,
      stream: stream.length ? stream : latest.stream,
      detailEvents,
      meta,
      catalogs,
      sessions,
      selectedSessionId,
      restoredFromLog: true,
      followMode: 'follow',
    };
  }

  /** Backfill execution badges for log lines written before 0.3.1. */
  private recomputeGateExecution(
    latest: FlowLogEntry,
    stream: StreamEvent[],
    catalogs: ExtensionStatePayload['catalogs'],
    sessions: ExtensionStatePayload['sessions'],
    sessionId: string,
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
      campaignSlug,
      hasReport: loaded?.hasReport ?? (!!campaignSlug && campaignSlug !== ''),
      hasTracker: loaded?.hasTracker ?? sessionsHasTracker(sessions, sessionId),
      progressGates: loaded?.progressGates,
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
