/**
 * BACKLOG-1502 reproduction: parent has impl3 stop, child has shell only.
 * Merge must make impl3 PASS; child-alone stays none/fail-ish for work gate.
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  mergeSubagentRuns,
  mergeShellRuns,
  mergeProgressBits,
  progressGatesFromSubagents,
} = require('../out/campaignMerge.js');
const { evaluateGateEvidence, explainGateEvidence } = require('../out/gateEvidence.js');

function emptyCtx(over = {}) {
  return {
    workflowId: 'orchestrator',
    campaignSlug: 'BACKLOG-1502-keepfields-quantity-master-sync',
    artifacts: [],
    shellRuns: [],
    hasArchivedReport: false,
    po2Approved: true,
    step1Acked: true,
    ...over,
  };
}

describe('campaignEvidenceMerge BACKLOG-1502', () => {
  const parentSubs = [
    {
      id: 'sub-impl',
      gateIds: ['impl3'],
      step: 3,
      model: 'gpt-5',
      description: 'Step③ 実装',
      at: '2026-08-01T10:00:00.000Z',
      stopped: true,
      status: 'completed',
    },
  ];
  const childShells = [
    {
      command: 'go test ./...',
      commandKey: null,
      gateIds: [],
      at: '2026-08-01T10:01:00.000Z',
      exitCode: 0,
      outputTail: 'PASS',
      status: 'pass',
    },
  ];

  it('child alone: impl3 is none (no subagent)', () => {
    const bits = mergeProgressBits({ shells: [childShells], subagents: [[]] });
    assert.equal(bits.subagentRuns.length, 0);
    assert.ok(bits.shellRuns.length >= 1);
    const v = evaluateGateEvidence(
      'orchestrator',
      'impl3',
      emptyCtx({ shellRuns: bits.shellRuns, subagentRuns: bits.subagentRuns }),
    );
    assert.equal(v, 'none');
  });

  it('parent+child merge: impl3 PASS and shellRuns non-empty', () => {
    const bits = mergeProgressBits({
      shells: [[], childShells],
      subagents: [parentSubs, []],
    });
    assert.ok(bits.shellRuns.length >= 1);
    assert.equal(bits.progressGates.impl3, 'done');
    const explained = explainGateEvidence(
      'orchestrator',
      'impl3',
      emptyCtx({ shellRuns: bits.shellRuns, subagentRuns: bits.subagentRuns }),
    );
    assert.equal(explained.verdict, 'pass');
  });

  it('merges same subagent id preferring success stop', () => {
    const merged = mergeSubagentRuns([
      [
        {
          id: 'x',
          gateIds: ['impl3'],
          step: 3,
          model: 'auto-smart',
          stopped: false,
        },
      ],
      [
        {
          id: 'x',
          gateIds: ['impl3', 'rec3'],
          step: 3,
          model: 'gpt-5',
          stopped: true,
          status: 'completed',
        },
      ],
    ]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].stopped, true);
    assert.equal(merged[0].model, 'gpt-5');
    assert.deepEqual(merged[0].gateIds.sort(), ['impl3', 'rec3']);
    assert.equal(progressGatesFromSubagents(merged).impl3, 'done');
  });

  it('dedupes shell runs by commandKey+at+exitCode', () => {
    const run = {
      command: 'bin/quality-gate verify',
      commandKey: 'verify',
      gateIds: ['g4v'],
      at: '2026-08-01T12:00:00.123Z',
      exitCode: 0,
      outputTail: 'short',
      status: 'pass',
    };
    const richer = { ...run, outputTail: '=== quality-gate verify ===\nlong' };
    const merged = mergeShellRuns([[run], [richer]]);
    assert.equal(merged.length, 1);
    assert.match(merged[0].outputTail, /long/);
  });
});
