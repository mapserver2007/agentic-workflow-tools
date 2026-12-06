/**
 * Step ③ / ④ tip / maxStep from impl + test evidence (vscode-free).
 * Envelope-derived maxStep stays at 3 while `--step3.md` is the latest file;
 * Step ④ work (test4 success stop, quality-gate / g4v PROGRESS) must promote
 * like `review_start` does for Step ⑤ — otherwise the orange tip lags the boxes.
 */

export type ImplTestTipGate =
  | 'impl3'
  | 'rec3'
  | 'g4e'
  | 'test4'
  | 'g4v'
  | 'rec4'
  | 'wait5';

export interface ImplTestPhaseInput {
  maxStep: number;
  impl3Started?: boolean;
  impl3Complete?: boolean;
  rec3Complete?: boolean;
  /** Subagent start (PROGRESS) — used for intra-phase tip, not ③→④ promotion. */
  test4Started?: boolean;
  /** Successful subagent stop / contract PASS. */
  test4Complete?: boolean;
  g4eProgress?: boolean;
  g4eComplete?: boolean;
  /** quality-gate / verify shell or g4v contract activity (incl. fail). */
  g4vProgress?: boolean;
  g4vComplete?: boolean;
  rec4Complete?: boolean;
}

const STEP3_PHASE = '③ 実装';
const STEP4_PHASE = '④ テスト';

const STEP4_NEXT: Record<'g4e' | 'test4' | 'g4v' | 'rec4', ImplTestTipGate> = {
  g4e: 'test4',
  test4: 'g4v',
  g4v: 'rec4',
  rec4: 'wait5',
};

function running(gate: ImplTestTipGate): {
  maxStep: number;
  tipGate: ImplTestTipGate;
  tipWait: boolean;
  phaseSub: string;
  phase: string;
} {
  return {
    maxStep: 4,
    tipGate: gate,
    tipWait: false,
    phaseSub: '実行中',
    phase: STEP4_PHASE,
  };
}

function waitingWait5(): {
  maxStep: number;
  tipGate: ImplTestTipGate;
  tipWait: boolean;
  phaseSub: string;
  phase: string;
} {
  return {
    maxStep: 4,
    tipGate: 'wait5',
    tipWait: true,
    phaseSub: 'ユーザー待ち',
    phase: STEP4_PHASE,
  };
}

function resolveStep4Tip(opts: ImplTestPhaseInput): {
  maxStep: number;
  tipGate: ImplTestTipGate;
  tipWait: boolean;
  phaseSub: string;
  phase: string;
} {
  if (opts.rec4Complete) return waitingWait5();

  const chain: Array<{
    id: 'g4e' | 'test4' | 'g4v' | 'rec4';
    started: boolean;
    complete: boolean;
  }> = [
    {
      id: 'g4e',
      started: !!(opts.g4eProgress || opts.g4eComplete),
      complete: !!opts.g4eComplete,
    },
    {
      id: 'test4',
      started: !!(opts.test4Started || opts.test4Complete),
      complete: !!opts.test4Complete,
    },
    {
      id: 'g4v',
      started: !!(opts.g4vProgress || opts.g4vComplete),
      complete: !!opts.g4vComplete,
    },
    { id: 'rec4', started: !!opts.rec4Complete, complete: !!opts.rec4Complete },
  ];

  let last: (typeof chain)[number] | undefined;
  for (const g of chain) {
    if (g.started) last = g;
  }
  if (!last) return waitingWait5();
  if (!last.complete) return running(last.id);
  const next = STEP4_NEXT[last.id];
  if (next === 'wait5') return waitingWait5();
  return running(next);
}

/** True when a shell run is quality-gate / foundation-gate / verify (g4v PROGRESS). */
export function hasQualityGateProgress(
  shellRuns: Array<{ command: string; commandKey: string | null; gateIds: string[] }>,
): boolean {
  return shellRuns.some(
    (r) =>
      r.gateIds.includes('g4v') ||
      r.commandKey === 'verify' ||
      r.commandKey === 'foundation-self' ||
      r.commandKey === 'step5' ||
      /quality-gate/.test(r.command) ||
      /foundation-gate/.test(r.command),
  );
}

/** True when a shell run is the Step ④ envelope check (g4e). */
export function hasG4eShellProgress(
  shellRuns: Array<{ command: string; commandKey: string | null; gateIds: string[] }>,
): boolean {
  return shellRuns.some((r) => r.gateIds.includes('g4e') || r.commandKey === 'step4');
}

export function resolveImplTestPhase(opts: ImplTestPhaseInput): {
  maxStep: number;
  tipGate?: ImplTestTipGate;
  tipWait?: boolean;
  phaseSub?: string;
  phase?: string;
} {
  let maxStep = Number.isFinite(opts.maxStep) ? opts.maxStep : 0;
  if (maxStep >= 5) return { maxStep };

  const promoteTo4 = !!(opts.test4Complete || opts.g4vProgress || opts.g4vComplete);
  if (maxStep >= 3 && maxStep < 4 && promoteTo4) {
    maxStep = 4;
  }

  if (maxStep === 4) {
    return resolveStep4Tip(opts);
  }

  if (maxStep !== 3) return { maxStep };

  if (opts.impl3Started && !opts.impl3Complete && !opts.rec3Complete) {
    return {
      maxStep,
      tipGate: 'impl3',
      tipWait: false,
      phaseSub: '実行中',
      phase: STEP3_PHASE,
    };
  }
  return {
    maxStep,
    tipGate: 'rec3',
    tipWait: false,
    phaseSub: '実行中',
    phase: STEP3_PHASE,
  };
}
