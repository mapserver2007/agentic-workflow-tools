/**
 * Regression tests for v0.12.0 / v0.12.1 gate-evidence defects (vscode-free).
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  explainGateEvidence,
  evaluateGateEvidence,
  shellCommandKey,
} = require('../out/gateEvidence.js');
const { gatesForCommand } = require('../out/gateCommandMap.js');
const { parseFrontMatter } = require('../out/frontMatter.js');
const { gatesForSubagentText } = require('../out/subagentAttribution.js');

function emptyCtx(over = {}) {
  return {
    workflowId: 'orchestrator',
    campaignSlug: 'BACKLOG-1046-subtitle-print-order',
    artifacts: [],
    shellRuns: [],
    hasArchivedReport: false,
    po2Approved: false,
    step1Acked: false,
    ...over,
  };
}

describe('defect1: anyOf must not pass via allOf descendant leaves', () => {
  it('g4e stays none when only step3 is complete (no step4 / no shell)', () => {
    const explained = explainGateEvidence(
      'orchestrator',
      'g4e',
      emptyCtx({
        artifacts: [
          {
            basename: 'BACKLOG-1046-subtitle-print-order--step3.md',
            fm: { status: 'complete' },
          },
        ],
      }),
    );
    assert.equal(explained.verdict, 'none');
    assert.equal(evaluateGateEvidence('orchestrator', 'g4e', emptyCtx({
      artifacts: [
        {
          basename: 'BACKLOG-1046-subtitle-print-order--step3.md',
          fm: { status: 'complete' },
        },
      ],
    })), 'none');
    // Flattened traces still expose the inner step3 pass for the drawer.
    assert.ok(explained.traces.some((t) => t.verdict === 'pass' && /step3/.test(t.reason || t.requirement || '')));
  });

  it('g4e passes when both step3 and step4 envelopes are complete', () => {
    const explained = explainGateEvidence(
      'orchestrator',
      'g4e',
      emptyCtx({
        artifacts: [
          {
            basename: 'BACKLOG-1046-subtitle-print-order--step3.md',
            fm: { status: 'complete' },
          },
          {
            basename: 'BACKLOG-1046-subtitle-print-order--step4.md',
            fm: { status: 'complete' },
          },
        ],
      }),
    );
    assert.equal(explained.verdict, 'pass');
  });
});

describe('defect2: subagent role declaration beats upstream artifact paths', () => {
  const upstreamRefs = [
    'docs/artifacts/BACKLOG-1046--step1-normalize.md',
    'docs/artifacts/BACKLOG-1046--step1-depth-triage.md',
    'docs/artifacts/BACKLOG-1046--step1.md',
    'docs/artifacts/BACKLOG-1046--step2.md',
  ].join('\n');

  it('classifies the five BACKLOG-1046 dispatch shapes', () => {
    assert.deepEqual(
      gatesForSubagentText(
        `あなたは workflow-orchestrator Step① の要求正規化 Subagent です。\n${upstreamRefs}`,
      ).gates,
      ['ga'],
    );
    assert.deepEqual(
      gatesForSubagentText(
        `あなたは workflow-orchestrator Step① の分析深度判定 Subagent です。\n${upstreamRefs}`,
      ).gates,
      ['gb', 'depth'],
    );
    assert.deepEqual(
      gatesForSubagentText(
        `あなたは workflow-orchestrator Step① の standard 調査 Subagent です。\n${upstreamRefs}`,
      ).gates,
      ['investigate'],
    );
    assert.deepEqual(
      gatesForSubagentText(
        `あなたは workflow-orchestrator Step② レポート作成 Subagent です。\n${upstreamRefs}`,
      ).gates,
      ['report'],
    );
    assert.deepEqual(
      gatesForSubagentText(
        `あなたは workflow-orchestrator Step③ 実装 Subagent です。\n必須参照:\n${upstreamRefs}\n--step3.md`,
      ).gates,
      ['impl3'],
    );
  });

  it('when only artifact paths match, picks the highest step', () => {
    assert.deepEqual(
      gatesForSubagentText(
        '必須参照: --step1.md --step2.md write --step3.md',
      ).gates,
      ['impl3'],
    );
  });
});

describe('defect3: parseFrontMatter keeps YAML block lists', () => {
  it('joins changed_files block list into a non-empty string', () => {
    const fm = parseFrontMatter(`---
status: complete
base_commit_sha: abc123
impl_summary: "done"
adr_needed: false
changed_files:
  - internal/app/foo.go
  - internal/app/bar.go
untracked_files:
  - tmp/x.txt
---
# body
`);
    assert.equal(fm.status, 'complete');
    assert.equal(fm.changed_files, 'internal/app/foo.go, internal/app/bar.go');
    assert.equal(fm.untracked_files, 'tmp/x.txt');
    assert.equal(fm.base_commit_sha, 'abc123');
  });

  it('keeps inline arrays and nested mappings', () => {
    const fm = parseFrontMatter(`---
status: complete
changed_files: [a.go, b.go]
implementation_approval:
  status: approved
---
`);
    assert.equal(fm.changed_files, '[a.go, b.go]');
    assert.equal(fm['implementation_approval.status'], 'approved');
    assert.equal(fm.implementation_approval, 'status=approved');
  });

  it('fills nested mapping parent keys (gate_results) while keeping dotted keys', () => {
    const fm = parseFrontMatter(`---
status: complete
gate_results:
  gen: 0
  build: 0
  lint: 0
  test: 0
test_summary: "ok"
advisory_loop_count: 0
---
`);
    assert.equal(fm.gate_results, 'gen=0, build=0, lint=0, test=0');
    assert.equal(fm['gate_results.gen'], '0');
    assert.equal(fm['gate_results.test'], '0');
    assert.equal(fm.test_summary, 'ok');
  });

  it('parses hyphenated nested keys (G-BUILD)', () => {
    const fm = parseFrontMatter(`---
status: complete
gate_results:
  G-BUILD: PASS
  G-LINT: PASS
  G-TEST: PASS
  G-GEN: SKIP
---
`);
    assert.equal(fm['gate_results.G-BUILD'], 'PASS');
    assert.equal(fm['gate_results.G-GEN'], 'SKIP');
    assert.match(fm.gate_results, /G-BUILD=PASS/);
  });

  it('rec3 passes with block-list changed_files', () => {
    const explained = explainGateEvidence(
      'orchestrator',
      'rec3',
      emptyCtx({
        artifacts: [
          {
            basename: 'BACKLOG-1046-subtitle-print-order--step3.md',
            fm: {
              status: 'complete',
              changed_files: 'internal/app/foo.go, internal/app/bar.go',
              untracked_files: '[]',
              base_commit_sha: 'abc',
              impl_summary: 'subtitle order',
              adr_needed: 'false',
            },
          },
        ],
      }),
    );
    assert.equal(explained.verdict, 'pass');
    assert.match(explained.traces[0].reason, /changed_files=/);
  });

  it('rec4 passes when gate_results parent is filled from nested mapping', () => {
    const text = `---
status: complete
gate_results:
  gen: 0
  build: 0
  lint: 0
  test: 0
test_summary: "all green"
advisory_loop_count: 1
---
# body
`;
    const fm = parseFrontMatter(text);
    const explained = explainGateEvidence(
      'orchestrator',
      'rec4',
      emptyCtx({
        artifacts: [
          {
            basename: 'BACKLOG-1046-subtitle-print-order--step4.md',
            fm,
          },
        ],
      }),
    );
    assert.equal(explained.verdict, 'pass');
    assert.match(explained.traces[0].reason, /gate_results=/);
  });
});

describe('defect4: shellCommandKey / gatesForCommand require leading script token', () => {
  it('ignores mentions inside quotes / grep diagnostics', () => {
    const mention =
      "for f in *.jsonl; do grep -c 'workflow-gate.sh step4' \"$f\"; done";
    assert.equal(shellCommandKey(mention), null);
    assert.deepEqual(gatesForCommand(mention), []);
  });

  it('ignores python heredoc that only references step1', () => {
    const heredoc =
      'python3 - <<\'PY\'\nprint("see workflow-gate.sh step1")\nPY';
    assert.equal(shellCommandKey(heredoc), null);
  });

  it('still matches real leading-token invocations', () => {
    assert.equal(
      shellCommandKey('./scripts/workflow-gate.sh step4 --campaign X'),
      'step4',
    );
    assert.deepEqual(
      gatesForCommand('cd /tmp && ./bin/workflow-gate.sh step3'),
      ['rec3'],
    );
    assert.equal(shellCommandKey('bin/quality-gate verify'), 'verify');
    assert.deepEqual(gatesForCommand('quality-gate.sh gen'), ['ggen']);
    assert.equal(
      shellCommandKey('bin/foundation-gate self'),
      'foundation-self',
    );
    assert.equal(
      shellCommandKey('.cursor/skills/session-handover/scripts/workflow-gate.sh review-start --report r --pr p'),
      'review-start',
    );
  });
});

describe('v0.12.1: g4v step4 wrapper + banner over exit', () => {
  it('g4v passes via verify direct (exit 0)', () => {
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
  });

  it('g4v passes via step4 wrapper when verify banner present', () => {
    const shellRuns = [
      {
        command: './scripts/workflow-gate.sh step4',
        commandKey: 'step4',
        gateIds: ['g4e', 'rec4'],
        exitCode: 0,
        outputTail:
          'PASS: step3/step4 envelope 検査通過\n=== quality-gate verify ===\nok\n',
        status: 'pass',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'g4v', emptyCtx({ shellRuns })), 'pass');
  });

  it('g4v fails when step4 output has verify FAIL banner', () => {
    const shellRuns = [
      {
        command: './scripts/workflow-gate.sh step4',
        commandKey: 'step4',
        gateIds: ['g4e', 'rec4'],
        exitCode: 1,
        outputTail:
          '=== quality-gate verify ===\nFAIL: bin/quality-gate verify\n',
        status: 'fail',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'g4v', emptyCtx({ shellRuns })), 'fail');
  });

  it('g4v passes when step4 exit≠0 but verify passBanner present (no FAIL)', () => {
    const shellRuns = [
      {
        command: './scripts/workflow-gate.sh step4',
        commandKey: 'step4',
        gateIds: ['g4e', 'rec4'],
        exitCode: 1,
        outputTail:
          '=== quality-gate verify ===\nok\nFATAL: gate-test.py heading mismatch\n',
        status: 'fail',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'g4v', emptyCtx({ shellRuns })), 'pass');
  });

  it('g4v stays none when only step4 ran without verify banner', () => {
    const shellRuns = [
      {
        command: './scripts/workflow-gate.sh step4',
        commandKey: 'step4',
        gateIds: ['g4e', 'rec4'],
        exitCode: 0,
        outputTail: 'PASS: step3/step4 envelope 検査通過\n',
        status: 'pass',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'g4v', emptyCtx({ shellRuns })), 'none');
  });
});

describe('v0.13.1: g4v artifact gate_results fallback', () => {
  const slug1502 = 'BACKLOG-1502-keepfields-quantity-master-sync';

  function formAFm() {
    return parseFrontMatter(`---
status: complete
gate_results:
  G-BUILD: PASS
  G-LINT: PASS
  G-TEST: PASS
  G-GEN: SKIP
test_summary: "ok"
advisory_loop_count: 0
---
`);
  }

  function formBFm() {
    return parseFrontMatter(`---
status: complete
gate_results:
  gen: 0
  build: 0
  lint: 0
  test: 0
test_summary: "ok"
advisory_loop_count: 0
---
`);
  }

  it('BACKLOG-1502: inconclusive shell + form A gate_results → none', () => {
    const shellRuns = [
      {
        command: './scripts/workflow-gate.sh step4',
        commandKey: 'step4',
        gateIds: ['g4e', 'rec4'],
        // exit_code missing; output_tail truncated (no start banner)
        outputTail: 'ok\n?   \tinternal/pkg\t[no test files]\n',
        status: 'unknown',
      },
    ];
    const artifacts = [
      {
        basename: `${slug1502}--step4.md`,
        fm: formAFm(),
      },
    ];
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'g4v',
        emptyCtx({ campaignSlug: slug1502, shellRuns, artifacts }),
      ),
      'none',
    );
  });

  it('form B exit-code gate_results alone → pass', () => {
    const fm = formBFm();
    assert.equal(fm['gate_results.gen.__yaml'], 'int');
    const artifacts = [
      {
        basename: 'BACKLOG-1046-subtitle-print-order--step4.md',
        fm,
      },
    ];
    assert.equal(
      evaluateGateEvidence('orchestrator', 'g4v', emptyCtx({ artifacts })),
      'pass',
    );
  });

  it('quoted gate_results "0" is not an integer and stays none', () => {
    const fm = parseFrontMatter(`---
status: complete
gate_results:
  gen: "0"
  build: "0"
  lint: "0"
  test: "0"
---
`);
    assert.equal(fm['gate_results.gen'], '0');
    assert.equal(fm['gate_results.gen.__yaml'], 'str');
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'g4v',
        emptyCtx({
          artifacts: [{ basename: 'BACKLOG-1046-subtitle-print-order--step4.md', fm }],
        }),
      ),
      'none',
    );
  });

  it('foundation-gate self exit 0 passes g4v', () => {
    const shellRuns = [
      {
        command: 'bin/foundation-gate self',
        commandKey: 'foundation-self',
        gateIds: ['g4v'],
        exitCode: 0,
        outputTail: '',
        status: 'pass',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'g4v', emptyCtx({ shellRuns })), 'pass');
  });

  it('review-start exit 0 passes wait5; step5 does not', () => {
    const review = [
      {
        command: 'workflow-gate.sh review-start --report r.md --pr https://github.com/o/r/pull/1',
        commandKey: 'review-start',
        gateIds: ['wait5'],
        exitCode: 0,
        outputTail: 'PASS: review_start を記録し readback を検証しました (G-REVIEW-START-READBACK-001)\n',
        status: 'pass',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'wait5', emptyCtx({ shellRuns: review })), 'pass');
    const step5 = [
      {
        command: 'workflow-gate.sh step5',
        commandKey: 'step5',
        gateIds: ['g4v'],
        exitCode: 0,
        outputTail: '=== verification gate ===\n=== quality-gate verify ===\n',
        status: 'pass',
      },
    ];
    assert.equal(evaluateGateEvidence('orchestrator', 'wait5', emptyCtx({ shellRuns: step5 })), 'none');
  });

  it('rec3 requires untracked_files', () => {
    const base = {
      status: 'complete',
      changed_files: 'a.ts',
      base_commit_sha: 'abc',
      impl_summary: 'x',
      adr_needed: 'no',
    };
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'rec3',
        emptyCtx({
          artifacts: [{ basename: 'BACKLOG-1046-subtitle-print-order--step3.md', fm: base }],
        }),
      ),
      'none',
    );
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'rec3',
        emptyCtx({
          artifacts: [{
            basename: 'BACKLOG-1046-subtitle-print-order--step3.md',
            fm: { ...base, untracked_files: '[]' },
          }],
        }),
      ),
      'pass',
    );
  });

  it('form A with G-TEST FAIL → none', () => {
    const fm = parseFrontMatter(`---
status: complete
gate_results:
  G-BUILD: PASS
  G-LINT: PASS
  G-TEST: FAIL
  G-GEN: SKIP
---
`);
    const artifacts = [{ basename: `${slug1502}--step4.md`, fm }];
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'g4v',
        emptyCtx({ campaignSlug: slug1502, artifacts }),
      ),
      'none',
    );
  });

  it('complete status but missing gate_results → none', () => {
    const artifacts = [
      {
        basename: `${slug1502}--step4.md`,
        fm: { status: 'complete', test_summary: 'x', advisory_loop_count: '0' },
      },
    ];
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'g4v',
        emptyCtx({ campaignSlug: slug1502, artifacts }),
      ),
      'none',
    );
  });

  it('FAIL shell banner + form A envelope → fail', () => {
    const shellRuns = [
      {
        command: './scripts/workflow-gate.sh step4',
        commandKey: 'step4',
        gateIds: ['g4e', 'rec4'],
        exitCode: 1,
        outputTail:
          '=== quality-gate verify ===\nFAIL: bin/quality-gate verify\n',
        status: 'fail',
      },
    ];
    const artifacts = [{ basename: `${slug1502}--step4.md`, fm: formAFm() }];
    assert.equal(
      evaluateGateEvidence(
        'orchestrator',
        'g4v',
        emptyCtx({ campaignSlug: slug1502, shellRuns, artifacts }),
      ),
      'fail',
    );
  });

  const formCSlug = 'CAMPAIGN-FORM-C-g4v';

  function formCYaml(over = {}) {
    const status = over.status ?? 'complete';
    const build = over.build ?? 'PASS';
    const lint = over.lint ?? 'PASS';
    const test = over.test ?? 'PASS';
    const gen = over.gen;
    const omit = new Set(over.omit ?? []);
    const lines = ['---', `status: ${status}`, 'gate_results:'];
    if (!omit.has('build')) lines.push(`  build: ${build}`);
    if (!omit.has('lint')) lines.push(`  lint: ${lint}`);
    if (!omit.has('test')) lines.push(`  test: ${test}`);
    if (!omit.has('gen') && gen !== undefined) lines.push(`  gen: ${gen}`);
    lines.push('test_summary: "ok"', 'advisory_loop_count: 0', '---', '');
    return lines.join('\n');
  }

  function formCFm(over = {}) {
    return parseFrontMatter(formCYaml(over));
  }

  function evalFormC(over = {}) {
    const fm = formCFm(over);
    return evaluateGateEvidence(
      'orchestrator',
      'g4v',
      emptyCtx({
        campaignSlug: formCSlug,
        artifacts: [{ basename: `${formCSlug}--step4.md`, fm }],
      }),
    );
  }

  it('form C lowercase keys + PASS/SKIP → none', () => {
    const fm = formCFm({ gen: 'SKIP' });
    assert.equal(fm['gate_results.build'], 'PASS');
    assert.equal(fm['gate_results.lint'], 'PASS');
    assert.equal(fm['gate_results.test'], 'PASS');
    assert.equal(fm['gate_results.gen'], 'SKIP');
    assert.equal(evalFormC({ gen: 'SKIP' }), 'none');
  });

  it('form C gen: PASS → none', () => {
    assert.equal(evalFormC({ gen: 'PASS' }), 'none');
  });

  it('form C gen: SKIPPED → none', () => {
    assert.equal(evalFormC({ gen: 'SKIPPED' }), 'none');
  });

  it('form C build: FAIL → none', () => {
    assert.equal(evalFormC({ build: 'FAIL', gen: 'SKIP' }), 'none');
  });

  it('form C status not complete → none', () => {
    assert.equal(evalFormC({ status: 'draft', gen: 'SKIP' }), 'none');
  });

  it('form C missing required gate_results keys → none', () => {
    assert.equal(evalFormC({ gen: 'SKIP', omit: ['build'] }), 'none');
    assert.equal(evalFormC({ gen: 'SKIP', omit: ['lint'] }), 'none');
    assert.equal(evalFormC({ gen: 'SKIP', omit: ['test'] }), 'none');
    assert.equal(evalFormC({ omit: ['gen'] }), 'none');
  });
});
