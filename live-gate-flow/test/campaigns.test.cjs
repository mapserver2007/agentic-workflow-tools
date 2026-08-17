/**
 * Campaign list / primary scoring (vscode-free pure helpers).
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  buildCampaignList,
  pickPrimarySession,
  scorePrimarySession,
  makeBootstrapSlug,
  isBootstrapSlug,
  BOOTSTRAP_LABEL,
  extractSlugMentions,
} = require('../out/campaignCore.js');

describe('buildCampaignList', () => {
  it('excludes nothing here but archives are filtered before call; sorts by lastActivityMs desc', () => {
    const items = buildCampaignList({
      reports: [
        { slug: 'old-campaign', reportPath: 'docs/agent-tasks/reports/old-campaign.md', mtimeMs: 100 },
        { slug: 'new-campaign', reportPath: 'docs/agent-tasks/reports/new-campaign.md', mtimeMs: 200 },
      ],
      artifacts: [],
      bootstraps: [],
    });
    assert.equal(items[0].slug, 'new-campaign');
    assert.equal(items[0].kind, 'report');
    assert.equal(items[1].slug, 'old-campaign');
  });

  it('adds step1-pending when artifact exists without report', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [
        { basename: 'BACKLOG-1502-keepfields--step1-normalize.md', mtimeMs: 50 },
      ],
      bootstraps: [],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].slug, 'BACKLOG-1502-keepfields');
    assert.equal(items[0].kind, 'step1-pending');
  });

  it('adds bootstrap only when no reports and no step1 artifacts', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [],
      bootstraps: [{ sessionId: 'abc-session', lastActivityMs: 9 }],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'step1-bootstrap');
    assert.equal(items[0].label, BOOTSTRAP_LABEL);
    assert.equal(items[0].slug, makeBootstrapSlug('abc-session'));
    assert.ok(isBootstrapSlug(items[0].slug));
  });

  it('does not add bootstrap when a report exists', () => {
    const items = buildCampaignList({
      reports: [
        { slug: 'has-report', reportPath: 'docs/agent-tasks/reports/has-report.md', mtimeMs: 1 },
      ],
      artifacts: [],
      bootstraps: [{ sessionId: 'abc', lastActivityMs: 99 }],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].slug, 'has-report');
  });

  it('bumps report lastActivityMs from matching artifacts', () => {
    const items = buildCampaignList({
      reports: [
        { slug: 'BACKLOG-1', reportPath: 'docs/agent-tasks/reports/BACKLOG-1.md', mtimeMs: 10 },
      ],
      artifacts: [{ basename: 'BACKLOG-1--step3.md', mtimeMs: 500 }],
      bootstraps: [],
    });
    assert.equal(items[0].lastActivityMs, 500);
  });
});

describe('pickPrimarySession', () => {
  it('prefers hasStateJson + tracker + subagent over lastActivity alone', () => {
    const id = pickPrimarySession([
      { id: 'child', hasStateJson: false, hasTracker: false, lastActivityMs: 9999, hasSubagent: false },
      { id: 'parent', hasStateJson: true, hasTracker: true, lastActivityMs: 100, hasSubagent: true },
    ]);
    assert.equal(id, 'parent');
    assert.ok(
      scorePrimarySession({
        id: 'parent',
        hasStateJson: true,
        hasTracker: true,
        lastActivityMs: 100,
        hasSubagent: true,
      }) >
        scorePrimarySession({
          id: 'child',
          hasStateJson: false,
          hasTracker: false,
          lastActivityMs: 9999,
          hasSubagent: false,
        }),
    );
  });
});

describe('extractSlugMentions', () => {
  it('finds report and artifact slug mentions', () => {
    const text =
      'see docs/agent-tasks/reports/BACKLOG-1502-keepfields.md and BACKLOG-1502-keepfields--step3.md';
    const slugs = extractSlugMentions(text);
    assert.ok(slugs.includes('BACKLOG-1502-keepfields'));
  });
});
