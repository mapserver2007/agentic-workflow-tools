import * as vscode from 'vscode';
import * as path from 'path';
import { ORCH_STEP_ACTIVE, ORCH_STEP_PHASES, buildCatalogs } from './catalogs';
import { resolveGateExecution, type GateExecutionContext } from './gateExecution';
import {
  buildGateActorsMap,
  metaFromGate,
  streamModelFields,
} from './gateActors';
import {
  evaluateGateEvidence,
  isStep1ExitReady,
  step1ExitNeedsUser,
  type ShellRunEvidence,
} from './gateEvidence';
import { shortCommand } from './gateCommandMap';
import { loadModelConfig } from './modelConfig';
import {
  loadDetailEvents,
  type ProgressEvidence,
} from './progressLog';
import { loadActorEvidence } from './transcripts';
import { loadEvidenceContext, parseFrontMatter } from './evidenceContext';
import {
  loadMergedDetailEvents,
  loadMergedEvidenceContext,
} from './campaignEvidence';
import { isBootstrapSlug } from './campaigns';
import { buildEvidenceEvents, mergeDetailEvents } from './evidenceRows';
import { isSubagentSuccessStop } from './subagentAttribution';
import { resolveReviewPhase } from './reviewPhase';
import {
  hasG4eShellProgress,
  hasQualityGateProgress,
  resolveImplTestPhase,
} from './implTestPhase';
import { DEFAULT_REVIEWS_GLOB } from './reviewReport';
import type {
  ExtensionStatePayload,
  GateDef,
  GateStatus,
  StateMeta,
  StreamEvent,
  WorkflowId,
  WorkflowMeta,
} from './types';

export { resolveReviewPhase } from './reviewPhase';
export { resolveImplTestPhase } from './implTestPhase';

export interface PathConfig {
  reportsGlob: string;
  artifactsGlob: string;
  sessionDir: string;
  trackingDir: string;
  reviewsGlob: string;
}

export function readPathConfig(): PathConfig {
  const cfg = vscode.workspace.getConfiguration('workflowProgress');
  return {
    reportsGlob: cfg.get<string>('reportsGlob', 'docs/agent-tasks/reports/*.md'),
    artifactsGlob: cfg.get<string>('artifactsGlob', '.cursor/.artifacts/*--*.md'),
    sessionDir: cfg.get<string>('sessionDir', '.cursor/.session'),
    trackingDir: cfg.get<string>('trackingDir', '.cursor/.tracking'),
    reviewsGlob: cfg.get<string>('reviewsGlob', DEFAULT_REVIEWS_GLOB),
  };
}

function pendingStates(meta: WorkflowMeta): Record<string, GateStatus> {
  const states: Record<string, GateStatus> = {};
  const skip = new Set(meta.skip);
  for (const phase of meta.catalog) {
    for (const g of phase.gates) {
      states[g.id] = skip.has(g.id) ? 'skipped' : 'pending';
    }
  }
  return states;
}

function markPhasesDone(
  states: Record<string, GateStatus>,
  meta: WorkflowMeta,
  phaseIds: string[],
): void {
  const skip = new Set(meta.skip);
  for (const id of phaseIds) {
    const phase = meta.catalog.find((p) => p.id === id);
    if (!phase) continue;
    for (const g of phase.gates) {
      if (!skip.has(g.id)) states[g.id] = 'done';
    }
  }
}

