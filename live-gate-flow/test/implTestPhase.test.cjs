/**
 * Step ③/④ tip follows test4 / g4v evidence, not envelope maxStep alone.
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  hasG4eShellProgress,
  hasQualityGateProgress,
  resolveImplTestPhase,
} = require('../out/implTestPhase.js');
const { parseProgressEvidence } = require('../out/progressParse.js');

describe('subagent_stop without model closes the run', () => {
  const start = JSON.stringify({
    kind: 'subagent_start',
    at: '2026-08-26T01:00:00.000Z',
    extra: {
      subagent_id: 'sub-1',
      subagent_model: 'cursor-grok-4.6-medium',
      task: 'あなたは workflow-orchestrator Step④ テスト Subagent です。',
    },
  });

  it('marks stopped when the stop event omits model fields', () => {
    const stop = JSON.stringify({
      kind: 'subagent_stop',
      at: '2026-08-26T01:05:00.000Z',
      extra: { subagent_id: 'sub-1', status: 'completed' },
    });
    const ev = parseProgressEvidence(`${start}\n${stop}`);
    assert.equal(ev.subagents.length, 1);
    assert.deepEqual(ev.subagents[0].gateIds, ['test4']);
    assert.equal(ev.subagents[0].stopped, true);
    assert.equal(ev.subagents[0].status, 'completed');
  });

  it('ignores a lone stop with neither model nor a known run', () => {
    const stop = JSON.stringify({
      kind: 'subagent_stop',
      extra: { subagent_id: 'unknown', status: 'completed' },
    });
    const ev = parseProgressEvidence(stop);
    assert.equal(ev.subagents.length, 0);
  });
});

describe('resolveImplTestPhase: ③ stays on envelope until Step ④ work', () => {
  it('maxStep 3 + rec3 complete, no test4/g4v → tip rec3', () => {
    const r = resolveImplTestPhase({
      maxStep: 3,
      rec3Complete: true,
      impl3Complete: true,
    });
    assert.equal(r.maxStep, 3);
    assert.equal(r.tipGate, 'rec3');
    assert.equal(r.tipWait, false);
    assert.equal(r.phase, '③ 実装');
  });

  it('test4 start-only does not promote off rec3', () => {
    const r = resolveImplTestPhase({
      maxStep: 3,
      rec3Complete: true,
      impl3Complete: true,
      test4Started: true,
    });
    assert.equal(r.maxStep, 3);
    assert.equal(r.tipGate, 'rec3');
  });

  it('impl3 in progress → tip impl3', () => {
    const r = resolveImplTestPhase({
      maxStep: 3,
      impl3Started: true,
      impl3Complete: false,
      rec3Complete: false,
    });
    assert.equal(r.maxStep, 3);
    assert.equal(r.tipGate, 'impl3');
    assert.equal(r.phaseSub, '実行中');
  });
});

describe('resolveImplTestPhase: promote like review_start', () => {
  it('test4 success stop → maxStep 4, tip g4v (next)', () => {
    const r = resolveImplTestPhase({
      maxStep: 3,
      rec3Complete: true,
      test4Complete: true,
    });
    assert.equal(r.maxStep, 4);
    assert.equal(r.tipGate, 'g4v');
    assert.equal(r.tipWait, false);
    assert.equal(r.phase, '④ テスト');
    assert.equal(r.phaseSub, '実行中');
  });

  it('g4v / quality-gate PROGRESS → maxStep 4, tip g4v', () => {
    const r = resolveImplTestPhase({
      maxStep: 3,
      rec3Complete: true,
      test4Started: true,
      g4eProgress: true,
      g4vProgress: true,
    });
    assert.equal(r.maxStep, 4);
    assert.equal(r.tipGate, 'g4v');
    assert.equal(r.phase, '④ テスト');
    assert.equal(r.tipWait, false);
  });

  it('does not promote from maxStep 2', () => {
    const r = resolveImplTestPhase({
      maxStep: 2,
      g4vProgress: true,
      test4Complete: true,
    });
    assert.equal(r.maxStep, 2);
    assert.equal(r.tipGate, undefined);
  });
});

describe('resolveImplTestPhase: intra-phase Step ④ (not wait5 by default)', () => {
  it('envelope maxStep 4 + g4v progress → tip g4v not wait5', () => {
    const r = resolveImplTestPhase({
      maxStep: 4,
      test4Started: true,
      g4vProgress: true,
    });
    assert.equal(r.maxStep, 4);
    assert.equal(r.tipGate, 'g4v');
    assert.equal(r.tipWait, false);
  });

  it('g4v complete, rec4 not saved → tip rec4', () => {
    const r = resolveImplTestPhase({
      maxStep: 4,
      test4Complete: true,
      g4vComplete: true,
    });
    assert.equal(r.tipGate, 'rec4');
    assert.equal(r.tipWait, false);
  });

  it('rec4 complete → tip wait5 ユーザー待ち', () => {
    const r = resolveImplTestPhase({
      maxStep: 4,
      rec4Complete: true,
      test4Complete: true,
      g4vComplete: true,
    });
    assert.equal(r.tipGate, 'wait5');
    assert.equal(r.tipWait, true);
    assert.equal(r.phaseSub, 'ユーザー待ち');
  });

  it('maxStep 5 is left to reviewPhase', () => {
    const r = resolveImplTestPhase({
      maxStep: 5,
      g4vProgress: true,
      test4Complete: true,
    });
    assert.equal(r.maxStep, 5);
    assert.equal(r.tipGate, undefined);
  });
});

describe('hasQualityGateProgress / hasG4eShellProgress', () => {
  it('matches quality-gate verify and g4v gateIds', () => {
    assert.equal(
      hasQualityGateProgress([
        { command: 'bin/quality-gate verify', commandKey: 'verify', gateIds: ['g4v'] },
      ]),
      true,
    );
    assert.equal(
      hasQualityGateProgress([
        { command: 'bin/foundation-gate self', commandKey: 'foundation-self', gateIds: ['g4v'] },
      ]),
      true,
    );
    assert.equal(
      hasQualityGateProgress([
        { command: 'echo hi', commandKey: null, gateIds: [] },
      ]),
      false,
    );
  });

  it('matches workflow-gate step4 as g4e', () => {
    assert.equal(
      hasG4eShellProgress([
        { command: 'bin/workflow-gate.sh step4', commandKey: 'step4', gateIds: ['g4e'] },
      ]),
      true,
    );
  });
});
