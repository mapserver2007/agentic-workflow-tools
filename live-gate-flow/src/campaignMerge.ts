/**
 * Merge progress evidence across campaign members (vscode-free).
 */

import type { EvidenceSubagentRun, ShellRunEvidence } from './gateEvidence';
import { isSubagentSuccessStop } from './subagentAttribution';

export interface ProgressSubagentLike {
  id?: string;
  gateIds: string[];
  step?: number | null;
  model?: string;
  description?: string;
  at?: string;
  stopped?: boolean;
  status?: string;
  durationMs?: number;
}

export interface MergedProgressBits {
  shellRuns: ShellRunEvidence[];
  subagentRuns: EvidenceSubagentRun[];
  progressGates: Record<string, 'active' | 'done'>;
}

function atSecondKey(at?: string): string {
  if (!at) return '';
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return at.slice(0, 19);
  return new Date(ms).toISOString().slice(0, 19);
}

/** Merge subagent runs by id; success stop wins; gateIds union. */
export function mergeSubagentRuns(
  runsLists: ProgressSubagentLike[][],
): EvidenceSubagentRun[] {
  const byId = new Map<string, EvidenceSubagentRun>();
  const anonymous: EvidenceSubagentRun[] = [];

  for (const list of runsLists) {
    for (const r of list) {
      const mapped: EvidenceSubagentRun = {
        id: r.id,
        gateIds: [...(r.gateIds || [])],
        step: r.step,
        model: r.model,
        description: r.description,
        at: r.at,
        stopped: r.stopped,
        status: r.status,
        durationMs: r.durationMs,
      };
      if (!r.id) {
        anonymous.push(mapped);
        continue;
      }
      const existing = byId.get(r.id);
      if (!existing) {
        byId.set(r.id, mapped);
        continue;
      }
      const gateSet = new Set([...(existing.gateIds || []), ...(mapped.gateIds || [])]);
      existing.gateIds = [...gateSet];
      if (mapped.step != null && existing.step == null) existing.step = mapped.step;
      if (mapped.model && (!existing.model || /^auto(?:$|[-_])/i.test(existing.model))) {
        existing.model = mapped.model;
      }
      if (mapped.description && !existing.description) existing.description = mapped.description;
      if (mapped.at && (!existing.at || mapped.at > existing.at)) existing.at = mapped.at;
      if (mapped.durationMs != null) existing.durationMs = mapped.durationMs;

      const existingOk = isSubagentSuccessStop({
        stopped: existing.stopped,
        status: existing.status,
      });
      const nextOk = isSubagentSuccessStop({
        stopped: mapped.stopped,
        status: mapped.status,
      });
      if (nextOk || (mapped.stopped && !existingOk)) {
        existing.stopped = mapped.stopped ?? existing.stopped;
        existing.status = mapped.status ?? existing.status;
      } else if (mapped.stopped && !existing.stopped) {
        existing.stopped = true;
        existing.status = mapped.status ?? existing.status;
      }
    }
  }

  return [...byId.values(), ...anonymous];
}

/** Dedupe shell runs by commandKey + at(second) + exitCode. */
export function mergeShellRuns(runsLists: ShellRunEvidence[][]): ShellRunEvidence[] {
  const best = new Map<string, ShellRunEvidence>();
  const order: string[] = [];
  for (const list of runsLists) {
    for (const run of list) {
      const key = `${run.commandKey ?? run.command}\0${atSecondKey(run.at)}\0${run.exitCode ?? ''}`;
      if (!best.has(key)) {
        best.set(key, run);
        order.push(key);
        continue;
      }
      const existing = best.get(key)!;
      if ((run.outputTail?.length ?? 0) > (existing.outputTail?.length ?? 0)) {
        best.set(key, run);
      }
    }
  }
  const merged = order.map((k) => best.get(k)!);
  merged.sort((a, b) => {
    const ta = a.at ? Date.parse(a.at) : 0;
    const tb = b.at ? Date.parse(b.at) : 0;
    return (Number.isNaN(ta) ? 0 : ta) - (Number.isNaN(tb) ? 0 : tb);
  });
  return merged;
}

export function progressGatesFromSubagents(
  subagentRuns: EvidenceSubagentRun[],
): Record<string, 'active' | 'done'> {
  const out: Record<string, 'active' | 'done'> = {};
  for (const run of subagentRuns) {
    const st: 'active' | 'done' = isSubagentSuccessStop({
      stopped: run.stopped,
      status: run.status,
    })
      ? 'done'
      : 'active';
    for (const gateId of run.gateIds) {
      if (out[gateId] === 'done') continue;
      out[gateId] = st;
    }
  }
  return out;
}

export function mergeProgressBits(runsLists: {
  shells: ShellRunEvidence[][];
  subagents: ProgressSubagentLike[][];
}): MergedProgressBits {
  const subagentRuns = mergeSubagentRuns(runsLists.subagents);
  return {
    shellRuns: mergeShellRuns(runsLists.shells),
    subagentRuns,
    progressGates: progressGatesFromSubagents(subagentRuns),
  };
}

export function dedupeDetailEvents<T extends { kind?: string; gateId?: string | null; gate?: string; prompt?: string; at?: string }>(
  events: T[],
): T[] {
  const best = new Map<string, T>();
  const order: string[] = [];
  for (const ev of events) {
    const key = `${ev.kind ?? ''}\0${ev.gateId ?? ev.gate}\0${ev.prompt ?? ''}\0${atSecondKey(ev.at)}`;
    if (!best.has(key)) {
      best.set(key, ev);
      order.push(key);
    }
  }
  return order.map((k) => best.get(k)!);
}
