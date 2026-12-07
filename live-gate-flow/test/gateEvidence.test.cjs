/**
 * Unit tests for gate evidence contracts (node:test).
 * Run: npm test
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { buildCatalogs } = require('../out/catalogs.js');
const {
  evaluateGateEvidence,
  explainGateEvidence,
  isStep1ExitReady,
} = require('../out/gateEvidence.js');
const { ORCH_EVIDENCE, evidenceRuleFor } = require('../out/gateEvidenceContract.js');
const { resolveGateExecution } = require('../out/gateExecution.js');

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
    hasReport: false,
    hasTracker: false,
    ...over,
  };
}

describe('ORCH evidence contract coverage', () => {
  it('maps every public ORCH gate', () => {
    const ids = orch.catalog.flatMap((p) => p.gates.map((g) => g.id));
    for (const id of ids) {
      assert.ok(ORCH_EVIDENCE[id], `missing rule for ${id}`);
      assert.ok(evidenceRuleFor('orchestrator', id));
    }
  });

  it('provides neverAuto stubs for mdocs/gotchas', () => {
    assert.equal(evidenceRuleFor('mdocs', 'md-scan')?.class, 'neverAuto');
    assert.equal(evidenceRuleFor('gotchas', 'gt-parse')?.class, 'neverAuto');
  });
});

describe('pre-arch / pre-warn', () => {
  it('session json alone does not DONE pre-arch', () => {
    const states = baseStates();
    states['pre-arch'] = 'done';
    states['pre-warn'] = 'done';
    const execution = resolveGateExecution(
      execCtx({
        hasSessionJson: true,
        gateStates: states,
      }),
    );
    assert.notEqual(execution['pre-arch'], 'done');
    assert.notEqual(execution['pre-warn'], 'done');
  });

  it('PASS ARCH banner → pre-arch DONE; overall PASS → pre-warn DONE', () => {
    const shellRuns = [
      {
        command: 'bash .cursor/skills/session-handover/scripts/workflow-gate.sh session-start',
        commandKey: 'session-start',
        gateIds: ['pre-arch', 'pre-warn'],
        exitCode: 0,
        outputTail:
          '[PASS] archives 取り残しなし (G-SESSION-ARCH-001)\n=== session-start gate: PASS ===\n',
        status: 'pass',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'pre-arch', emptyCtx({ shellRuns })), 'pass');
    assert.equal(evaluateGateEvidence('orchestrator', 'pre-warn', emptyCtx({ shellRuns })), 'pass');
    const execution = resolveGateExecution(execCtx({ shellRuns }));
    assert.equal(execution['pre-arch'], 'skip');
    assert.equal(execution['pre-warn'], 'skip');
  });

  it('FAIL ARCH banner → pre-arch fail', () => {
    const shellRuns = [
      {
        command: 'workflow-gate.sh session-start',
        commandKey: 'session-start',
        gateIds: ['pre-arch', 'pre-warn'],
        exitCode: 1,
        outputTail:
          '[FAIL] 完了 6/6 のレポートが reports/ 直下に残存しています (G-SESSION-ARCH-001)\n=== session-start gate: FAIL ===\n',
        status: 'fail',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'pre-arch', emptyCtx({ shellRuns })), 'fail');
  });
});

describe('artifact / stop / neverAuto', () => {
  it('g4v verify PASS via exit 0', () => {
    const shellRuns = [
      {
        command: 'bin/quality-gate verify',
        commandKey: 'verify',
        gateIds: ['g4v'],
        exitCode: 0,
        outputTail: '=== quality-gate verify ===\n',
        status: 'pass',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'g4v', emptyCtx({ shellRuns })), 'pass');
    assert.equal(resolveGateExecution(execCtx({ shellRuns })).g4v, 'done');
  });

  it('g4v without exit_code is not DONE', () => {
    const shellRuns = [
      {
        command: 'bin/quality-gate verify',
        commandKey: 'verify',
        gateIds: ['g4v'],
        outputTail: '=== quality-gate verify ===\n',
        status: 'unknown',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'g4v', emptyCtx({ shellRuns })), 'none');
  });

  it('po2 approved → DONE', () => {
    assert.equal(
      evaluateGateEvidence('orchestrator', 'po2', emptyCtx({ po2Approved: true })),
      'pass',
    );
    assert.equal(resolveGateExecution(execCtx({ po2Approved: true })).po2, 'done');
  });

  it('adr never auto-DONE', () => {
    assert.equal(evaluateGateEvidence('orchestrator', 'adr', emptyCtx()), 'none');
    const states = baseStates();
    states.adr = 'done';
    const execution = resolveGateExecution(
      execCtx({
        gateStates: states,
        stream: [
          {
            ts: '00:00:00',
            step: '',
            gate: 'adr',
            skill: '',
            prompt: 'x',
            status: 'pass',
            gateId: 'adr',
          },
        ],
      }),
    );
    assert.notEqual(execution.adr, 'done');
  });

  it('ga requires gate_a PASS + complete, not mere file presence', () => {
    const artifacts = [{ basename: 'TICKET-demo--step1-normalize.md', fm: { status: 'incomplete' } }];
    assert.equal(evaluateGateEvidence('orchestrator', 'ga', emptyCtx({ artifacts })), 'none');
    artifacts[0].fm = { status: 'complete', gate_a: 'PASS' };
    assert.equal(evaluateGateEvidence('orchestrator', 'ga', emptyCtx({ artifacts })), 'pass');
  });
});

describe('explainGateEvidence', () => {
  it('ga: missing → none + requirement; incomplete → none; complete+PASS → pass + ref', () => {
    const missing = explainGateEvidence('orchestrator', 'ga', emptyCtx());
    assert.equal(missing.verdict, 'none');
    assert.ok(missing.traces.length >= 1);
    assert.match(missing.traces[0].requirement, /step1-normalize|gate_a|status/);
    assert.match(missing.traces[0].reason, /未達|未検出/);

    const incomplete = explainGateEvidence(
      'orchestrator',
      'ga',
      emptyCtx({
        artifacts: [
          { basename: 'TICKET-demo--step1-normalize.md', fm: { status: 'incomplete' } },
        ],
      }),
    );
    assert.equal(incomplete.verdict, 'none');
    assert.match(incomplete.traces[0].reason, /未達/);

    const ok = explainGateEvidence(
      'orchestrator',
      'ga',
      emptyCtx({
        artifacts: [
          {
            basename: 'TICKET-demo--step1-normalize.md',
            fm: { status: 'complete', gate_a: 'PASS' },
          },
        ],
      }),
    );
    assert.equal(ok.verdict, 'pass');
    assert.equal(ok.traces[0].ref, 'TICKET-demo--step1-normalize.md');
    assert.match(ok.traces[0].reason, /status=complete/);
    assert.match(ok.traces[0].reason, /gate_a=PASS/);
  });

  it('pre-arch: FAIL banner → fail; 0 runs → none', () => {
    const none = explainGateEvidence('orchestrator', 'pre-arch', emptyCtx());
    assert.equal(none.verdict, 'none');
    assert.match(none.traces[0].reason, /実行 0/);

    const fail = explainGateEvidence(
      'orchestrator',
      'pre-arch',
      emptyCtx({
        shellRuns: [
          {
            command: 'workflow-gate.sh session-start',
            commandKey: 'session-start',
            gateIds: ['pre-arch', 'pre-warn'],
            exitCode: 1,
            outputTail:
              '[FAIL] archives (G-SESSION-ARCH-001)\n=== session-start gate: FAIL ===\n',
            status: 'fail',
          },
        ],
      }),
    );
    assert.equal(fail.verdict, 'fail');
    assert.match(fail.traces[0].reason, /FAIL/);
  });

  it('adr neverAuto → source manual, none', () => {
    const explained = explainGateEvidence('orchestrator', 'adr', emptyCtx());
    assert.equal(explained.verdict, 'none');
    assert.equal(explained.traces[0].source, 'manual');
    assert.match(explained.traces[0].reason, /自動判定なし/);
  });
});

describe('subagentRun work gates', () => {
  it('maps investigate / deep / impl3 / test4 contracts', () => {
    for (const id of ['investigate', 'deep', 'impl3', 'test4']) {
      assert.equal(evidenceRuleFor('orchestrator', id)?.class, 'subagentRun', id);
    }
  });

  it('start-only is not DONE; success stop → DONE; fail stop → FAIL', () => {
    const startOnly = [
      { gateIds: ['impl3'], stopped: false, at: '2026-01-01T00:00:00Z' },
    ];
    assert.equal(
      evaluateGateEvidence('orchestrator', 'impl3', emptyCtx({ subagentRuns: startOnly })),
      'none',
    );
    assert.notEqual(resolveGateExecution(execCtx({ subagentRuns: startOnly })).impl3, 'done');

    const ok = [
      {
        id: 's1',
        gateIds: ['impl3'],
        stopped: true,
        status: 'completed',
        at: '2026-01-01T00:00:01Z',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'impl3', emptyCtx({ subagentRuns: ok })), 'pass');
    assert.equal(resolveGateExecution(execCtx({ subagentRuns: ok })).impl3, 'done');

    const fail = [
      {
        id: 's2',
        gateIds: ['impl3'],
        stopped: true,
        status: 'failed',
        at: '2026-01-01T00:00:02Z',
      },
    ];
    assert.equal(
      evaluateGateEvidence('orchestrator', 'impl3', emptyCtx({ subagentRuns: fail })),
      'fail',
    );
    assert.equal(resolveGateExecution(execCtx({ subagentRuns: fail })).impl3, 'fail');
  });

  it('artifact alone does not DONE work gates', () => {
    const artifacts = [
      {
        basename: 'TICKET-demo--step3.md',
        fm: {
          status: 'complete',
          changed_files: 'a.ts',
          untracked_files: '[]',
          base_commit_sha: 'abc',
          impl_summary: 'x',
          adr_needed: 'no',
        },
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'rec3', emptyCtx({ artifacts })), 'pass');
    assert.equal(evaluateGateEvidence('orchestrator', 'impl3', emptyCtx({ artifacts })), 'none');
  });

  it('deep requires 2 success stops; one is none; standard depth is N/A', () => {
    const one = [
      { id: 'a', gateIds: ['deep'], stopped: true, status: 'completed' },
    ];
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'deep',
        emptyCtx({ analysisDepth: 'deep', subagentRuns: one }),
      ),
      'none',
    );

    const two = [
      { id: 'a', gateIds: ['deep'], stopped: true, status: 'completed' },
      { id: 'b', gateIds: ['deep'], stopped: true, status: 'completed' },
    ];
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'deep',
        emptyCtx({ analysisDepth: 'deep', subagentRuns: two }),
      ),
      'pass',
    );
    assert.equal(
      resolveGateExecution(
        execCtx({ analysisDepth: 'deep', subagentRuns: two }),
      ).deep,
      'done',
    );

    assert.equal(
      resolveGateExecution(execCtx({ analysisDepth: 'standard', subagentRuns: two })).deep,
      'skip',
    );
  });
});

describe('v0.14.0: S5 boundary gates', () => {
  const { gatesForCommand } = require('../out/gateCommandMap.js');

  const reportExit = '- [x] PRレビュー検証完了\n';
  const trackerApproved = '## レビュー完了承認\n承認取得済み\n';
  const trackerOpen = '## レビュー完了承認\n未対応あり\n';

  it('pre phase gates are skip (UI hidden); contracts still evaluate', () => {
    const pre = orch.catalog.find((p) => p.id === 'pre');
    assert.ok(pre);
    const visible = pre.gates.filter((g) => !orch.skip.includes(g.id)).map((g) => g.id);
    assert.deepEqual(visible, []);
    for (const id of ['pre-arch', 'pre-warn']) {
      assert.ok(orch.skip.includes(id), id);
    }
    const execution = resolveGateExecution(execCtx());
    assert.equal(execution['pre-arch'], 'skip');
    assert.equal(execution['pre-warn'], 'skip');
  });

  it('S5 catalog keeps devin/url/review/po5/g6; ORCH_SKIP has no g5', () => {
    const s5 = orch.catalog.find((p) => p.id === 's5');
    assert.ok(s5);
    assert.deepEqual(
      s5.gates.map((g) => g.id),
      ['devin', 'url', 'review', 'po5', 'g6'],
    );
    assert.ok(!orch.skip.includes('g5'));
    const wait5 = orch.catalog
      .find((p) => p.id === 's4')
      ?.gates.find((g) => g.id === 'wait5');
    assert.ok(wait5);
  });

  it('S5 visible gates are review + po5 + g6; devin/url are skip', () => {
    const s5 = orch.catalog.find((p) => p.id === 's5');
    assert.ok(s5);
    const visible = s5.gates.filter((g) => !orch.skip.includes(g.id)).map((g) => g.id);
    assert.deepEqual(visible, ['review', 'po5', 'g6']);
    for (const id of ['devin', 'url']) {
      assert.ok(orch.skip.includes(id), id);
    }
    const execution = resolveGateExecution(execCtx());
    assert.equal(execution.devin, 'skip');
    assert.equal(execution.url, 'skip');
    assert.ok(!orch.skip.includes('review'));
  });

  it('review_start completes wait5 but not review', () => {
    const reviewStart = {
      gateId: 'review',
      campaign: 'TICKET-demo',
      at: '2026-08-20T01:02:03.000Z',
    };
    const ctx = emptyCtx({ reviewStarts: [reviewStart] });
    assert.equal(ORCH_EVIDENCE.wait5.rules.some((r) => r.class === 'reviewStart'), true);
    assert.equal(evaluateGateEvidence('orchestrator', 'wait5', ctx), 'pass');
    assert.equal(evaluateGateEvidence('orchestrator', 'review', ctx), 'none');
    const trace = explainGateEvidence('orchestrator', 'wait5', ctx).traces.find(
      (t) => t.source === 'progress' && t.verdict === 'pass',
    );
    assert.ok(trace);
    assert.equal(trace.ref, 'review_start');
    assert.equal(trace.at, reviewStart.at);

    const execution = resolveGateExecution(execCtx({ reviewStarts: [reviewStart] }));
    assert.equal(execution.wait5, 'done');
    assert.notEqual(execution.review, 'done');
  });

  it('wait5 stays pending without review_start even when phase state is done', () => {
    const gateStates = baseStates();
    gateStates.wait5 = 'done';
    const execution = resolveGateExecution(execCtx({ gateStates }));
    assert.notEqual(execution.wait5, 'done');
    assert.equal(evaluateGateEvidence('orchestrator', 'wait5', emptyCtx()), 'none');
  });

  it('review activity alone does not complete wait5', () => {
    const execution = resolveGateExecution(
      execCtx({
        progressGates: { review: 'active' },
        hasReviewReport: true,
      }),
    );
    assert.notEqual(execution.wait5, 'done');
    assert.equal(evaluateGateEvidence('orchestrator', 'wait5', emptyCtx()), 'none');
  });

  it('review DONE via report check', () => {
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'review',
        emptyCtx({ reportText: reportExit }),
      ),
      'pass',
    );
  });

  it('review DONE via tracker reviewApproval', () => {
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'review',
        emptyCtx({ trackerText: trackerApproved }),
      ),
      'pass',
    );
  });

  it('review unmet without exit evidence', () => {
    assert.equal(evaluateGateEvidence('orchestrator', 'review', emptyCtx()), 'none');
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'review',
        emptyCtx({ trackerText: trackerOpen }),
      ),
      'none',
    );
  });

  it('exit evidence also completes wait5 / devin / url', () => {
    const ctx = emptyCtx({ reportText: reportExit });
    for (const id of ['wait5', 'devin', 'url', 'review']) {
      assert.equal(evaluateGateEvidence('orchestrator', id, ctx), 'pass', id);
    }
  });

  it('in-progress: wait5/devin/url/review evidence is none', () => {
    for (const id of ['wait5', 'devin', 'url', 'review']) {
      assert.equal(evaluateGateEvidence('orchestrator', id, emptyCtx()), 'none', id);
    }
  });

  it('po5 / g6 regression via tracker reviewApproval', () => {
    const ctx = emptyCtx({ trackerText: trackerApproved });
    assert.equal(evaluateGateEvidence('orchestrator', 'po5', ctx), 'pass');
    assert.equal(evaluateGateEvidence('orchestrator', 'g6', ctx), 'pass');
  });

  it('removed ACR / post / g5 / rev-go contracts', () => {
    for (const id of ['acr1', 'acr56', 'acr7', 'post', 'g5', 'rev-go']) {
      assert.equal(evidenceRuleFor('orchestrator', id), undefined, id);
    }
  });

  it('command map: review-start→wait5, step5→g4v, verify/foundation-self→g4v', () => {
    assert.deepEqual(gatesForCommand('workflow-gate.sh step5'), ['g4v']);
    assert.deepEqual(
      gatesForCommand('workflow-gate.sh review-start --report docs/agent-tasks/reports/TICKET-1-a.md --pr https://github.com/o/r/pull/1'),
      ['wait5'],
    );
    assert.deepEqual(gatesForCommand('bin/quality-gate verify'), ['g4v']);
    assert.deepEqual(gatesForCommand('bin/foundation-gate self'), ['g4v']);
  });
});

describe('v0.15.0: step1 digest exit', () => {
  const digest = 'a'.repeat(64);
  const ready = {
    status: 'complete',
    gate_result: 'PASS',
    requirement_gate: 'PASS',
    spec_consistency_gate: 'PASS',
    feasibility_gate: 'PASS',
    acceptance_criteria_status: 'complete',
    blocking_open_issues: '[]',
    requirements_digest: digest,
  };

  it('digest without requirements_ack passes exit1 and s1-env', () => {
    assert.equal(isStep1ExitReady(ready), true);
    const artifacts = [{ basename: 'TICKET-demo--step1.md', fm: ready }];
    assert.equal(evaluateGateEvidence('orchestrator', 'exit1', emptyCtx({ artifacts })), 'pass');
    assert.equal(evaluateGateEvidence('orchestrator', 's1-env', emptyCtx({ artifacts })), 'pass');
  });

  it('legacy ack must match the digest; ack alone does not pass', () => {
    assert.equal(
      isStep1ExitReady({
        ...ready,
        requirements_digest: '',
        'requirements_ack.status': 'acknowledged',
      }),
      false,
    );
    assert.equal(
      isStep1ExitReady({
        ...ready,
        'requirements_ack.status': 'acknowledged',
        'requirements_ack.digest': 'b'.repeat(64),
      }),
      false,
    );
    assert.equal(
      isStep1ExitReady({
        ...ready,
        'requirements_ack.status': 'acknowledged',
        'requirements_ack.digest': digest,
      }),
      true,
    );
  });

  it('drops gates the kit never calls', () => {
    const ids = orch.catalog.flatMap((p) => p.gates.map((g) => g.id));
    for (const id of ['ticket', 'bound', 'mdocs']) {
      assert.equal(ids.includes(id), false, id);
      assert.equal(evidenceRuleFor('orchestrator', id), undefined, id);
    }
    const s1 = orch.catalog.find((p) => p.id === 's1');
    const s3 = orch.catalog.find((p) => p.id === 's3');
    assert.deepEqual(
      s1.gates.filter((g) => !orch.skip.includes(g.id)).map((g) => g.id),
      ['ga', 'gb', 'depth', 'investigate', 'deep', 'gc', 'exit1', 's1-env'],
    );
    assert.deepEqual(
      s3.gates.filter((g) => !orch.skip.includes(g.id)).map((g) => g.id),
      ['impl3', 'rec3'],
    );
  });

  it('a later step supplies the digest when the other exit fields are present', () => {
    const fm = { ...ready, requirements_digest: '' };
    const artifacts = [{ basename: 'TICKET-demo--step1.md', fm }];
    assert.equal(
      evaluateGateEvidence('orchestrator', 'exit1', emptyCtx({ artifacts })),
      'none',
    );
    assert.equal(
      evaluateGateEvidence('orchestrator', 'exit1', emptyCtx({ artifacts, step1Acked: true })),
      'pass',
    );
  });
});

describe('v0.14.7: S6 two-box UI', () => {
  const { promoteEnvelopeMaxStep } = require('../out/catalogs.js');
  const CHK6 = [
    '実装完了',
    'テスト完了',
    'コードゲート通過',
    'PRレビュー検証完了',
    'maintenance-docs/ 起票判定',
    'ADR 起票判定',
  ];

  function chk6Report(omit = []) {
    const skip = new Set(omit);
    return CHK6.filter((c) => !skip.has(c))
      .map((c) => `- [x] ${c}`)
      .join('\n');
  }

  it('S6 visible gates are chk6 + garch; mdoc6/move/gotcha are skip', () => {
    const s6 = orch.catalog.find((p) => p.id === 's6');
    assert.ok(s6);
    assert.deepEqual(
      s6.gates.map((g) => g.id),
      ['mdoc6', 'chk6', 'move', 'garch', 'gotcha'],
    );
    for (const id of ['mdoc6', 'move', 'gotcha']) {
      assert.ok(orch.skip.includes(id), id);
    }
    assert.ok(!orch.skip.includes('chk6'));
    assert.ok(!orch.skip.includes('garch'));
    const execution = resolveGateExecution(execCtx());
    assert.equal(execution.mdoc6, 'skip');
    assert.equal(execution.move, 'skip');
    assert.equal(execution.gotcha, 'skip');
  });

  it('chk6 stays none until all 6 items are checked', () => {
    assert.equal(evaluateGateEvidence('orchestrator', 'chk6', emptyCtx()), 'none');
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'chk6',
        emptyCtx({ reportText: chk6Report(['ADR 起票判定']) }),
      ),
      'none',
    );
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'chk6',
        emptyCtx({ reportText: chk6Report() }),
      ),
      'pass',
    );
  });

  it('garch PASS / FAIL via archive banners', () => {
    const passRuns = [
      {
        command: 'bash .cursor/skills/session-handover/scripts/workflow-gate.sh archive',
        commandKey: 'archive',
        gateIds: ['garch'],
        exitCode: 0,
        outputTail:
          '[PASS] archives 移動確認 (G-ARCHIVE-CHECK-001)\n=== archive gate: PASS ===\n',
        status: 'pass',
      },
    ];
    assert.equal(
      evaluateGateEvidence('orchestrator', 'garch', emptyCtx({ shellRuns: passRuns })),
      'pass',
    );
    assert.equal(resolveGateExecution(execCtx({ shellRuns: passRuns })).garch, 'done');

    const failRuns = [
      {
        command: 'workflow-gate.sh archive',
        commandKey: 'archive',
        gateIds: ['garch'],
        exitCode: 1,
        outputTail:
          '[FAIL] archives (G-ARCHIVE-CHECK-001)\n=== archive gate: FAIL ===\n',
        status: 'fail',
      },
    ];
    assert.equal(
      evaluateGateEvidence('orchestrator', 'garch', emptyCtx({ shellRuns: failRuns })),
      'fail',
    );
  });

  it('stale step5/step6 envelopes do not promote envelope maxStep', () => {
    let maxStep = 0;
    for (const step of [1, 4, 5, 6]) {
      maxStep = promoteEnvelopeMaxStep(maxStep, step);
    }
    assert.equal(maxStep, 4);
    assert.equal(promoteEnvelopeMaxStep(4, 6), 4);
    assert.equal(promoteEnvelopeMaxStep(0, 6), 0);
    assert.equal(promoteEnvelopeMaxStep(2, 3), 3);
  });
});

describe('Step② DONE order (g2 waits for g2r)', () => {
  const TRACKER_SECTIONS = [
    '## 目的と完了条件',
    '## スコープ',
    '## タスク分解',
    '## 検証ゲート',
    '## 完了チェック',
    '## レビュー完了承認',
    '## 例外承認記録',
  ].join('\n');

  const step2PassRun = {
    command: 'workflow-gate.sh step2',
    commandKey: 'step2',
    gateIds: ['g2'],
    exitCode: 0,
    outputTail:
      '[PASS] 計画セクション (G-PLAN-SECTION-001)\n=== plan gate: PASS ===\n',
    status: 'pass',
  };
  const step2ReportPassRun = {
    command: 'workflow-gate.sh step2-report',
    commandKey: 'step2-report',
    gateIds: ['g2r'],
    exitCode: 0,
    outputTail: '=== report gate: PASS ===\n',
    status: 'pass',
  };

  it('tracker sections alone (Step① tracker) do not make g2 DONE', () => {
    const ctx = execCtx({ trackerText: TRACKER_SECTIONS });
    assert.equal(evaluateGateEvidence('orchestrator', 'g2', ctx), 'pass');
    assert.notEqual(resolveGateExecution(ctx).g2, 'done');
  });

  it('plan PASS banner without g2r does not make g2 DONE', () => {
    const ctx = execCtx({ shellRuns: [step2PassRun] });
    assert.notEqual(resolveGateExecution(ctx).g2, 'done');
  });

  it('g2 becomes DONE once g2r is DONE', () => {
    const ctx = execCtx({
      trackerText: TRACKER_SECTIONS,
      shellRuns: [step2ReportPassRun, step2PassRun],
    });
    const execution = resolveGateExecution(ctx);
    assert.equal(execution.g2r, 'done');
    assert.equal(execution.g2, 'done');
  });
});
