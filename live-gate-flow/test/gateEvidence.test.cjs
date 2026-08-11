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
    assert.equal(execution['pre-arch'], 'done');
    assert.equal(execution['pre-warn'], 'done');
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
        gateIds: ['g4v', 'post'],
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
        gateIds: ['g4v', 'post'],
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

  it('ticket never auto-DONE', () => {
    assert.equal(evaluateGateEvidence('orchestrator', 'ticket', emptyCtx()), 'none');
    const states = baseStates();
    states.ticket = 'done';
    const execution = resolveGateExecution(
      execCtx({
        gateStates: states,
        stream: [
          {
            ts: '00:00:00',
            step: '',
            gate: 'ticket',
            skill: '',
            prompt: 'x',
            status: 'pass',
            gateId: 'ticket',
          },
        ],
      }),
    );
    assert.notEqual(execution.ticket, 'done');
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

  it('ticket neverAuto → source manual, none', () => {
    const explained = explainGateEvidence('orchestrator', 'ticket', emptyCtx());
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
