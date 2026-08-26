/**
 * v0.14.7: `{slug}-review.md` group parser + drawer/sublabel helpers.
 */
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const {
  parseReviewGroups,
  formatReviewGroupSublabel,
  formatReviewGroupDetailLine,
  buildReviewGroupDetailEvents,
  reviewCacheStamp,
  isCampaignReviewReport,
  DEFAULT_REVIEWS_GLOB,
} = require('../out/reviewReport.js');

const BACKLOG_1502 = `# BACKLOG-1502 レビューレポート

## グループ A: 修正必須グループ（0件）

該当なし。

## グループ B: 修正推奨グループ（2件）

### 指摘 1: 命名の揺れ
本文

#### アクション実行記録
- 状態: 未実行

### 指摘 2: ログ追加
#### アクション実行記録
- 状態: 実行済

## グループ C: 修正不要グループ（1件）

### 指摘 1: スタイル
#### アクション実行記録
- 状態: 保留
`;

describe('v0.14.7: parseReviewGroups', () => {
  it('aggregates BACKLOG-1502-shaped groups', () => {
    const g = parseReviewGroups(BACKLOG_1502);
    assert.ok(g);
    assert.deepEqual(g.must, { total: 0, done: 0, pending: 0 });
    assert.deepEqual(g.should, { total: 2, done: 1, pending: 1 });
    assert.deepEqual(g.none, { total: 1, done: 0, pending: 1 });
  });

  it('maps 完了 / 対応済 / 承認待ち / 未対応', () => {
    const text = [
      '## グループ A: 修正必須グループ（2件）',
      '### 指摘 1: a',
      '#### アクション実行記録',
      '- 状態: 完了',
      '### 指摘 2: b',
      '#### アクション実行記録',
      '- 状態: 対応済',
      '## グループ B: 修正推奨グループ（1件）',
      '### 指摘 1: c',
      '#### アクション実行記録',
      '- 状態: 承認待ち',
      '## グループ C: 修正不要グループ（1件）',
      '### 指摘 1: d',
      '#### アクション実行記録',
      '- 状態: 未対応',
    ].join('\n');
    const g = parseReviewGroups(text);
    assert.deepEqual(g.must, { total: 2, done: 2, pending: 0 });
    assert.deepEqual(g.should, { total: 1, done: 0, pending: 1 });
    assert.deepEqual(g.none, { total: 1, done: 0, pending: 1 });
  });

  it('returns null when a required heading is missing', () => {
    const missingC = BACKLOG_1502.replace(/## グループ C:[\s\S]*$/, '');
    assert.equal(parseReviewGroups(missingC), null);
    assert.equal(parseReviewGroups(''), null);
    assert.equal(parseReviewGroups('## まとめ\n本文'), null);
  });

  it('returns null when a finding has unknown or missing 状態', () => {
    const unknown = [
      '## グループ A: 修正必須グループ（1件）',
      '### 指摘 1: a',
      '#### アクション実行記録',
      '- 状態: よくわからない',
      '## グループ B: 修正推奨グループ（0件）',
      '## グループ C: 修正不要グループ（0件）',
    ].join('\n');
    assert.equal(parseReviewGroups(unknown), null);

    const missingStatus = [
      '## グループ A: 修正必須グループ（1件）',
      '### 指摘 1: a',
      '#### アクション実行記録',
      '- 担当: bot',
      '## グループ B: 修正推奨グループ（0件）',
      '## グループ C: 修正不要グループ（0件）',
    ].join('\n');
    assert.equal(parseReviewGroups(missingStatus), null);
  });
});

describe('v0.14.7: review group UI helpers', () => {
  it('formats sublabel and 3 drawer evidence rows', () => {
    const g = parseReviewGroups(BACKLOG_1502);
    assert.equal(formatReviewGroupSublabel(g), '必須 0/0 · 推奨 1/2 · 不要 0/1');
    const events = buildReviewGroupDetailEvents(g);
    assert.equal(events.length, 3);
    assert.ok(events.every((e) => e.kind === 'evidence' && e.gateId === 'review'));
    assert.equal(events[0].prompt, '修正必須グループ · 0/0 · 未達');
    assert.equal(events[1].prompt, '修正推奨グループ · 1/2 · 承認待ち');
    assert.equal(events[2].prompt, '修正不要グループ · 0/1 · 承認待ち');
    assert.equal(formatReviewGroupDetailLine('修正推奨グループ', g.should), events[1].prompt);
  });

  it('omits payload/drawer rows when parse failed', () => {
    assert.deepEqual(buildReviewGroupDetailEvents(null), []);
    assert.deepEqual(buildReviewGroupDetailEvents(undefined), []);
  });
});

describe('v0.14.7: review report identity + cache stamp', () => {
  it('matches only {campaignSlug}-review.md', () => {
    assert.equal(isCampaignReviewReport('BACKLOG-1502-keepfields-review.md', 'BACKLOG-1502-keepfields'), true);
    assert.equal(isCampaignReviewReport('OTHER-review.md', 'BACKLOG-1502-keepfields'), false);
    assert.equal(isCampaignReviewReport('BACKLOG-1502-keepfields-review.md', ''), false);
  });

  it('cache stamp changes when mtime or presence changes', () => {
    const a = reviewCacheStamp(true, 100);
    const b = reviewCacheStamp(true, 200);
    const c = reviewCacheStamp(false, 0);
    assert.notEqual(a, b);
    assert.notEqual(a, c);
  });

  it('package.json default matches DEFAULT_REVIEWS_GLOB', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'),
    );
    assert.equal(
      pkg.contributes.configuration.properties['workflowProgress.reviewsGlob'].default,
      DEFAULT_REVIEWS_GLOB,
    );
  });
});
