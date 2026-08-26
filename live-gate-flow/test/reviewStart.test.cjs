/**
 * v0.14.1: review_start → review PROGRESS / tip / maxStep.
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { buildCatalogs } = require('../out/catalogs.js');
const {
  evaluateGateEvidence,
} = require('../out/gateEvidence.js');
const { resolveGateExecution, executionLabel } = require('../out/gateExecution.js');
const { parseProgressEvidence } = require('../out/progressParse.js');
const {
  isReviewPromptSummary,
  isReviewShellCommand,
} = require('../out/progressParse.js');
const {
  mergeProgressBits,
  mergeReviewStarts,
  mergeReviewActivity,
  reviewSignalBelongsToCampaign,
  applyReviewSignalsToProgressGates,
} = require('../out/campaignMerge.js');
const { resolveReviewPhase } = require('../out/reviewPhase.js');
const { buildCampaignList } = require('../out/campaignCore.js');

const catalogs = buildCatalogs();
const orch = catalogs.orchestrator;

function emptyCtx(over = {}) {
  return {
    workflowId: 'orchestrator',
    campaignSlug: 'TICKET-demo',
    artifacts: [],
    shellRuns: [],
    hasArchivedReport: false,
    po2Approved: false,
    step1Acked: false,
    ...over,
  };
}

function baseStates() {
  const states = {};
  for (const p of orch.catalog) {
    for (const g of p.gates) states[g.id] = 'pending';
  }
  return states;
}

function execCtx(over = {}) {
  return {
    workflowId: 'orchestrator',
    meta: orch,
    gateStates: baseStates(),
    stream: [],
    artifactBasenames: [],
    artifacts: [],
    shellRuns: [],
    campaignSlug: 'TICKET-demo',
    hasReport: true,
    hasTracker: false,
    ...over,
  };
}

describe('v0.14.1: parseProgressEvidence review_start', () => {
  it('collects model-less review_start with gate_id=review', () => {
    const text = [
      JSON.stringify({
        kind: 'review_start',
        at: '2026-08-17T10:00:00.000Z',
        extra: { gate_id: 'review', campaign: 'TICKET-demo', pr: '507' },
      }),
    ].join('\n');
    const ev = parseProgressEvidence(text);
    assert.equal(ev.reviewStarts.length, 1);
    assert.equal(ev.reviewStarts[0].gateId, 'review');
    assert.equal(ev.reviewStarts[0].campaign, 'TICKET-demo');
    assert.equal(ev.reviewStarts[0].pr, '507');
    assert.equal(ev.subagents.length, 0);
  });

  it('treats missing gate_id as review; ignores other gate_id', () => {
    const text = [
      JSON.stringify({ kind: 'review_start', extra: {} }),
      JSON.stringify({ kind: 'review_start', extra: { gate_id: 'wait5' } }),
      JSON.stringify({ kind: 'review_start', extra: { gate_id: 'review' } }),
    ].join('\n');
    const ev = parseProgressEvidence(text);
    assert.equal(ev.reviewStarts.length, 2);
    assert.ok(ev.reviewStarts.every((r) => r.gateId === 'review'));
  });

  it('does not require extra.model (MAIN gating skipped for review_start)', () => {
    const text = JSON.stringify({
      kind: 'review_start',
      summary: 'PR review started',
      extra: { gate_id: 'review' },
    });
    const ev = parseProgressEvidence(text);
    assert.equal(ev.reviewStarts.length, 1);
    assert.equal(ev.mainModel, undefined);
  });
});

describe('v0.14.1: merge reviewStarts → progressGates.review', () => {
  it('member-session review_start sets progressGates.review=active', () => {
    const parent = parseProgressEvidence('');
    const child = parseProgressEvidence(
      JSON.stringify({
        kind: 'review_start',
        at: '2026-08-17T11:00:00.000Z',
        extra: { gate_id: 'review', campaign: 'TICKET-demo' },
      }),
    );
    const bits = mergeProgressBits({
      shells: [[], []],
      subagents: [parent.subagents, child.subagents],
      reviewStarts: [parent.reviewStarts, child.reviewStarts],
    });
    assert.equal(bits.progressGates.review, 'active');
    assert.equal(bits.reviewStarts.length, 1);
    assert.deepEqual(
      mergeReviewStarts([[], child.reviewStarts]).map((r) => r.gateId),
      ['review'],
    );
  });
});

describe('v0.14.1: review execution badge 3-state', () => {
  const reportExit = '- [x] PRレビュー検証完了\n';

  it('review_start only → PROGRESS', () => {
    const execution = resolveGateExecution(
      execCtx({
        progressGates: { review: 'active' },
      }),
    );
    assert.equal(execution.review, 'active');
    assert.equal(executionLabel(execution.review), 'PROGRESS');
    assert.equal(evaluateGateEvidence('orchestrator', 'review', emptyCtx()), 'none');
  });

  it('completion check → DONE even with review_start active', () => {
    const execution = resolveGateExecution(
      execCtx({
        progressGates: { review: 'active' },
        reportText: reportExit,
      }),
    );
    assert.equal(execution.review, 'done');
    assert.equal(executionLabel(execution.review), 'DONE');
  });

  it('neither start nor exit → SKIP / evidence none', () => {
    const execution = resolveGateExecution(execCtx());
    assert.equal(evaluateGateEvidence('orchestrator', 'review', emptyCtx()), 'none');
    assert.equal(executionLabel(execution.review ?? 'pending'), 'SKIP');
  });
});

describe('v0.14.1: resolveReviewPhase tip / maxStep', () => {
  it('start only → tip review, maxStep 5', () => {
    const r = resolveReviewPhase({
      maxStep: 4,
      reviewExitComplete: false,
      reviewStarted: true,
    });
    assert.equal(r.maxStep, 5);
    assert.equal(r.tipGate, 'review');
    assert.equal(r.tipWait, false);
    assert.equal(r.phaseSub, '実行中');
  });

  it('exit complete → tip po5 even if started', () => {
    const r = resolveReviewPhase({
      maxStep: 4,
      reviewExitComplete: true,
      reviewStarted: true,
    });
    assert.equal(r.maxStep, 5);
    assert.equal(r.tipGate, 'po5');
    assert.equal(r.tipWait, true);
  });

  it('step4 only without review signals keeps maxStep 4', () => {
    const r = resolveReviewPhase({
      maxStep: 4,
      reviewExitComplete: false,
      reviewStarted: false,
    });
    assert.equal(r.maxStep, 4);
    assert.equal(r.tipGate, undefined);
  });
});

describe('v0.14.12: review_start completes the review GO boundary', () => {
  it('keeps campaign-scoped review_start for wait5 and review phase transition', () => {
    const start = {
      gateId: 'review',
      campaign: 'TICKET-demo',
      at: '2026-08-20T02:03:04.000Z',
    };
    const bits = mergeProgressBits({
      shells: [[]],
      subagents: [[]],
      reviewStarts: [[start]],
      campaignSlug: 'TICKET-demo',
    });
    assert.equal(bits.reviewStarts.length, 1);
    assert.equal(bits.reviewStarts[0].campaign, 'TICKET-demo');
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'wait5',
        emptyCtx({ reviewStarts: bits.reviewStarts }),
      ),
      'pass',
    );

    const execution = resolveGateExecution(
      execCtx({
        reviewStarts: bits.reviewStarts,
        progressGates: bits.progressGates,
      }),
    );
    assert.equal(execution.wait5, 'done');
    assert.notEqual(execution.review, 'done');

    const phase = resolveReviewPhase({
      maxStep: 4,
      reviewExitComplete: false,
      reviewStarted: bits.progressGates.review === 'active',
    });
    assert.equal(phase.maxStep, 5);
    assert.equal(phase.tipGate, 'review');
  });

  it('does not complete wait5 from review_start belonging to another campaign', () => {
    const foreign = {
      gateId: 'review',
      campaign: 'OTHER-CAMPAIGN',
      at: '2026-08-20T02:03:04.000Z',
    };
    const bits = mergeProgressBits({
      shells: [[]],
      subagents: [[]],
      reviewStarts: [[foreign]],
      campaignSlug: 'TICKET-demo',
    });
    assert.equal(bits.reviewStarts.length, 0);
    const execution = resolveGateExecution(
      execCtx({
        reviewStarts: bits.reviewStarts,
        progressGates: bits.progressGates,
      }),
    );
    assert.notEqual(execution.wait5, 'done');
    assert.notEqual(execution.review, 'done');
  });
});

describe('campaign recovery before Step⑤ review', () => {
  it('restores Step④ artifact-only campaign and advances it to review', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [
        { basename: 'BACKLOG-1502-keepfields--step4.md', mtimeMs: 400 },
      ],
      bootstraps: [{ sessionId: 'stale-bootstrap', lastActivityMs: 500 }],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].slug, 'BACKLOG-1502-keepfields');
    assert.equal(items[0].kind, 'artifact-pending');

    const phase = resolveReviewPhase({
      maxStep: 4,
      reviewExitComplete: false,
      reviewStarted: true,
    });
    assert.equal(phase.maxStep, 5);
    assert.equal(phase.tipGate, 'review');
    assert.equal(phase.phaseSub, '実行中');

    const execution = resolveGateExecution(
      execCtx({
        hasReport: false,
        artifactBasenames: ['BACKLOG-1502-keepfields--step4.md'],
        progressGates: { review: 'active' },
      }),
    );
    assert.notEqual(execution.po5, 'done');
    assert.notEqual(execution.g6, 'done');
  });
});

describe('v0.14.7: resolveReviewPhase S6 promotion', () => {
  it('po5 only without review exit does not promote to S6', () => {
    const r = resolveReviewPhase({
      maxStep: 4,
      reviewExitComplete: false,
      reviewStarted: false,
      po5Complete: true,
    });
    assert.equal(r.maxStep, 4);
    assert.equal(r.tipGate, undefined);
  });

  it('review exit + po5 → maxStep 6, tip chk6 wait', () => {
    const r = resolveReviewPhase({
      maxStep: 4,
      reviewExitComplete: true,
      reviewStarted: true,
      po5Complete: true,
    });
    assert.equal(r.maxStep, 6);
    assert.equal(r.tipGate, 'chk6');
    assert.equal(r.tipWait, true);
    assert.equal(r.phaseSub, 'ユーザー待ち');
  });

  it('chk6 complete → tip garch', () => {
    const r = resolveReviewPhase({
      maxStep: 4,
      reviewExitComplete: true,
      reviewStarted: true,
      po5Complete: true,
      chk6Complete: true,
    });
    assert.equal(r.maxStep, 6);
    assert.equal(r.tipGate, 'garch');
    assert.equal(r.tipWait, false);
    assert.equal(r.phaseSub, '実行中');
  });

  it('stale maxStep 6 without review+po5 is clamped', () => {
    const r = resolveReviewPhase({
      maxStep: 6,
      reviewExitComplete: false,
      reviewStarted: false,
    });
    assert.equal(r.maxStep, 4);
    assert.equal(r.tipGate, undefined);
  });
});

describe('v0.14.1: progress-only does not create campaign', () => {
  it('buildCampaignList ignores progress-only (no report/artifact)', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [],
      bootstraps: [],
    });
    assert.equal(items.length, 0);
  });
});

describe('v0.14.7: rev-run PR prompt / github-pr-*-safe', () => {
  it('PR URL prompt → reviewActivity + progressGates.review=active', () => {
    const text = JSON.stringify({
      kind: 'prompt',
      at: '2026-08-19T01:00:00.000Z',
      summary: 'https://github.com/acme/pos-necpf-service/pull/510 のレビューを進めて',
      extra: { model: 'gpt-5', campaign: 'BACKLOG-1502-keepfields' },
    });
    const ev = parseProgressEvidence(text);
    assert.equal(ev.reviewActivity.length, 1);
    assert.equal(ev.reviewActivity[0].kind, 'prompt');
    assert.equal(ev.reviewActivity[0].campaign, 'BACKLOG-1502-keepfields');
    const bits = mergeProgressBits({
      shells: [[]],
      subagents: [ev.subagents],
      reviewStarts: [ev.reviewStarts],
      reviewActivity: [ev.reviewActivity],
      campaignSlug: 'BACKLOG-1502-keepfields',
    });
    assert.equal(bits.progressGates.review, 'active');
    const r = resolveReviewPhase({
      maxStep: 4,
      reviewExitComplete: false,
      reviewStarted: bits.progressGates.review === 'active',
    });
    assert.equal(r.tipGate, 'review');
    const execution = resolveGateExecution(
      execCtx({ progressGates: bits.progressGates }),
    );
    assert.equal(execution.review, 'active');
    assert.equal(executionLabel(execution.review), 'PROGRESS');
  });

  it('github-pr-reviews-safe shell → review active', () => {
    const text = JSON.stringify({
      kind: 'shell',
      at: '2026-08-19T01:01:00.000Z',
      summary: 'bin/github-pr-reviews-safe 510',
      extra: { model: 'gpt-5', exit_code: 0 },
    });
    const ev = parseProgressEvidence(text);
    assert.equal(ev.reviewActivity.length, 1);
    assert.equal(ev.reviewActivity[0].kind, 'shell');
    const bits = mergeProgressBits({
      shells: [[]],
      subagents: [[]],
      reviewActivity: [ev.reviewActivity],
    });
    assert.equal(bits.progressGates.review, 'active');
  });

  it('comment/reply-safe leading tokens also count', () => {
    assert.equal(isReviewShellCommand('bin/github-pr-comment-safe 510 --body hi'), true);
    assert.equal(isReviewShellCommand('./bin/github-pr-reply-safe 510'), true);
    assert.equal(isReviewPromptSummary('see PR #510'), true);
    assert.equal(isReviewPromptSummary('https://github.com/acme/repo/pull/9'), true);
    const { gatesForCommand } = require('../out/gateCommandMap.js');
    assert.deepEqual(gatesForCommand('bin/github-pr-reviews-safe 510'), []);
  });

  it('quoted text / heredoc / output_tail do not false-positive', () => {
    assert.equal(
      isReviewShellCommand("grep 'bin/github-pr-reviews-safe' README.md"),
      false,
    );
    assert.equal(
      isReviewShellCommand("python <<'PY'\nbin/github-pr-reviews-safe\nPY"),
      false,
    );
    assert.equal(
      isReviewPromptSummary("ignore 'https://github.com/acme/repo/pull/1' in quotes"),
      false,
    );
    const hidden = parseProgressEvidence(
      JSON.stringify({
        kind: 'shell',
        summary: 'echo hello',
        extra: {
          model: 'gpt-5',
          output_tail: 'bin/github-pr-reviews-safe 510\nhttps://github.com/acme/repo/pull/510',
        },
      }),
    );
    assert.equal(hidden.reviewActivity.length, 0);
  });

  it('reviews file existence only → review active; no exit → not DONE', () => {
    const gates = applyReviewSignalsToProgressGates({}, { hasReviewReport: true });
    assert.equal(gates.review, 'active');
    const execution = resolveGateExecution(execCtx({ progressGates: gates }));
    assert.equal(executionLabel(execution.review), 'PROGRESS');
    assert.equal(evaluateGateEvidence('orchestrator', 'review', emptyCtx()), 'none');
  });

  it('exit evidence still DONE / tip po5 even with review activity', () => {
    const execution = resolveGateExecution(
      execCtx({
        progressGates: { review: 'active' },
        reportText: '- [x] PRレビュー検証完了\n',
      }),
    );
    assert.equal(execution.review, 'done');
    const r = resolveReviewPhase({
      maxStep: 4,
      reviewExitComplete: true,
      reviewStarted: true,
    });
    assert.equal(r.tipGate, 'po5');
  });
});

describe('v0.14.7: campaign boundary for review signals', () => {
  it('drops review activity tagged for another campaign', () => {
    const foreign = parseProgressEvidence(
      JSON.stringify({
        kind: 'prompt',
        summary: 'https://github.com/acme/repo/pull/1',
        extra: { campaign: 'OTHER-CAMPAIGN' },
      }),
    );
    const bits = mergeProgressBits({
      shells: [[]],
      subagents: [[]],
      reviewActivity: [foreign.reviewActivity],
      campaignSlug: 'BACKLOG-1502-keepfields',
    });
    assert.equal(bits.reviewActivity.length, 0);
    assert.equal(bits.progressGates.review, undefined);
  });

  it('keeps untagged activity from a member session', () => {
    assert.equal(
      reviewSignalBelongsToCampaign({}, 'BACKLOG-1502-keepfields', true),
      true,
    );
    assert.equal(
      reviewSignalBelongsToCampaign({}, 'BACKLOG-1502-keepfields', false),
      false,
    );
    const untagged = parseProgressEvidence(
      JSON.stringify({
        kind: 'shell',
        summary: 'bin/github-pr-reviews-safe 510',
      }),
    );
    const bits = mergeProgressBits({
      shells: [[]],
      subagents: [[]],
      reviewActivity: [untagged.reviewActivity],
      campaignSlug: 'BACKLOG-1502-keepfields',
    });
    assert.equal(bits.reviewActivity.length, 1);
    assert.equal(bits.progressGates.review, 'active');
  });

  it('drops review_start tagged for another campaign', () => {
    const foreign = parseProgressEvidence(
      JSON.stringify({
        kind: 'review_start',
        extra: { gate_id: 'review', campaign: 'OTHER' },
      }),
    );
    assert.equal(
      mergeReviewStarts([foreign.reviewStarts], 'BACKLOG-1502-keepfields').length,
      0,
    );
    assert.equal(
      mergeReviewActivity(
        [[{ kind: 'prompt', summary: '#1', campaign: 'OTHER' }]],
        'BACKLOG-1502-keepfields',
      ).length,
      0,
    );
  });
});
