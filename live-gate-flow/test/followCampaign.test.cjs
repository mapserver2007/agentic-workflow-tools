/**
 * Follow campaign resolution pure helpers.
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { extractCampaignSlugFromText } = require('../out/followActive.js');
const { extractSlugMentions, makeBootstrapSlug } = require('../out/campaignCore.js');

describe('followCampaign slug extraction', () => {
  it('resolves slug from child progress mentioning parent campaign artifact', () => {
    const childTail = JSON.stringify({
      kind: 'prompt',
      summary: 'continue BACKLOG-1502-keepfields-quantity-master-sync--step3.md',
    });
    const slug = extractCampaignSlugFromText(childTail);
    assert.equal(slug, 'BACKLOG-1502-keepfields-quantity-master-sync');
  });

  it('resolves slug from reports path', () => {
    const text = 'open docs/agent-tasks/reports/BACKLOG-1046-subtitle-print-order.md';
    assert.equal(
      extractCampaignSlugFromText(text),
      'BACKLOG-1046-subtitle-print-order',
    );
    assert.ok(extractSlugMentions(text).includes('BACKLOG-1046-subtitle-print-order'));
  });

  it('bootstrap slug is used when no campaign mention (caller responsibility)', () => {
    assert.equal(
      makeBootstrapSlug('5b2b92cc-child'),
      '__bootstrap__5b2b92cc-child',
    );
  });
});
