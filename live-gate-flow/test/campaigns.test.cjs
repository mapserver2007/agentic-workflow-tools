/**
 * Campaign list / primary scoring (vscode-free pure helpers).
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const {
  archivesGlobFrom,
  buildCampaignList,
  pickPrimarySession,
  pickConcreteHandoffSlug,
  scorePrimarySession,
  makeBootstrapSlug,
  isBootstrapSlug,
  BOOTSTRAP_LABEL,
  extractSlugMentions,
} = require('../out/campaignCore.js');

describe('archivesGlobFrom', () => {
  it('derives the archives glob from the configured reports glob', () => {
    assert.equal(
      archivesGlobFrom('docs/agent-tasks/reports/*.md'),
      'docs/agent-tasks/reports/archives/*.md',
    );
    assert.equal(archivesGlobFrom('reports/**/*.md'), 'reports/**/archives/*.md');
  });

  it('handles bare patterns, backslashes and empty config', () => {
    assert.equal(archivesGlobFrom('*.md'), 'archives/*.md');
    assert.equal(archivesGlobFrom('docs\\reports\\*.md'), 'docs/reports/archives/*.md');
    assert.equal(archivesGlobFrom(''), 'archives/*.md');
  });
});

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

  it('restores a concrete campaign from a Step② artifact and suppresses bootstrap', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [
        { basename: 'BACKLOG-1502-keepfields--step2.md', mtimeMs: 200 },
      ],
      bootstraps: [{ sessionId: 'stale-bootstrap', lastActivityMs: 300 }],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].slug, 'BACKLOG-1502-keepfields');
    assert.equal(items[0].label, 'BACKLOG-1502-keepfields');
    assert.equal(items[0].kind, 'artifact-pending');
  });

  it('restores and merges Step③/Step④ artifact-only campaigns', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [
        { basename: 'BACKLOG-1502-keepfields--step3.md', mtimeMs: 300 },
        { basename: 'BACKLOG-1502-keepfields--step4.md', mtimeMs: 400 },
      ],
      bootstraps: [],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'artifact-pending');
    assert.equal(items[0].lastActivityMs, 400);
  });

  it('promotes artifact-pending to step1-pending when a Step① artifact is present', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [
        { basename: 'BACKLOG-1502-keepfields--step3.md', mtimeMs: 300 },
        { basename: 'BACKLOG-1502-keepfields--step1.md', mtimeMs: 200 },
      ],
      bootstraps: [],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'step1-pending');
    assert.equal(items[0].lastActivityMs, 300);
  });

  it('keeps report priority when later artifacts are present', () => {
    const items = buildCampaignList({
      reports: [
        {
          slug: 'BACKLOG-1502-keepfields',
          reportPath: 'docs/agent-tasks/reports/BACKLOG-1502-keepfields.md',
          mtimeMs: 100,
        },
      ],
      artifacts: [
        { basename: 'BACKLOG-1502-keepfields--step4.md', mtimeMs: 500 },
      ],
      bootstraps: [],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].kind, 'report');
    assert.equal(
      items[0].reportPath,
      'docs/agent-tasks/reports/BACKLOG-1502-keepfields.md',
    );
    assert.equal(items[0].lastActivityMs, 500);
  });

  it('does not discover Step⑤/Step⑥ artifacts as campaigns', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [
        { basename: 'BACKLOG-1502-keepfields--step5.md', mtimeMs: 500 },
        { basename: 'BACKLOG-1502-keepfields--step6.md', mtimeMs: 600 },
      ],
      bootstraps: [],
    });
    assert.equal(items.length, 0);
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

  it('disambiguates labels when multiple bootstraps run concurrently', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [],
      bootstraps: [
        { sessionId: '11111111-aaaa-bbbb-cccc-000000000001', lastActivityMs: 1_700_000_000_000 },
        { sessionId: '22222222-aaaa-bbbb-cccc-000000000002', lastActivityMs: 1_700_000_060_000 },
        { sessionId: '33333333-aaaa-bbbb-cccc-000000000003', lastActivityMs: 1_700_000_120_000 },
      ],
    });
    assert.equal(items.length, 3);
    for (const item of items) {
      assert.equal(item.kind, 'step1-bootstrap');
      assert.ok(item.label.includes('Step① 調査中'));
      assert.notEqual(item.label, BOOTSTRAP_LABEL);
    }
    const labels = items.map((i) => i.label);
    assert.equal(new Set(labels).size, labels.length, 'labels must be unique');
    const slugs = items.map((i) => i.slug);
    assert.equal(new Set(slugs).size, slugs.length, 'slugs must be unique');
  });

  it('keeps the clean label when only one bootstrap exists', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [],
      bootstraps: [{ sessionId: 'only-one', lastActivityMs: 1_700_000_000_000 }],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].label, BOOTSTRAP_LABEL);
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

  it('drops archived slug leftover step1 artifacts from the dropdown', () => {
    const items = buildCampaignList({
      reports: [],
      artifacts: [
        { basename: 'TICKET-done--step1.md', mtimeMs: 90 },
        { basename: 'TICKET-done--step1-normalize.md', mtimeMs: 80 },
        { basename: 'TICKET-done--step4.md', mtimeMs: 100 },
      ],
      bootstraps: [],
      archivedSlugs: ['TICKET-done'],
    });
    assert.equal(items.length, 0);
  });

  it('keeps a live report even if the same slug is listed as archived', () => {
    const items = buildCampaignList({
      reports: [
        {
          slug: 'TICKET-live',
          reportPath: 'docs/agent-tasks/reports/TICKET-live.md',
          mtimeMs: 10,
        },
      ],
      artifacts: [{ basename: 'TICKET-live--step1.md', mtimeMs: 20 }],
      bootstraps: [],
      archivedSlugs: ['TICKET-live'],
    });
    assert.equal(items.length, 1);
    assert.equal(items[0].slug, 'TICKET-live');
    assert.equal(items[0].kind, 'report');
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

describe('pickConcreteHandoffSlug', () => {
  it('hands off bootstrap selection to the unique concrete campaign', () => {
    assert.equal(
      pickConcreteHandoffSlug(
        ['BACKLOG-1502-keepfields'],
        ['BACKLOG-1502-keepfields'],
      ),
      'BACKLOG-1502-keepfields',
    );
  });

  it('clears when multiple concrete campaigns cannot be uniquely resolved', () => {
    assert.equal(
      pickConcreteHandoffSlug(['campaign-a', 'campaign-b'], ['campaign-a', 'campaign-b']),
      undefined,
    );
  });

  it('uses resolvedSlug to disambiguate multiple mentions', () => {
    assert.equal(
      pickConcreteHandoffSlug(
        ['campaign-a', 'campaign-b'],
        ['campaign-a', 'campaign-b'],
        'campaign-b',
      ),
      'campaign-b',
    );
  });
});
