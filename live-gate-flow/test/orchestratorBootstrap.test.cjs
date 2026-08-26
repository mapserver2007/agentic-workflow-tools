/**
 * v0.14.3: bootstrap matcher (slash-optional + turns/progress JSONL).
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  textMentionsOrchestrator,
  jsonlMentionsOrchestrator,
  inferOrchestratorMention,
} = require('../out/orchestratorBootstrap.js');

describe('textMentionsOrchestrator', () => {
  it('matches slash command /workflow-orchestrator', () => {
    assert.equal(textMentionsOrchestrator('/workflow-orchestrator'), true);
  });

  it('matches slash-less workflow-orchestrator task', () => {
    assert.equal(textMentionsOrchestrator('workflow-orchestrator task'), true);
  });

  it('matches skill path', () => {
    assert.equal(
      textMentionsOrchestrator('@.cursor/skills/workflow-orchestrator/SKILL.md'),
      true,
    );
  });

  it('rejects hyphen/underscore concatenations', () => {
    assert.equal(textMentionsOrchestrator('workflow-orchestrator-extra'), false);
    assert.equal(textMentionsOrchestrator('workflow-orchestrator_extra'), false);
  });

  it('rejects unrelated text', () => {
    assert.equal(textMentionsOrchestrator('requirement-analysis session'), false);
    assert.equal(textMentionsOrchestrator(''), false);
  });
});

describe('jsonlMentionsOrchestrator', () => {
  it('matches thought-only jsonl with no prompt row', () => {
    const text = [
      '{"kind":"thought","text":"Starting the workflow-orchestrator task"}',
      '{"kind":"response","text":"ok"}',
      '',
    ].join('\n');
    assert.equal(jsonlMentionsOrchestrator(text), true);
  });

  it('counts empty physical lines toward the 80-line cap', () => {
    const pad = Array.from({ length: 79 }, () => '').join('\n');
    const hit80 = `${pad}\n{"kind":"thought","text":"workflow-orchestrator"}\n`;
    assert.equal(jsonlMentionsOrchestrator(hit80), true);

    const miss81 = `${pad}\n\n{"kind":"thought","text":"workflow-orchestrator"}\n`;
    assert.equal(jsonlMentionsOrchestrator(miss81), false);
  });
});

describe('inferOrchestratorMention', () => {
  it('uses progress hint when turns miss and progress hits', () => {
    const result = inferOrchestratorMention({
      turnsText: '{"kind":"thought","text":"planning next step"}\n',
      progressText:
        '{"kind":"thought","summary":"Starting the workflow-orchestrator task"}\n',
      turnsHint: '.cursor/.session/abc.turns.jsonl',
      progressHint: '.cursor/.session/abc.progress.jsonl',
    });
    assert.equal(result.matched, true);
    assert.equal(result.hint, '.cursor/.session/abc.progress.jsonl');
  });

  it('prefers turns hint when both match', () => {
    const result = inferOrchestratorMention({
      turnsText: '{"kind":"thought","text":"/workflow-orchestrator"}\n',
      progressText: '{"kind":"thought","text":"workflow-orchestrator"}\n',
      turnsHint: '.cursor/.session/abc.turns.jsonl',
      progressHint: '.cursor/.session/abc.progress.jsonl',
    });
    assert.equal(result.matched, true);
    assert.equal(result.hint, '.cursor/.session/abc.turns.jsonl');
  });
});
