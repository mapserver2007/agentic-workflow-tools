import type {
  ExtensionStatePayload,
  FlowLogEntry,
  GateActorRow,
  GateExecutionStatus,
  GateLogEvent,
  GateLogPayload,
  GateStatus,
} from './types';
import { executionLabel } from './gateExecution';
import { loadProgressEvidence } from './progressLog';

const MAX_EVENTS = 300;

const STATE_LABEL: Record<GateStatus, string> = {
  pending: '未着手',
  active: '実行中',
  wait: 'ユーザー待ち',
  done: '完了',
  fail: '失敗',
  skipped: 'スキップ',
};

function stateLabel(st: GateStatus | undefined): string {
  return st ? STATE_LABEL[st] ?? st : '—';
}

function findGate(payload: ExtensionStatePayload | null, gateId: string) {
  const wfId = payload?.workflowId;
  if (!wfId) return null;
  for (const phase of payload?.catalogs?.[wfId]?.catalog ?? []) {
    const gate = phase.gates.find((g) => g.id === gateId);
    if (gate) return { gate, phase };
  }
  return null;
}

/**
 * Stream rows carry a wall-clock string (`HH:MM:SS`); anchor them to the date of
 * the flow-log line they were written with so everything sorts on one axis.
 */
function resolveTs(eventTs: string | undefined, entryIso: string): string {
  if (!eventTs) return entryIso;
  if (!Number.isNaN(Date.parse(eventTs))) return new Date(eventTs).toISOString();

  const clock = /^(\d{2}):(\d{2}):(\d{2})$/.exec(eventTs);
  if (clock) {
    const base = new Date(entryIso);
    if (!Number.isNaN(base.getTime())) {
      base.setHours(Number(clock[1]), Number(clock[2]), Number(clock[3]), 0);
      return base.toISOString();
    }
  }
  return entryIso;
}

function sortKey(ts: string | undefined): number {
  if (!ts) return Number.MAX_SAFE_INTEGER;
  const ms = Date.parse(ts);
  return Number.isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms;
}

/** Progress / execution transitions for one gate across the session's flow log. */
function transitionEvents(entries: FlowLogEntry[], gateId: string): GateLogEvent[] {
  const out: GateLogEvent[] = [];
  let prevState: GateStatus | undefined;
  let prevExec: GateExecutionStatus | undefined;

  for (const entry of entries) {
    const state = entry.gateStates?.[gateId];
    if (state && state !== prevState) {
      out.push({
        ts: entry.ts,
        kind: 'state',
        label: `進捗 ${stateLabel(prevState)} → ${stateLabel(state)}`,
        detail: `trigger: ${entry.trigger}`,
        status: state === 'skipped' ? 'skip' : (state as GateExecutionStatus),
      });
      prevState = state;
    }

    const exec = entry.gateExecution?.[gateId];
    if (exec && exec !== prevExec) {
      out.push({
        ts: entry.ts,
        kind: 'execution',
        label: `判定 ${executionLabel(prevExec ?? 'pending')} → ${executionLabel(exec)}`,
        detail: `内部ステータス: ${exec}`,
        status: exec,
      });
      prevExec = exec;
    }
  }
  return out;
}

/**
 * Stream rows for one gate. Every flow-log line repeats the whole stream, so
 * rows are de-duplicated on their content.
 */
function streamEvents(entries: FlowLogEntry[], gateId: string): GateLogEvent[] {
  const seen = new Set<string>();
  const out: GateLogEvent[] = [];

  for (const entry of entries) {
    for (const ev of entry.stream ?? []) {
      if (ev.gateId !== gateId) continue;
      const ts = resolveTs(ev.ts, entry.ts);
      const key = `${ts}|${ev.step}|${ev.gate}|${ev.prompt}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const actor = ev.agentModel || ev.model || ev.toolName;
      out.push({
        ts,
        kind: 'stream',
        label: `${ev.step} · ${ev.gate}`,
        detail: [ev.prompt, ev.skill, actor].filter((s) => s && s !== '—').join(' · '),
        status:
          ev.status === 'fail'
            ? 'fail'
            : ev.status === 'wait'
              ? 'wait'
              : ev.status === 'active'
                ? 'active'
                : 'done',
      });
    }
  }
  return out;
}

/** Subagent dispatches recorded for this gate in `{session}.progress.jsonl`. */
async function subagentEvents(sessionId: string, gateId: string): Promise<GateLogEvent[]> {
  const progress = await loadProgressEvidence(sessionId);
  const out: GateLogEvent[] = [];

  for (const run of progress.subagents) {
    if (!run.gateIds.includes(gateId)) continue;
    const secs = run.durationMs != null ? `${Math.round(run.durationMs / 1000)}s` : '';
    out.push({
      ts: run.at,
      kind: 'subagent',
      label: `SUB dispatch — ${run.model}`,
      detail: [run.subagentType, run.description, run.status, secs]
        .filter(Boolean)
        .join(' · '),
      status: run.status ? 'done' : 'active',
    });
  }
  return out;
}

/**
 * Per-gate event log for the drawer: progress/execution transitions from the
 * flow log, matching stream rows, and subagent dispatches — oldest first.
 */
export async function buildGateLog(
  gateId: string,
  sessionId: string | null,
  entries: FlowLogEntry[],
  payload: ExtensionStatePayload | null,
): Promise<GateLogPayload> {
  const found = findGate(payload, gateId);
  const actors: GateActorRow[] = payload?.gateActors?.[gateId]?.rows ?? [];

  const events: GateLogEvent[] = [
    ...transitionEvents(entries, gateId),
    ...streamEvents(entries, gateId),
    ...(sessionId ? await subagentEvents(sessionId, gateId) : []),
  ].sort((a, b) => sortKey(a.ts) - sortKey(b.ts));

  return {
    gateId,
    gateName: found?.gate.name ?? gateId,
    gateType: found?.gate.type,
    phaseLabel: found?.phase.label,
    skill: found?.gate.skill,
    state: payload?.gateStates?.[gateId],
    execution: payload?.gateExecution?.[gateId],
    actors,
    events: events.length > MAX_EVENTS ? events.slice(events.length - MAX_EVENTS) : events,
    sessionId,
  };
}
