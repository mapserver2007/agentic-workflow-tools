/**
 * Build drawer evidence rows from ORCH evidence contracts (vscode-free).
 */

import { explainGateEvidence, type EvidenceContext, type EvidenceTrace } from './gateEvidence';
import type { StreamEvent, WorkflowId, WorkflowMeta } from './types';

/** Match progressLog drawer cap — evidence rows are merged after this trim. */
export const MAX_DETAIL_EVENTS = 300;

/** Max evidence rows shown per gate (adopted branch + fail/none branch). */
const MAX_EVIDENCE_PER_GATE = 2;

function fmtTs(isoOrClock?: string): string {
  if (!isoOrClock) {
    const d = new Date();
    const h = String(d.getHours()).padStart(2, '0');
    const m = String(d.getMinutes()).padStart(2, '0');
    const s = String(d.getSeconds()).padStart(2, '0');
    return `${h}:${m}:${s}`;
  }
  const ms = Date.parse(isoOrClock);
  if (Number.isNaN(ms)) {
    // Already HH:MM:SS
    if (/^\d{2}:\d{2}:\d{2}$/.test(isoOrClock)) return isoOrClock;
    return isoOrClock.slice(0, 8);
  }
  const d = new Date(ms);
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function statusOf(verdict: EvidenceTrace['verdict']): StreamEvent['status'] {
  if (verdict === 'pass') return 'pass';
  if (verdict === 'fail') return 'fail';
  return 'info';
}

/**
 * Pick up to 2 leaf traces: adopted (pass) branch first, then a fail/none branch.
 * Falls back to composite summary when no leaves exist.
 */
export function selectEvidenceTraces(traces: EvidenceTrace[]): EvidenceTrace[] {
  const leaves = traces.filter((t) => t.source !== 'composite');
  const pool = leaves.length ? leaves : traces;
  const pass = pool.filter((t) => t.verdict === 'pass');
  const fail = pool.filter((t) => t.verdict === 'fail');
  const none = pool.filter((t) => t.verdict === 'none');

  const out: EvidenceTrace[] = [];
  if (pass.length) {
    out.push(pass[0]);
    if (fail.length) out.push(fail[0]);
    else if (none.length) out.push(none[0]);
  } else if (fail.length) {
    out.push(fail[0]);
    if (none.length) out.push(none[0]);
  } else if (none.length) {
    out.push(none[0]);
  }
  return out.slice(0, MAX_EVIDENCE_PER_GATE);
}

function findGateDef(meta: WorkflowMeta, gateId: string) {
  for (const phase of meta.catalog) {
    const g = phase.gates.find((x) => x.id === gateId);
    if (g) return g;
  }
  return undefined;
}

function traceToEvent(
  gateId: string,
  gateName: string,
  skill: string,
  step: string,
  trace: EvidenceTrace,
): StreamEvent {
  const at = trace.at;
  return {
    ts: fmtTs(at),
    at,
    step,
    gate: gateName,
    skill,
    prompt: trace.reason,
    status: statusOf(trace.verdict),
    kind: 'evidence',
    gateId,
  };
}

/**
 * Synthesize evidence StreamEvents for every non-skip gate.
 * Always emits at least one row per gate (pass / fail / none→info).
 */
export function buildEvidenceEvents(
  workflowId: WorkflowId,
  meta: WorkflowMeta,
  ctx: EvidenceContext,
): StreamEvent[] {
  const skip = new Set(meta.skip);
  const events: StreamEvent[] = [];

  for (const phase of meta.catalog) {
    for (const g of phase.gates) {
      if (skip.has(g.id)) continue;
      const { traces } = explainGateEvidence(workflowId, g.id, ctx);
      const selected = selectEvidenceTraces(traces);
      for (const trace of selected) {
        events.push(traceToEvent(g.id, g.name, g.skill, phase.short || phase.label, trace));
      }
    }
  }

  return events;
}

function sortKey(ev: StreamEvent): string {
  if (ev.at) return ev.at;
  // Clock-only ts sorts poorly across days; keep as secondary key.
  return ev.ts || '';
}

/**
 * Merge progress detail events with evidence rows.
 * Progress is capped at MAX_DETAIL_EVENTS first; evidence rows are never trimmed by that cap.
 * Stable ascending sort by `at` (fallback `ts`).
 */
export function mergeDetailEvents(
  progress: StreamEvent[],
  evidence: StreamEvent[],
): StreamEvent[] {
  const capped =
    progress.length > MAX_DETAIL_EVENTS
      ? progress.slice(progress.length - MAX_DETAIL_EVENTS)
      : progress.slice();

  const merged = [...capped, ...evidence];
  // Stable sort: decorate with index
  return merged
    .map((ev, index) => ({ ev, index }))
    .sort((a, b) => {
      const ka = sortKey(a.ev);
      const kb = sortKey(b.ev);
      if (ka < kb) return -1;
      if (ka > kb) return 1;
      return a.index - b.index;
    })
    .map((x) => x.ev);
}

/** Re-export findGateDef helper for tests if needed. */
export { findGateDef };
