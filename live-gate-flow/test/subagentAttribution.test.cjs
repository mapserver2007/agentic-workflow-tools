/**
 * Unit tests for subagent attribution (vscode-free).
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  gatesForSubagentText,
  isSubagentFailStatus,
  isSubagentSuccessStop,
} = require('../out/subagentAttribution.js');

describe('gatesForSubagentText', () => {
  it('maps step envelopes to work gates', () => {
    assert.deepEqual(gatesForSubagentText('write --step1.md').gates, ['investigate']);
    assert.deepEqual(gatesForSubagentText('implement --step3.md').gates, ['impl3']);
    assert.deepEqual(gatesForSubagentText('tests --step4.md').gates, ['test4']);
  });

  it('maps deep-thinking A/B descriptions to deep', () => {
    assert.deepEqual(gatesForSubagentText('deep-thinking analysis A').gates, ['deep']);
    assert.deepEqual(gatesForSubagentText('多角分析 視点B').gates, ['deep']);
  });

  it('keeps normalize / depth on ga/gb', () => {
    assert.deepEqual(gatesForSubagentText('--step1-normalize.md').gates, ['ga']);
    assert.ok(gatesForSubagentText('--step1-depth-triage.md').gates.includes('depth'));
  });

  it('role declaration wins over upstream --step1.md mentions', () => {
    const text =
      'あなたは workflow-orchestrator Step③ 実装 Subagent です。参照: --step1.md --step2.md';
    assert.deepEqual(gatesForSubagentText(text).gates, ['impl3']);
  });
});

describe('subagent stop status', () => {
  it('detects fail statuses', () => {
    assert.equal(isSubagentFailStatus('failed'), true);
    assert.equal(isSubagentFailStatus('cancelled'), true);
    assert.equal(isSubagentFailStatus('completed'), false);
    assert.equal(isSubagentFailStatus(undefined), false);
  });

  it('success requires stopped without fail', () => {
    assert.equal(isSubagentSuccessStop({ stopped: true, status: 'completed' }), true);
    assert.equal(isSubagentSuccessStop({ stopped: true }), true);
    assert.equal(isSubagentSuccessStop({ stopped: false, status: 'completed' }), false);
    assert.equal(isSubagentSuccessStop({ stopped: true, status: 'failed' }), false);
  });
});
