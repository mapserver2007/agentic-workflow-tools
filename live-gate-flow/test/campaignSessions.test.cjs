/**
 * Campaign session primary scoring (alias coverage for pickPrimary).
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { pickPrimarySession, makeBootstrapSlug, bootstrapSessionId } = require('../out/campaignCore.js');

describe('campaignSessions pickPrimary / bootstrap', () => {
  it('returns undefined for empty candidates', () => {
    assert.equal(pickPrimarySession([]), undefined);
  });

  it('tie-breaks with lastActivityMs when scores otherwise equal', () => {
    const id = pickPrimarySession([
      { id: 'a', hasStateJson: true, hasTracker: false, lastActivityMs: 10 },
      { id: 'b', hasStateJson: true, hasTracker: false, lastActivityMs: 20 },
    ]);
    assert.equal(id, 'b');
  });

  it('round-trips bootstrap slug', () => {
    const slug = makeBootstrapSlug('91e63d19-aaaa');
    assert.equal(bootstrapSessionId(slug), '91e63d19-aaaa');
  });
});
