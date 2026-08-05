import type {
  GateExecutionStatus,
  GateStatus,
  StreamEvent,
  WorkflowId,
  WorkflowMeta,
} from './types';

/** Context for resolving whether a gate was actually executed vs inferred/skipped. */
export interface GateExecutionContext {
  workflowId: WorkflowId;
  meta: WorkflowMeta;
  gateStates: Record<string, GateStatus>;
  stream: StreamEvent[];
  /** Basenames under `.cursor/.artifacts/` for the active campaign (e.g. `slug--step1.md`). */
  artifactBasenames: string[];
  campaignSlug: string;
  hasReport: boolean;
  hasSessionJson: boolean;
  hasTracker: boolean;
}

/** Suffix after `{campaignSlug}--` that indicates a gate was materialized. */
const ARTIFACT_SUFFIX_BY_GATE: Record<string, string[]> = {
  ga: ['step1-normalize.md'],
  gb: ['step1-depth-triage.md'],
  depth: ['step1-depth-triage.md'],
  gc: ['step1.md'],
  's1-env': ['step1.md'],
  g2r: ['step2.md'],
  rec3: ['step3.md'],
  rec4: ['step4.md'],
};

const PROMPT_BY_GATE: Record<string, string> = {
  'pre-arch': 'session-start',
  'pre-warn': 'session-start',
  g2: 'step2',
  g2r: 'step2-report',
  g4v: 'verify',
  ggen: 'gen',
  garch: 'archive',
};

function allGateIds(meta: WorkflowMeta): string[] {
  return meta.catalog.flatMap((p) => p.gates.map((g) => g.id));
}

function hasArtifactSuffix(ctx: GateExecutionContext, gateId: string): boolean {
  const suffixes = ARTIFACT_SUFFIX_BY_GATE[gateId];
  if (!suffixes?.length || !ctx.campaignSlug) return false;
  const prefix = `${ctx.campaignSlug}--`;
  return ctx.artifactBasenames.some(
    (name) => name.startsWith(prefix) && suffixes.some((s) => name.endsWith(s)),
  );
}

function streamEvidence(
  gateId: string,
  stream: StreamEvent[],
): 'done' | 'fail' | null {
  const promptHint = PROMPT_BY_GATE[gateId];
  for (const ev of stream) {
    if (ev.gateId === gateId) {
      return ev.status === 'fail' ? 'fail' : 'done';
    }
    if (promptHint && ev.prompt === promptHint) {
      return ev.status === 'fail' ? 'fail' : 'done';
    }
  }
  return null;
}

function gateSpecificEvidence(
  gateId: string,
  ctx: GateExecutionContext,
): GateExecutionStatus | null {
  if (gateId === 'report' && ctx.hasReport) return 'done';
  if ((gateId === 'pre-arch' || gateId === 'pre-warn') && ctx.hasSessionJson) {
    return 'done';
  }
  if (gateId === 'g2' && ctx.hasTracker) return 'done';
  if (hasArtifactSuffix(ctx, gateId)) return 'done';
  return null;
}

/**
 * Resolve per-gate execution badges (DONE / SKIP / INFER / …).
 * Progress (`gateStates`) and execution evidence are intentionally separate.
 */
export function resolveGateExecution(ctx: GateExecutionContext): Record<string, GateExecutionStatus> {
  const skip = new Set(ctx.meta.skip);
  const out: Record<string, GateExecutionStatus> = {};

  for (const gateId of allGateIds(ctx.meta)) {
    if (skip.has(gateId)) {
      out[gateId] = 'skip';
      continue;
    }

    const progress = ctx.gateStates[gateId] ?? 'pending';

    const fromStream = streamEvidence(gateId, ctx.stream);
    if (fromStream === 'fail') {
      out[gateId] = 'fail';
      continue;
    }
    if (fromStream === 'done') {
      out[gateId] = 'done';
      continue;
    }

    const specific = gateSpecificEvidence(gateId, ctx);
    if (specific) {
      out[gateId] = specific;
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
      // Progress says done but no execution evidence → inferred (phase bulk mark).
      out[gateId] = 'infer';
      continue;
    }

    out[gateId] = 'pending';
  }

  return out;
}

export function executionLabel(status: GateExecutionStatus): string {
  switch (status) {
    case 'done':
      return 'DONE';
    case 'skip':
      return 'SKIP';
    case 'infer':
      return 'INFER';
    case 'active':
      return 'ACTIVE';
    case 'wait':
      return 'WAIT';
    case 'fail':
      return 'FAIL';
    default:
      return 'PENDING';
  }
}

export function countExecutionSummary(
  execution: Record<string, GateExecutionStatus>,
  meta: WorkflowMeta,
): { done: number; skip: number; infer: number; total: number } {
  const skipSet = new Set(meta.skip);
  const visible = meta.catalog
    .flatMap((p) => p.gates.map((g) => g.id))
    .filter((id) => !skipSet.has(id));
  let done = 0;
  let skip = 0;
  let infer = 0;
  for (const id of visible) {
    const st = execution[id] ?? 'pending';
    if (st === 'done') done += 1;
    else if (st === 'skip') skip += 1;
    else if (st === 'infer') infer += 1;
  }
  return { done, skip, infer, total: visible.length };
}
