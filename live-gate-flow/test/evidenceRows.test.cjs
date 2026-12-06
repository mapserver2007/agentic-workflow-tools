/**
 * Unit tests for evidenceRows (node:test, vscode-free).
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { buildCatalogs } = require('../out/catalogs.js');
const {
  buildEvidenceEvents,
  mergeDetailEvents,
  MAX_DETAIL_EVENTS,
} = require('../out/evidenceRows.js');

const orch = buildCatalogs().orchestrator;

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

describe('buildEvidenceEvents', () => {
  it('emits ≥1 row for every non-skip ORCH gate; skip gates emit 0', () => {
    const events = buildEvidenceEvents('orchestrator', orch, emptyCtx());
    const skip = new Set(orch.skip);
    const byGate = new Map();
    for (const ev of events) {
      assert.equal(ev.kind, 'evidence');
      const id = ev.gateId;
      byGate.set(id, (byGate.get(id) || 0) + 1);
    }
    for (const phase of orch.catalog) {
      for (const g of phase.gates) {
        if (skip.has(g.id)) {
          assert.equal(byGate.get(g.id) || 0, 0, `skip ${g.id} should have 0 rows`);
        } else {
          assert.ok((byGate.get(g.id) || 0) >= 1, `gate ${g.id} needs ≥1 row`);
        }
      }
    }
  });

  it('ga pass → pass status; missing artifact → info', () => {
    const none = buildEvidenceEvents('orchestrator', orch, emptyCtx());
    const gaNone = none.filter((e) => e.gateId === 'ga');
    assert.ok(gaNone.length >= 1);
    assert.equal(gaNone[0].status, 'info');

    const pass = buildEvidenceEvents(
      'orchestrator',
      orch,
      emptyCtx({
        artifacts: [
          {
            basename: 'TICKET-demo--step1-normalize.md',
            fm: { status: 'complete', gate_a: 'PASS' },
          },
        ],
      }),
    );
    const gaPass = pass.filter((e) => e.gateId === 'ga');
    assert.ok(gaPass.length >= 1);
    assert.equal(gaPass[0].status, 'pass');
  });

  it('caps at 2 evidence rows per gate', () => {
    const events = buildEvidenceEvents('orchestrator', orch, emptyCtx());
    const counts = new Map();
    for (const ev of events) {
      counts.set(ev.gateId, (counts.get(ev.gateId) || 0) + 1);
    }
    for (const [id, n] of counts) {
      assert.ok(n <= 2, `${id} has ${n} rows`);
    }
  });

  it('emits work-gate rows with pass/fail/info and keeps rec3/rec4 separate', () => {
    const events = buildEvidenceEvents(
      'orchestrator',
      orch,
      emptyCtx({
        analysisDepth: 'deep',
        subagentRuns: [
          { gateIds: ['investigate'], stopped: true, status: 'completed' },
          { id: 'a', gateIds: ['deep'], stopped: true, status: 'completed' },
          { id: 'b', gateIds: ['deep'], stopped: true, status: 'completed' },
          { gateIds: ['impl3'], stopped: true, status: 'failed' },
          { gateIds: ['test4'], stopped: false },
        ],
        artifacts: [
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
        ],
      }),
    );
    const byId = (id) => events.filter((e) => e.gateId === id);
    assert.equal(byId('investigate')[0].status, 'pass');
    assert.equal(byId('deep')[0].status, 'pass');
    assert.equal(byId('impl3')[0].status, 'fail');
    assert.equal(byId('test4')[0].status, 'info');
    assert.equal(byId('rec3')[0].status, 'pass');
    assert.notEqual(byId('rec3')[0].prompt, byId('impl3')[0].prompt);
  });
});

describe('mergeDetailEvents', () => {
  it('sorts by at ascending and does not drop progress under the evidence merge', () => {
    const progress = [];
    for (let i = 0; i < 5; i++) {
      progress.push({
        ts: `00:00:0${i}`,
        at: `2026-01-01T00:00:0${i}.000Z`,
        step: '',
        gate: 'shell',
        skill: '',
        prompt: `p${i}`,
        kind: 'shell',
        gateId: 'pre-arch',
        status: 'pass',
      });
    }
    const evidence = [
      {
        ts: '00:00:02',
        at: '2026-01-01T00:00:02.500Z',
        step: '',
        gate: 'pre-arch',
        skill: '',
        prompt: 'EVIDENCE mid',
        kind: 'evidence',
        gateId: 'pre-arch',
        status: 'info',
      },
    ];
    const merged = mergeDetailEvents(progress, evidence);
    assert.equal(merged.length, 6);
    const prompts = merged.map((e) => e.prompt);
    assert.deepEqual(prompts, ['p0', 'p1', 'p2', 'EVIDENCE mid', 'p3', 'p4']);
  });

  it('trims progress to MAX_DETAIL_EVENTS before merge; evidence survives', () => {
    const progress = [];
    for (let i = 0; i < MAX_DETAIL_EVENTS + 50; i++) {
      progress.push({
        ts: '00:00:00',
        at: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z`,
        step: '',
        gate: 'x',
        skill: '',
        prompt: `p${i}`,
        kind: 'shell',
        gateId: 'g4v',
        status: 'pass',
      });
    }
    const evidence = [
      {
        ts: '23:59:59',
        at: '2026-12-31T23:59:59.000Z',
        step: '',
        gate: 'g4v',
        skill: '',
        prompt: 'keep-me',
        kind: 'evidence',
        gateId: 'g4v',
        status: 'info',
      },
    ];
    const merged = mergeDetailEvents(progress, evidence);
    assert.equal(merged.length, MAX_DETAIL_EVENTS + 1);
    assert.ok(merged.some((e) => e.prompt === 'keep-me'));
  });
});
