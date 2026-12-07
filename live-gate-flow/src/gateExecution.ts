import type {
  GateExecutionStatus,
  GateStatus,
  StreamEvent,
  WorkflowId,
  WorkflowMeta,
} from './types';
import {
  evaluateGateEvidence,
  verdictToExecution,
  type EvidenceContext,
} from './gateEvidence';
import { evidenceRuleFor } from './gateEvidenceContract';

/** Context for resolving whether a gate was actually executed vs inferred/skipped. */
export interface GateExecutionContext extends EvidenceContext {
  meta: WorkflowMeta;
  gateStates: Record<string, GateStatus>;
  stream: StreamEvent[];
  /** Basenames under `.cursor/.artifacts/` for the active campaign. */
  artifactBasenames: string[];
  hasReport: boolean;
  /** @deprecated Weak proxy — ignored for DONE. Kept for call-site compatibility. */
  hasSessionJson?: boolean;
  hasTracker: boolean;
  /**
   * Gates observed via `{session}.progress.jsonl` subagent runs.
   * Artifact / contract evidence wins; progress alone may mark ACTIVE only.
   */
  progressGates?: Record<string, 'active' | 'done'>;
}

function allGateIds(meta: WorkflowMeta): string[] {
  return meta.catalog.flatMap((p) => p.gates.map((g) => g.id));
}

/**
 * STOP gates are user decisions. `neverAuto` / `stopField` contracts enforce
 * that; this set is used only for progressGate → active (never DONE) clamping.
 */
function stopGateIds(meta: WorkflowMeta): Set<string> {
  return new Set(
    meta.catalog.flatMap((p) => p.gates.filter((g) => g.type === 'STOP').map((g) => g.id)),
  );
}

function isNeverAuto(workflowId: WorkflowId, gateId: string): boolean {
  const rule = evidenceRuleFor(workflowId, gateId);
  return rule?.class === 'neverAuto';
}

type StreamEvidence = 'done' | 'fail' | 'active' | 'wait';

/**
 * Stream is no longer a DONE source (contracts own DONE). Fail / active / wait
 * still surface as PROGRESS cues when the contract has not already decided.
 */
function statusFromEvent(ev: StreamEvent): StreamEvidence | null {
  switch (ev.status) {
    case 'fail':
      return 'fail';
    case 'wait':
      return 'wait';
    case 'active':
      return 'active';
    case 'pass':
      // Pass on stream is informational only — contracts decide DONE.
      return null;
    default:
      return null;
  }
}

function streamNonDoneEvidence(gateId: string, stream: StreamEvent[]): StreamEvidence | null {
  let latest: StreamEvidence | null = null;
  for (const ev of stream) {
    if (ev.gateId !== gateId) continue;
    latest = statusFromEvent(ev) ?? latest;
  }
  return latest;
}

function toEvidenceContext(ctx: GateExecutionContext): EvidenceContext {
  return {
    workflowId: ctx.workflowId,
    campaignSlug: ctx.campaignSlug,
    artifacts: ctx.artifacts ?? [],
    shellRuns: ctx.shellRuns ?? [],
    reportText: ctx.reportText,
    trackerText: ctx.trackerText,
    hasArchivedReport: ctx.hasArchivedReport,
    po2Approved: ctx.po2Approved,
    step1Acked: ctx.step1Acked,
    analysisDepth: ctx.analysisDepth,
    subagentRuns: ctx.subagentRuns,
    reviewStarts: ctx.reviewStarts,
  };
}

function isSubagentRunContract(workflowId: WorkflowId, gateId: string): boolean {
  return evidenceRuleFor(workflowId, gateId)?.class === 'subagentRun';
}

/**
 * Workflow order for DONE: the gate on the right may only be DONE after the
 * gate on the left is DONE. `g2` (レポート工程の確認) is a tracker/shell check
 * that can already be satisfied during Step①, so it must wait for `g2r`
 * (レポート完成確認).
 */
const DONE_AFTER: Record<string, string> = { g2: 'g2r' };

function predecessorDone(
  workflowId: WorkflowId,
  gateId: string,
  evidenceCtx: EvidenceContext,
): boolean {
  const prev = DONE_AFTER[gateId];
  if (!prev) return true;
  return verdictToExecution(evaluateGateEvidence(workflowId, prev, evidenceCtx)) === 'done';
}

