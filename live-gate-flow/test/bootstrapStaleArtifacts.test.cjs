/**
 * Regression tests for bootstrap evidence isolation (node:test).
 * Run: npm test
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  evaluateGateEvidence,
  explainGateEvidence,
} = require('../out/gateEvidence.js');

function ctx(over = {}) {
  return {
    workflowId: 'orchestrator',
    campaignSlug: '',
    artifacts: [],
    shellRuns: [],
    hasArchivedReport: false,
    po2Approved: false,
    step1Acked: false,
    ...over,
  };
}

const orphanStep2 = {
  basename: 'OTHER--step2.md',
  fm: {
    status: 'complete',
    report_path: 'docs/agent-tasks/reports/OTHER.md',
    'implementation_approval.status': 'approved',
  },
};

const orphanStep3 = {
  basename: 'OTHER--step3.md',
  fm: {
    status: 'complete',
    changed_files: 'src/example.ts',
    untracked_files: '[]',
    base_commit_sha: 'abc123',
    impl_summary: 'implemented',
    adr_needed: 'no',
  },
};

const orphanStep4 = {
  basename: 'OTHER--step4.md',
  fm: {
    status: 'complete',
    gate_results: 'ok',
    test_summary: 'ok',
    advisory_loop_count: '0',
  },
};

describe('v0.14.4: bootstrap stale artifact isolation', () => {
  it('does not pass artifact gates from an unrelated campaign', () => {
    const bootstrap = ctx({
      artifacts: [orphanStep2, orphanStep3, orphanStep4],
    });

    for (const id of ['g2r', 'rec3', 'g4e', 'rec4']) {
      assert.equal(evaluateGateEvidence('orchestrator', id, bootstrap), 'none', id);
    }
    assert.equal(evaluateGateEvidence('orchestrator', 'po2', bootstrap), 'none');
    assert.equal(evaluateGateEvidence('orchestrator', 'move', bootstrap), 'none');

    const explained = explainGateEvidence('orchestrator', 'rec3', bootstrap);
    assert.equal(explained.verdict, 'none');
    assert.match(explained.traces[0].reason, /未達|未検出/);
  });

  it('keeps named campaign artifact evidence working', () => {
    const named = ctx({
      campaignSlug: 'OTHER',
      artifacts: [orphanStep2, orphanStep3, orphanStep4],
      po2Approved: true,
    });

    assert.equal(evaluateGateEvidence('orchestrator', 'g2r', named), 'pass');
    assert.equal(evaluateGateEvidence('orchestrator', 'rec3', named), 'pass');
    assert.equal(evaluateGateEvidence('orchestrator', 'rec4', named), 'pass');
    assert.equal(evaluateGateEvidence('orchestrator', 'po2', named), 'pass');
  });
});