function fmtTs(d = new Date()): string {
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function streamFromUri(
  uri: vscode.Uri,
  step: string,
  gate: string,
  skill: string,
  status: StreamEvent['status'] = 'pass',
  gateId?: string | null,
  gateDef?: GateDef,
  modelConfig?: Awaited<ReturnType<typeof loadModelConfig>>,
  evidence?: Awaited<ReturnType<typeof loadActorEvidence>>,
): StreamEvent {
  const actorFields =
    gateDef && modelConfig ? streamModelFields(gateDef, modelConfig, evidence) : {};
  return {
    ts: fmtTs(),
    step,
    gate,
    skill,
    prompt: vscode.workspace.asRelativePath(uri),
    status,
    gateId: gateId ?? null,
    modelRole: actorFields.modelRole,
    model: actorFields.model,
    agentRole: actorFields.modelRole === 'script' ? undefined : actorFields.modelRole,
    agentModel: actorFields.modelRole === 'script' ? undefined : actorFields.model,
    toolRole: actorFields.toolRole,
    toolName: actorFields.toolName,
  };
}

function sessionLabelOf(sessionId: string): string {
  return sessionId.length <= 12 ? sessionId : `${sessionId.slice(0, 8)}…`;
}

type DetectCore = Omit<
  ExtensionStatePayload,
  'campaigns' | 'selectedCampaignSlug' | 'followMode'
>;

function findGateDef(metaWf: WorkflowMeta, gateId: string): GateDef | undefined {
  for (const phase of metaWf.catalog) {
    const g = phase.gates.find((x) => x.id === gateId);
    if (g) return g;
  }
  return undefined;
}

function attachGateExecution(
  core: Omit<DetectCore, 'gateExecution'>,
  ctx: Omit<GateExecutionContext, 'gateStates' | 'stream'>,
): DetectCore {
  const gateExecution = resolveGateExecution({
    ...ctx,
    gateStates: core.gateStates,
    stream: core.stream,
  });
  return { ...core, gateExecution };
}

/** stepN envelope or step1-normalize / step1-depth-triage evidence → step number. */
function parseStepFromArtifact(fsPath: string): number | null {
  const m = /--step(\d+)(?:-(?:normalize|depth-triage))?\.md$/i.exec(path.basename(fsPath));
  return m ? Number(m[1]) : null;
}

/** `--stepN.md` only. Intermediate evidence (normalize / depth-triage) is not an envelope. */
function isExactEnvelope(name: string): boolean {
  return /--step\d+\.md$/i.test(name);
}

const ENVELOPE_GATE_BY_STEP: Record<number, string> = {
  1: 's1-env',
  2: 'g2r',
  3: 'rec3',
  4: 'rec4',
};

/**
 * Gate an artifact actually materializes. Intermediate step① evidence maps to its
 * own gate, so a complete normalize / depth-triage file never stands in for the
 * envelope gate (`s1-env`).
 */
function artifactGateId(name: string, step: number | null): string | null {
  if (/--step1-normalize\.md$/i.test(name)) return 'ga';
  if (/--step1-depth-triage\.md$/i.test(name)) return 'depth';
  if (step == null || !isExactEnvelope(name)) return null;
  return ENVELOPE_GATE_BY_STEP[step] ?? null;
}

function isExactStep1Envelope(name: string): boolean {
  return /--step1\.md$/i.test(name);
}

/** Step ① tip gate from normalize / depth / step1 digest evidence. */
export function resolveStep1Tip(opts: {
  artifactBasenames: string[];
  campaignSlug: string;
  hasReport: boolean;
  /** Step① envelope satisfies the digest exit contract. */
  step1ExitReady: boolean;
  /** gate_result INCOMPLETE or non-empty blocking_open_issues. */
  step1NeedsUser?: boolean;
}): { gate: string; wait: boolean; phaseSub: string; markExit1Done: boolean; tipReport: boolean } {
  const prefix = opts.campaignSlug ? `${opts.campaignSlug}--` : '';
  const names = opts.artifactBasenames.filter((n) => (prefix ? n.startsWith(prefix) : true));
  const hasNormalize = names.some((n) => /--step1-normalize\.md$/i.test(n));
  const hasDepth = names.some((n) => /--step1-depth-triage\.md$/i.test(n));
  const hasStep1 = names.some((n) => isExactStep1Envelope(n));

  if (!names.length) {
    return { gate: 'ga', wait: false, phaseSub: '実行中', markExit1Done: false, tipReport: false };
  }
  if (hasStep1 && opts.step1ExitReady && !opts.hasReport) {
    // step1 PASS dispatches Step② in the same turn; no human requirements ack.
    return {
      gate: 'report',
      wait: false,
      phaseSub: '実行中',
      markExit1Done: true,
      tipReport: true,
    };
  }
  if (hasStep1) {
    const wait = !!opts.step1NeedsUser;
    return {
      gate: 'exit1',
      wait,
      phaseSub: wait ? 'ユーザー待ち' : '実行中',
      markExit1Done: false,
      tipReport: false,
    };
  }
  if (hasNormalize && hasDepth) {
    return { gate: 'gc', wait: false, phaseSub: '実行中', markExit1Done: false, tipReport: false };
  }
  if (hasNormalize) {
    return { gate: 'gb', wait: false, phaseSub: '実行中', markExit1Done: false, tipReport: false };
  }
  if (hasDepth) {
    return { gate: 'gc', wait: false, phaseSub: '実行中', markExit1Done: false, tipReport: false };
  }
  return { gate: 'ga', wait: false, phaseSub: '実行中', markExit1Done: false, tipReport: false };
}

const STEP1_GATE_ORDER = [
  'ga',
  'gb',
  'depth',
  'investigate',
  'deep',
  'gc',
  'exit1',
  'adr',
  's1-env',
] as const;

function markStep1GatesBeforeTip(
  states: Record<string, GateStatus>,
  tipGate: string,
  markExit1Done: boolean,
  artifactBasenames: string[],
  campaignSlug: string,
): void {
  const tipIdx = STEP1_GATE_ORDER.indexOf(tipGate as (typeof STEP1_GATE_ORDER)[number]);
  const end = tipIdx >= 0 ? tipIdx : STEP1_GATE_ORDER.length;
  for (let i = 0; i < end; i++) {
    const id = STEP1_GATE_ORDER[i];
    if (states[id] && states[id] !== 'skipped') states[id] = 'done';
  }
  // Envelope / normalize evidence also lights matching gates even if tip is earlier.
  const prefix = `${campaignSlug}--`;
  const has = (suffix: string) =>
    artifactBasenames.some((n) => n.startsWith(prefix) && n.endsWith(suffix));
  if (has('step1-normalize.md') && states.ga !== 'skipped') states.ga = 'done';
  if (has('step1-depth-triage.md')) {
    if (states.gb !== 'skipped') states.gb = 'done';
    if (states.depth !== 'skipped') states.depth = 'done';
  }
    if (artifactBasenames.some((n) => n.startsWith(prefix) && isExactStep1Envelope(n))) {
    if (states.gc !== 'skipped') states.gc = 'done';
    // `s1-env` follows `exit1`: an envelope without a ready digest stays behind the exit gate.
    if (markExit1Done && states['s1-env'] !== 'skipped') states['s1-env'] = 'done';
  }
  if (markExit1Done && states.exit1 !== 'skipped') states.exit1 = 'done';
}

function isExactStep2Envelope(name: string): boolean {
  return /--step2\.md$/i.test(name);
}

/**
 * Step ② tip gate from report / step2 envelope / implementation_approval evidence.
 * Catalog order: report → g2r → g2 → po2 (single STOP).
 */
export function resolveStep2Tip(opts: {
  artifactBasenames: string[];
  campaignSlug: string;
  hasReport: boolean;
  envelopeStatus: string;
  approvalStatus: string;
  hasG2ShellEvidence: boolean;
}): { gate: string; wait: boolean; phaseSub: string; markPo2Done: boolean } {
  const prefix = opts.campaignSlug ? `${opts.campaignSlug}--` : '';
  const hasStep2 = opts.artifactBasenames.some(
    (n) => (prefix ? n.startsWith(prefix) : true) && isExactStep2Envelope(n),
  );

  if (!opts.hasReport) {
    return { gate: 'report', wait: true, phaseSub: 'ユーザー待ち', markPo2Done: false };
  }

  if (!hasStep2) {
    return { gate: 'g2r', wait: false, phaseSub: '実行中', markPo2Done: false };
  }

  const complete = opts.envelopeStatus === 'complete';
  const approved = /^(approved|yes|y|true|1)$/i.test((opts.approvalStatus || '').trim());

  if (complete && approved) {
    return { gate: 'po2', wait: false, phaseSub: '実行中', markPo2Done: true };
  }
  if (complete) {
    return { gate: 'po2', wait: true, phaseSub: 'ユーザー待ち', markPo2Done: false };
  }

  // Envelope present but not complete: still on mechanical gates.
  if (opts.hasG2ShellEvidence) {
    return { gate: 'g2', wait: false, phaseSub: '実行中', markPo2Done: false };
  }
  return { gate: 'g2r', wait: false, phaseSub: '実行中', markPo2Done: false };
}

const STEP2_GATE_ORDER = ['report', 'g2r', 'g2', 'po2'] as const;

function markStep2GatesBeforeTip(
  states: Record<string, GateStatus>,
  tipGate: string,
  markPo2Done: boolean,
  opts: {
    hasReport: boolean;
    hasStep2: boolean;
    envelopeComplete: boolean;
  },
): void {
  const tipIdx = STEP2_GATE_ORDER.indexOf(tipGate as (typeof STEP2_GATE_ORDER)[number]);
  const end = tipIdx >= 0 ? tipIdx : STEP2_GATE_ORDER.length;
  for (let i = 0; i < end; i++) {
    const id = STEP2_GATE_ORDER[i];
    if (id === 'po2') continue; // STOP never bulk-done here
    if (states[id] && states[id] !== 'skipped') states[id] = 'done';
  }
  if (opts.hasReport && states.report !== 'skipped') states.report = 'done';
  if (opts.hasStep2 && states.g2r !== 'skipped') states.g2r = 'done';
  if (opts.envelopeComplete && states.g2 !== 'skipped') states.g2 = 'done';
  if (markPo2Done && states.po2 !== 'skipped') states.po2 = 'done';
}

/** Map progress.jsonl subagent runs → per-gate active/done (done wins). */
export function progressGatesFromEvidence(
  evidence: ProgressEvidence,
): Record<string, 'active' | 'done'> {
  const out: Record<string, 'active' | 'done'> = {};
  for (const run of evidence.subagents) {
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
  if (
    ((evidence.reviewStarts?.length ?? 0) > 0 ||
      (evidence.reviewActivity?.length ?? 0) > 0) &&
    out.review !== 'done'
  ) {
    out.review = 'active';
  }
  return out;
}

/** Shell command keys whose pass/fail should appear in the coarse Live stream. */
const STREAM_SHELL_KEYS = new Set([
  'session-start',
  'verify',
  'foundation-self',
  'review-start',
  'step6',
  'archive',
]);

/**
 * Synthesize stream rows from progress shell runs (session-start / verify / step6 / archive).
 * Status reflects banners / exit_code; contracts still own DONE.
 */
function appendShellStreamEvents(
  stream: StreamEvent[],
  shellRuns: ShellRunEvidence[],
  metaWf: WorkflowMeta,
  modelConfig: Awaited<ReturnType<typeof loadModelConfig>>,
  evidence?: Awaited<ReturnType<typeof loadActorEvidence>>,
): void {
  for (const run of shellRuns) {
    if (!run.commandKey || !STREAM_SHELL_KEYS.has(run.commandKey)) continue;
    if (!run.gateIds.length) continue;
    const status: StreamEvent['status'] =
      run.status === 'fail' ? 'fail' : run.status === 'pass' ? 'pass' : 'active';
    for (const gateId of run.gateIds) {
      const gateDef = findGateDef(metaWf, gateId);
      stream.push({
        ts: run.at ? fmtTs(new Date(run.at)) : fmtTs(),
        step: '',
        gate: gateDef?.name ?? gateId,
        skill: gateDef?.skill ?? 'session-handover',
        prompt: shortCommand(run.command),
        status,
        kind: 'shell',
        gateId,
        ...streamModelFields(gateDef, modelConfig, evidence),
      });
    }
  }
}

async function detectOrchestrator(
  catalogs: Record<WorkflowId, WorkflowMeta>,
  _paths: PathConfig,
  campaignSlug: string,
  hintSessionId?: string,
): Promise<DetectCore | null> {
  if (isBootstrapSlug(campaignSlug)) return null;

  const { loaded, index } = await loadMergedEvidenceContext(campaignSlug, 'orchestrator', {
    hintSessionId,
  });
  const sessionId = index.primarySessionId ?? hintSessionId ?? '';
  const hasReport = loaded.hasReport;
  if (!hasReport && !loaded.artifactBasenames.length) return null;

  const metaWf = catalogs.orchestrator;
  const allGates = metaWf.catalog.flatMap((p) => p.gates);
  const [modelConfig, evidence] = await Promise.all([
    loadModelConfig(),
    sessionId ? loadActorEvidence(sessionId, allGates) : Promise.resolve(undefined),
  ]);
  const gateActors = buildGateActorsMap(allGates, modelConfig, evidence);
  const progressGates = loaded.progressGates;
  const shellRuns = loaded.shellRuns;

  let maxStep = loaded.maxStep;
  const impl3Complete =
    evaluateGateEvidence('orchestrator', 'impl3', loaded.context) === 'pass';
  const rec3Complete =
    evaluateGateEvidence('orchestrator', 'rec3', loaded.context) === 'pass';
  const test4Complete =
    evaluateGateEvidence('orchestrator', 'test4', loaded.context) === 'pass';
  const g4eVerdict = evaluateGateEvidence('orchestrator', 'g4e', loaded.context);
  const g4vVerdict = evaluateGateEvidence('orchestrator', 'g4v', loaded.context);
  const rec4Complete =
    evaluateGateEvidence('orchestrator', 'rec4', loaded.context) === 'pass';
  // Step ④ has no envelope until `--step4.md`. Promote like review_start:
  // test4 success stop or quality-gate / g4v PROGRESS moves tip off rec3.
  const implTestPhase = resolveImplTestPhase({
    maxStep,
    impl3Started:
      progressGates.impl3 === 'active' || progressGates.impl3 === 'done' || impl3Complete,
    impl3Complete,
    rec3Complete,
    test4Started:
      progressGates.test4 === 'active' || progressGates.test4 === 'done' || test4Complete,
    test4Complete,
    g4eComplete: g4eVerdict === 'pass',
    g4eProgress:
      g4eVerdict === 'pass' ||
      g4eVerdict === 'fail' ||
      progressGates.g4e === 'active' ||
      progressGates.g4e === 'done' ||
      hasG4eShellProgress(shellRuns),
    g4vComplete: g4vVerdict === 'pass',
    g4vProgress:
      g4vVerdict === 'pass' ||
      g4vVerdict === 'fail' ||
      progressGates.g4v === 'active' ||
      progressGates.g4v === 'done' ||
      hasQualityGateProgress(shellRuns),
    rec4Complete,
  });
  maxStep = implTestPhase.maxStep;
  // Step ⑤ intentionally has no envelope. Promote the effective phase from
  // review exit evidence or an observed review_start so ORCH_STEP_ACTIVE[5]
  // (and tip=review) is reachable without `--step5.md`.
  const reviewExitComplete =
    evaluateGateEvidence('orchestrator', 'review', loaded.context) === 'pass';
  const po5Complete =
    evaluateGateEvidence('orchestrator', 'po5', loaded.context) === 'pass';
  const chk6Complete =
    evaluateGateEvidence('orchestrator', 'chk6', loaded.context) === 'pass';
  const reviewStarted =
    progressGates.review === 'active' ||
    (loaded.progressEvidence.reviewStarts?.length ?? 0) > 0 ||
    (loaded.progressEvidence.reviewActivity?.length ?? 0) > 0 ||
    loaded.hasReviewReport;
  const reviewPhase = resolveReviewPhase({
    maxStep,
    reviewExitComplete,
    reviewStarted,
    po5Complete,
    chk6Complete,
  });
  maxStep = reviewPhase.maxStep;
  const step2Status = loaded.step2Status;
  const step2ApprovalStatus = loaded.step2ApprovalStatus;
  const latestArtifact = loaded.latestArtifact;
  const latestArtifactStatus = loaded.latestArtifactStatus;
  const envelopeStatusByStep = loaded.envelopeStatusByStep;
  const artifactFmList = loaded.context.artifacts;
  const artifactBasenames = loaded.artifactBasenames;

  const activeStatus = envelopeStatusByStep.get(maxStep) ?? 'incomplete';

  if (maxStep === 0) {
    maxStep = hasReport ? 2 : 1;
  }

  const states = pendingStates(metaWf);
  const donePhases = ORCH_STEP_PHASES[maxStep] || ORCH_STEP_PHASES[1];
  markPhasesDone(states, metaWf, donePhases);

  const activeDefault = ORCH_STEP_ACTIVE[maxStep] || ORCH_STEP_ACTIVE[2];
  const step1Envelope = artifactFmList.find(
    (a) =>
      !!campaignSlug &&
      a.basename.startsWith(`${campaignSlug}--`) &&
      isExactStep1Envelope(a.basename),
  );
  const step1ExitReady = !!step1Envelope && isStep1ExitReady(step1Envelope.fm);
  const step1NeedsUser = !!step1Envelope && step1ExitNeedsUser(step1Envelope.fm);

  const hasStep2Envelope = artifactBasenames.some(
    (n) => n.startsWith(`${campaignSlug}--`) && isExactStep2Envelope(n),
  );
  const hasG2ShellEvidence =
    !!evidence?.scriptRuns.g2 || progressGates.g2 === 'done' || progressGates.g2 === 'active';
  const po2Approved = loaded.po2Approved;
  const step1Acked = loaded.step1Acked;

  let tipGate = activeDefault.gate;
  let tipWait = !!activeDefault.wait;
  let phaseSub = tipWait ? 'ユーザー待ち' : '実行中';
  let phase = activeDefault.phase;

  if (maxStep === 1) {
    const tip = resolveStep1Tip({
      artifactBasenames,
      campaignSlug,
      hasReport,
      step1ExitReady,
      step1NeedsUser,
    });
    tipGate = tip.gate;
    tipWait = tip.wait;
    phaseSub = tip.phaseSub;
    markStep1GatesBeforeTip(
      states,
      tip.tipReport ? 'exit1' : tipGate,
      tip.markExit1Done,
      artifactBasenames,
      campaignSlug,
    );
    if (tip.tipReport) {
      phase = ORCH_STEP_ACTIVE[2]?.phase ?? phase;
    }
  } else if (maxStep === 2) {
    const tip = resolveStep2Tip({
      artifactBasenames,
      campaignSlug,
      hasReport,
      envelopeStatus: hasStep2Envelope ? step2Status : 'incomplete',
      approvalStatus: step2ApprovalStatus,
      hasG2ShellEvidence,
    });
    tipGate = tip.gate;
    tipWait = tip.wait;
    phaseSub = tip.phaseSub;
    markStep2GatesBeforeTip(states, tipGate, tip.markPo2Done, {
      hasReport,
      hasStep2: hasStep2Envelope,
      envelopeComplete: step2Status === 'complete',
    });
  } else if (activeStatus === 'complete' && maxStep < 6) {
    const phaseDef = metaWf.catalog.find(
      (p) => p.label.startsWith(activeDefault.phase.slice(0, 1)) || p.id === `s${maxStep}`,
    );
    if (phaseDef) {
      for (const g of phaseDef.gates) {
        // STOP gates stay pending/wait until explicit approval evidence.
        if (!metaWf.skip.includes(g.id) && g.type !== 'STOP') states[g.id] = 'done';
      }
    }
  }

  // Step ③/④: overlay envelope-default tip (rec3 / wait5) with work-gate evidence.
  if (implTestPhase.tipGate && maxStep >= 3 && maxStep <= 4) {
    tipGate = implTestPhase.tipGate;
    tipWait = !!implTestPhase.tipWait;
    phaseSub = implTestPhase.phaseSub ?? phaseSub;
    if (implTestPhase.phase) phase = implTestPhase.phase;
  }

  // The review exit is the transition into the boundary-only S5 view. The
  // next actionable gate is the explicit PO approval; the review internals
  // remain represented only by their exit evidence. While review_start is
  // observed (and exit is incomplete), tip stays on `review`.
  if (reviewPhase.tipGate) {
    tipGate = reviewPhase.tipGate;
    tipWait = !!reviewPhase.tipWait;
    phaseSub = reviewPhase.phaseSub ?? phaseSub;
  }

  if (states[tipGate] !== 'skipped' && states[tipGate] !== 'done') {
    states[tipGate] = tipWait ? 'wait' : 'active';
  }

  const report = loaded.reportUri;
  const campaign = campaignSlug;
  const label = sessionId ? sessionLabelOf(sessionId) : campaignSlug;
  const trackerText = loaded.context.trackerText;
  const reportText = loaded.context.reportText;
  const hasArchivedReport = !!loaded.context.hasArchivedReport;
  const trackerItem = loaded.hasTracker;

  const tipGateDef = findGateDef(metaWf, tipGate);
  const tipActor = metaFromGate(tipGateDef, modelConfig, evidence);

  const stream: StreamEvent[] = [];
  if (report) {
    stream.push(
      streamFromUri(
        report,
        phase,
        tipGateDef?.name ?? tipGate,
        tipGateDef?.skill ?? 'workflow-orchestrator',
        tipWait ? 'wait' : 'active',
        tipGate,
        tipGateDef,
        modelConfig,
        evidence,
      ),
    );
  } else {
    stream.push({
      ts: fmtTs(),
      step: phase,
      gate: tipGateDef?.name ?? tipGate,
      skill: tipGateDef?.skill ?? 'workflow-orchestrator',
      prompt: latestArtifact
        ? vscode.workspace.asRelativePath(latestArtifact)
        : `${campaignSlug} (report pending)`,
      status: tipWait ? 'wait' : 'active',
      gateId: tipGate,
      ...streamModelFields(tipGateDef, modelConfig, evidence),
    });
  }
  if (latestArtifact) {
    const step = parseStepFromArtifact(latestArtifact.fsPath);
    const envGateId = artifactGateId(path.basename(latestArtifact.fsPath), step);
    const envGateDef = envGateId ? findGateDef(metaWf, envGateId) : undefined;
    // Stream status is informational; DONE is decided by evidence contracts.
    const envPassed =
      latestArtifactStatus === 'complete' && (envGateId !== 's1-env' || step1Acked);
    stream.push(
      streamFromUri(
        latestArtifact,
        `Step ${maxStep}`,
        envGateDef?.name ?? `envelope step${maxStep}`,
        envGateDef?.skill ?? 'session-handover',
        envPassed ? 'pass' : 'active',
        envGateId,
        envGateDef,
        modelConfig,
        evidence,
      ),
    );
  }
  appendShellStreamEvents(stream, shellRuns, metaWf, modelConfig, evidence);

  const detailEvents = await loadMergedDetailEvents(
    index,
    tipGate,
    'orchestrator',
    loaded,
    metaWf,
  );

  const coreBase: Omit<DetectCore, 'gateExecution'> = {
    workflowId: 'orchestrator',
    gateStates: states,
    gateActors,
    stream,
    detailEvents,
    meta: {
      campaign,
      report: report ? vscode.workspace.asRelativePath(report) : '—',
      phase,
      phaseSub,
      gate: tipGate,
      skill: tipActor.skill,
      waitForUser: tipWait,
      nextAction: tipWait
        ? tipGate === 'report'
          ? 'Step ② レポート作成の開始を待っています。'
          : tipGate === 'exit1'
            ? '調査の不足項目への回答を待っています。'
            : tipGate === 'po2'
              ? '完成レポートのレビューと実装開始承認を待っています。'
              : tipGate === 'po5'
                ? 'PO 完了承認を待っています。'
                : tipGate === 'chk6'
                  ? '完了チェック6項目の確認を待っています。'
                  : '次の明示指示（実装開始 / レビュー開始 等）を待っています。'
        : undefined,
      aiProcessing: tipWait ? undefined : `${phase} を進行中…`,
      agentRole: tipActor.agentRole,
      agentModel: tipActor.agentModel,
      toolRole: tipActor.toolRole,
      toolName: tipActor.toolName,
      modelRole: tipActor.agentRole ?? tipActor.toolRole,
      model: tipActor.agentModel ?? tipActor.toolName,
      sessionId: sessionId || undefined,
      sessionLabel: label,
    },
    catalogs,
    reviewGroupProgress: loaded.reviewGroupProgress ?? undefined,
  };

  return attachGateExecution(coreBase, {
    workflowId: 'orchestrator',
    meta: metaWf,
    artifactBasenames,
    artifacts: artifactFmList,
    shellRuns,
    reportText,
    trackerText,
    hasArchivedReport,
    campaignSlug: campaign,
    hasReport,
    hasTracker: trackerItem,
    progressGates,
    po2Approved,
    step1Acked,
    analysisDepth: loaded.context.analysisDepth,
    subagentRuns: loaded.context.subagentRuns,
    reviewStarts: loaded.context.reviewStarts,
  });
}

/** Campaign-scoped orchestrator progress (merged member evidence). */
export async function detectOrchestratorProgress(
  campaignSlug: string,
  hintSessionId?: string,
): Promise<DetectCore | null> {
  if (!campaignSlug || isBootstrapSlug(campaignSlug)) return null;
  const catalogs = buildCatalogs();
  const paths = readPathConfig();
  return detectOrchestrator(catalogs, paths, campaignSlug, hintSessionId);
}

/** Build Step ① snapshot when turns/progress mention workflow-orchestrator and artifacts are not ready yet. */
export async function buildOrchestratorStep1Snapshot(
  sessionId: string,
  turnsHint?: string,
): Promise<DetectCore> {
  const catalogs = buildCatalogs();
  const metaWf = catalogs.orchestrator;
  const loaded = await loadEvidenceContext(sessionId, '', 'orchestrator');
  const [modelConfig, evidence] = await Promise.all([
    loadModelConfig(),
    loadActorEvidence(sessionId, metaWf.catalog.flatMap((p) => p.gates)),
  ]);
  const allGates = metaWf.catalog.flatMap((p) => p.gates);
  const gateActors = buildGateActorsMap(allGates, modelConfig, evidence);
  const states = pendingStates(metaWf);
  markPhasesDone(states, metaWf, ORCH_STEP_PHASES[1]);
  // No artifacts yet → tip at ga (not exit1).
  const tipGate = 'ga';
  const phase = ORCH_STEP_ACTIVE[1].phase;
  if (states[tipGate] !== 'skipped') {
    states[tipGate] = 'active';
  }
  const label = sessionLabelOf(sessionId);
  const tipGateDef = findGateDef(metaWf, tipGate);
  const tipActor = metaFromGate(tipGateDef, modelConfig, evidence);
  const meta: StateMeta = {
    campaign: '—',
    report: '—',
    phase,
    phaseSub: '実行中',
    gate: tipGate,
    skill: tipActor.skill,
    waitForUser: false,
    aiProcessing: `${phase} を進行中…（reports / artifacts 未作成）`,
    agentRole: tipActor.agentRole,
    agentModel: tipActor.agentModel,
    toolRole: tipActor.toolRole,
    toolName: tipActor.toolName,
    modelRole: tipActor.agentRole ?? tipActor.toolRole,
    model: tipActor.agentModel ?? tipActor.toolName,
    sessionId,
    sessionLabel: label,
  };
  const stream: StreamEvent[] = [
    {
      ts: fmtTs(),
      step: phase,
      gate: tipGateDef?.name ?? tipGate,
      skill: tipGateDef?.skill ?? 'workflow-orchestrator',
      prompt: turnsHint || `${sessionId}.turns.jsonl`,
      status: 'active',
      gateId: tipGate,
      ...streamModelFields(tipGateDef, modelConfig, evidence),
    },
  ];
  appendShellStreamEvents(stream, loaded.shellRuns, metaWf, modelConfig, evidence);
  const progressEvents = await loadDetailEvents(sessionId, tipGate, 'orchestrator');
  const evidenceEvents = buildEvidenceEvents('orchestrator', metaWf, loaded.context);
  const detailEvents = mergeDetailEvents(progressEvents, evidenceEvents);
  const coreBase: Omit<DetectCore, 'gateExecution'> = {
    workflowId: 'orchestrator',
    gateStates: states,
    gateActors,
    meta,
    stream,
    detailEvents,
    catalogs,
  };
  return attachGateExecution(coreBase, {
    workflowId: 'orchestrator',
    meta: metaWf,
    artifactBasenames: loaded.artifactBasenames,
    artifacts: loaded.context.artifacts,
    shellRuns: loaded.shellRuns,
    reportText: loaded.context.reportText,
    trackerText: loaded.context.trackerText,
    hasArchivedReport: loaded.context.hasArchivedReport,
    campaignSlug: '',
    hasReport: loaded.hasReport,
    hasTracker: loaded.hasTracker,
    progressGates: loaded.progressGates,
    po2Approved: loaded.po2Approved,
    step1Acked: loaded.step1Acked,
    analysisDepth: loaded.context.analysisDepth,
    subagentRuns: loaded.context.subagentRuns,
    reviewStarts: loaded.context.reviewStarts,
  });
}

/** Re-export for callers that still parse FM locally. */
export { parseFrontMatter };
