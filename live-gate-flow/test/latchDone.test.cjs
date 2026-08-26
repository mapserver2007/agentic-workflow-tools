/**
 * Unit tests for DONE latch (node:test, vscode-free).
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  latchDoneExecution,
  refreshCurrentGateExecution,
} = require('../out/latchDone.js');

describe('latchDoneExecution', () => {
  it('keeps done when history has done and next is infer', () => {
    const history = [
      { campaignSlug: 'BACKLOG-1046', gateExecution: { ga: 'done', gb: 'done' } },
    ];
    const next = { ga: 'infer', gb: 'active', gc: 'pending' };
    const out = latchDoneExecution(history, next, 'BACKLOG-1046');
    assert.equal(out.ga, 'done');
    assert.equal(out.gb, 'done');
    assert.equal(out.gc, 'pending');
  });

  it('allows fail to override sticky done', () => {
    const history = [
      { campaignSlug: 'c1', gateExecution: { ga: 'done' } },
    ];
    const next = { ga: 'fail' };
    const out = latchDoneExecution(history, next, 'c1');
    assert.equal(out.ga, 'fail');
  });

  it('does not latch across different campaigns', () => {
    const history = [
      { campaignSlug: 'old-camp', gateExecution: { ga: 'done' } },
    ];
    const next = { ga: 'infer' };
    const out = latchDoneExecution(history, next, 'new-camp');
    assert.equal(out.ga, 'infer');
  });

  it('does not latch when campaign is empty or em-dash', () => {
    const history = [
      { campaignSlug: 'c1', gateExecution: { ga: 'done' } },
    ];
    assert.equal(latchDoneExecution(history, { ga: 'infer' }, '').ga, 'infer');
    assert.equal(latchDoneExecution(history, { ga: 'infer' }, '—').ga, 'infer');
  });

  it('prefers mid-history done over latest infer', () => {
    const history = [
      { campaignSlug: 'c1', gateExecution: { ga: 'pending' } },
      { campaignSlug: 'c1', gateExecution: { ga: 'done' } },
      { campaignSlug: 'c1', gateExecution: { ga: 'infer' } },
    ];
    const out = latchDoneExecution(history, { ga: 'skip' }, 'c1');
    assert.equal(out.ga, 'done');
  });

  it('latches pending/skip/active/wait back to done', () => {
    const history = [{ campaignSlug: 'c1', gateExecution: { ga: 'done' } }];
    for (const status of ['pending', 'skip', 'active', 'wait', 'infer']) {
      assert.equal(
        latchDoneExecution(history, { ga: status }, 'c1').ga,
        'done',
        status,
      );
    }
  });

  it('falls back to meta.campaign when campaignSlug missing', () => {
    const history = [
      { meta: { campaign: 'c1' }, gateExecution: { ga: 'done' } },
    ];
    assert.equal(latchDoneExecution(history, { ga: 'infer' }, 'c1').ga, 'done');
  });

  it('returns a shallow copy when nothing sticky', () => {
    const next = { ga: 'active' };
    const out = latchDoneExecution([], next, 'c1');
    assert.deepEqual(out, { ga: 'active' });
    assert.notEqual(out, next);
  });

  it('refreshes saved wait5 from current evidence before latching', () => {
    assert.equal(
      refreshCurrentGateExecution(
        { wait5: 'skip', ga: 'done' },
        { wait5: 'done', ga: 'pending' },
        'wait5',
      ).wait5,
      'done',
    );
    assert.equal(
      latchDoneExecution(
        [{ campaignSlug: 'c1', gateExecution: { ga: 'done' } }],
        refreshCurrentGateExecution(
          { wait5: 'skip' },
          { wait5: 'done' },
          'wait5',
        ),
        'c1',
      ).wait5,
      'done',
    );
  });

  it('does not refresh wait5 from foreign or absent current evidence', () => {
    assert.equal(
      refreshCurrentGateExecution({ wait5: 'skip' }, {}, 'wait5').wait5,
      'skip',
    );
    assert.equal(
      latchDoneExecution(
        [{ campaignSlug: 'c1', gateExecution: { wait5: 'done' } }],
        refreshCurrentGateExecution({ wait5: 'skip' }, { wait5: 'pending' }, 'wait5'),
        'c1',
      ).wait5,
      'done',
    );
  });
});