/**
 * Resolve per-gate execution badges (DONE / SKIP / INFER / …).
 * DONE comes only from evidence contracts (workflow PASS-equivalent),
 * including explicit `subagentRun` work-gate contracts.
 */
export function resolveGateExecution(ctx: GateExecutionContext): Record<string, GateExecutionStatus> {
  const skip = new Set(ctx.meta.skip);
  const stopGates = stopGateIds(ctx.meta);
  const evidenceCtx = toEvidenceContext(ctx);
  const out: Record<string, GateExecutionStatus> = {};

  for (const gateId of allGateIds(ctx.meta)) {
    if (skip.has(gateId)) {
      out[gateId] = 'skip';
      continue;
    }

    // deep is N/A outside the deep analysis path → SKIP display.
    if (gateId === 'deep') {
      const depth = (ctx.analysisDepth ?? '').trim().toLowerCase();
      if (depth && depth !== 'deep') {
        out[gateId] = 'skip';
        continue;
      }
    }

    const progress = ctx.gateStates[gateId] ?? 'pending';
    const isStop = stopGates.has(gateId);
    const never = isNeverAuto(ctx.workflowId, gateId);
    const subagentWork = isSubagentRunContract(ctx.workflowId, gateId);

    const verdict = evaluateGateEvidence(ctx.workflowId, gateId, evidenceCtx);
    let fromContract = verdictToExecution(verdict);
    // Contract PASS alone is not enough when an earlier gate in the workflow order is still open.
    if (fromContract === 'done' && !predecessorDone(ctx.workflowId, gateId, evidenceCtx)) {
      fromContract = null;
    }
    if (fromContract === 'done') {
      out[gateId] = 'done';
      continue;
    }
    if (fromContract === 'fail') {
      out[gateId] = 'fail';
      continue;
    }

    const fromStream = streamNonDoneEvidence(gateId, ctx.stream);
    if (fromStream === 'fail') {
      out[gateId] = 'fail';
      continue;
    }
    if (fromStream === 'active' || fromStream === 'wait') {
      out[gateId] = fromStream;
      continue;
    }

    const fromProgress = ctx.progressGates?.[gateId];
    if (fromProgress === 'done' || fromProgress === 'active') {
      // Subagent activity on non-subagentRun gates is never a stand-in for
      // workflow PASS / user STOP. Work gates use subagentRun for DONE (above).
      out[gateId] = 'active';
      continue;
    }

    if (progress === 'wait') {
      out[gateId] = 'wait';
      continue;
    }
    if (progress === 'active') {
      out[gateId] = 'active';
      continue;
    }
    if (progress === 'fail') {
      out[gateId] = 'fail';
      continue;
    }
    if (progress === 'skipped') {
      out[gateId] = 'skip';
      continue;
    }
    if (progress === 'done') {
      // Progress says done but no contract evidence → inferred (phase bulk).
      // neverAuto / STOP stay pending-like SKIP unless tip marks them wait/active above.
      // Work gates must not inherit phase bulk DONE.
      out[gateId] = never || isStop || subagentWork ? 'pending' : 'infer';
      continue;
    }

    out[gateId] = 'pending';
  }

  return out;
}

/**
 * Box status label. Only measured execution counts as DONE; `infer` (progress
 * says done but nothing proves it ran) is reported as SKIP.
 */
export function executionLabel(status: GateExecutionStatus): 'DONE' | 'PROGRESS' | 'SKIP' {
  switch (status) {
    case 'done':
      return 'DONE';
    case 'active':
    case 'wait':
    case 'fail':
      return 'PROGRESS';
    default:
      return 'SKIP';
  }
}

export function countExecutionSummary(
  execution: Record<string, GateExecutionStatus>,
  meta: WorkflowMeta,
): { done: number; progress: number; skip: number; total: number } {
  const skipSet = new Set(meta.skip);
  const visible = meta.catalog
    .flatMap((p) => p.gates.map((g) => g.id))
    .filter((id) => !skipSet.has(id));
  let done = 0;
  let progress = 0;
  let skip = 0;
  for (const id of visible) {
    switch (executionLabel(execution[id] ?? 'pending')) {
      case 'DONE':
        done += 1;
        break;
      case 'PROGRESS':
        progress += 1;
        break;
      default:
        skip += 1;
    }
  }
  return { done, progress, skip, total: visible.length };
}
