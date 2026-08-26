/**
 * Step ⑤ / ⑥ tip / maxStep from review + PO + chk6 evidence (vscode-free).
 * Campaign discovery (report/artifact required) stays in detectOrchestrator.
 * Envelope-derived maxStep is never trusted past Step ④.
 */

export type ReviewPhaseTipGate = 'review' | 'po5' | 'chk6' | 'garch';

const ENVELOPE_MAX_STEP = 4;

export function resolveReviewPhase(opts: {
  maxStep: number;
  reviewExitComplete: boolean;
  reviewStarted: boolean;
  po5Complete?: boolean;
  chk6Complete?: boolean;
}): {
  maxStep: number;
  tipGate?: ReviewPhaseTipGate;
  tipWait?: boolean;
  phaseSub?: string;
} {
  // Stale `--step5.md` / `--step6.md` must not keep maxStep at 5/6.
  let maxStep = Number.isFinite(opts.maxStep) ? Math.min(opts.maxStep, ENVELOPE_MAX_STEP) : 0;
  if (maxStep < 5 && (opts.reviewExitComplete || opts.reviewStarted)) {
    maxStep = 5;
  }
  if (opts.reviewExitComplete && opts.po5Complete) {
    maxStep = 6;
    if (opts.chk6Complete) {
      return {
        maxStep,
        tipGate: 'garch',
        tipWait: false,
        phaseSub: '実行中',
      };
    }
    return {
      maxStep,
      tipGate: 'chk6',
      tipWait: true,
      phaseSub: 'ユーザー待ち',
    };
  }
  if (maxStep !== 5) {
    return { maxStep };
  }
  if (opts.reviewExitComplete) {
    return {
      maxStep,
      tipGate: 'po5',
      tipWait: true,
      phaseSub: 'ユーザー待ち',
    };
  }
  if (opts.reviewStarted) {
    return {
      maxStep,
      tipGate: 'review',
      tipWait: false,
      phaseSub: '実行中',
    };
  }
  return { maxStep };
}
