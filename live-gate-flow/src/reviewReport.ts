/**
 * vscode-free parser for `{campaignSlug}-review.md` group progress.
 */

import type { StreamEvent, ReviewGroupCounts, ReviewGroupProgress } from './types';

export const DEFAULT_REVIEWS_GLOB = 'docs/agent-tasks/reviews/*-review.md';

export type { ReviewGroupCounts, ReviewGroupProgress };

const GROUP_HEADINGS: { key: keyof ReviewGroupProgress; re: RegExp }[] = [
  { key: 'must', re: /^##\s+グループ\s+A\s*:\s*修正必須/ },
  { key: 'should', re: /^##\s+グループ\s+B\s*:\s*修正推奨/ },
  { key: 'none', re: /^##\s+グループ\s+C\s*:\s*修正不要/ },
];

const FINDING_RE = /^###\s+指摘/;
const ACTION_RE = /^####\s+アクション実行記録/;
const STATUS_RE = /^-\s*状態\s*[:：]\s*(.+)$/;
const HEADING_RE = /^##\s+/;

const DONE_STATUSES = new Set(['実行済', '実行済み', '完了', '対応済', '対応済み']);
const PENDING_STATUSES = new Set(['未実行', '保留', '承認待ち', '未対応']);

export function reviewReportFileName(campaignSlug: string): string {
  return `${campaignSlug}-review.md`;
}

export function isCampaignReviewReport(basename: string, campaignSlug: string): boolean {
  if (!campaignSlug) return false;
  return basename === reviewReportFileName(campaignSlug);
}

export function reviewCacheStamp(hasReviewReport: boolean, mtime: number): string {
  return `${hasReviewReport ? 1 : 0}:${mtime}`;
}

function classifyStatus(raw: string): 'done' | 'pending' | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (DONE_STATUSES.has(trimmed) || PENDING_STATUSES.has(trimmed)) {
    return DONE_STATUSES.has(trimmed) ? 'done' : 'pending';
  }
  const key = trimmed.split(/[\s（(]/)[0];
  if (DONE_STATUSES.has(key)) return 'done';
  if (PENDING_STATUSES.has(key)) return 'pending';
  return null;
}

function parseGroupSection(section: string): ReviewGroupCounts | null {
  const lines = section.split(/\r?\n/);
  let total = 0;
  let done = 0;
  let pending = 0;
  let inFinding = false;
  let sawAction = false;
  let classified: 'done' | 'pending' | null = null;

  const finishFinding = (): boolean => {
    if (!inFinding) return true;
    if (!sawAction || classified == null) return false;
    total += 1;
    if (classified === 'done') done += 1;
    else pending += 1;
    inFinding = false;
    sawAction = false;
    classified = null;
    return true;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (FINDING_RE.test(trimmed)) {
      if (!finishFinding()) return null;
      inFinding = true;
      continue;
    }
    if (!inFinding) continue;
    if (ACTION_RE.test(trimmed)) {
      sawAction = true;
      continue;
    }
    const statusMatch = STATUS_RE.exec(trimmed);
    if (statusMatch) {
      const kind = classifyStatus(statusMatch[1]);
      if (!kind) return null;
      classified = kind;
    }
  }
  if (!finishFinding()) return null;
  return { total, done, pending };
}

/**
 * Parse BACKLOG-1502-shaped review reports into group counts.
 * Missing required headings / findings / status → `null` (fail_open).
 */
export function parseReviewGroups(text: string): ReviewGroupProgress | null {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  const indexes: Partial<Record<keyof ReviewGroupProgress, number>> = {};
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    for (const heading of GROUP_HEADINGS) {
      if (heading.re.test(trimmed) && indexes[heading.key] == null) {
        indexes[heading.key] = i;
      }
    }
  }
  if (indexes.must == null || indexes.should == null || indexes.none == null) {
    return null;
  }

  const starts: { key: keyof ReviewGroupProgress; at: number }[] = GROUP_HEADINGS.map((h) => ({
    key: h.key,
    at: indexes[h.key] as number,
  })).sort((a, b) => a.at - b.at);

  const out: ReviewGroupProgress = {
    must: { total: 0, done: 0, pending: 0 },
    should: { total: 0, done: 0, pending: 0 },
    none: { total: 0, done: 0, pending: 0 },
  };

  for (let i = 0; i < starts.length; i++) {
    const start = starts[i].at + 1;
    let end = lines.length;
    for (let j = start; j < lines.length; j++) {
      if (i < starts.length - 1 && j === starts[i + 1].at) {
        end = j;
        break;
      }
      if (HEADING_RE.test(lines[j].trim()) && j !== starts[i].at) {
        const isKnown = GROUP_HEADINGS.some((h) => h.re.test(lines[j].trim()));
        if (!isKnown) {
          end = j;
          break;
        }
      }
    }
    const parsed = parseGroupSection(lines.slice(start, end).join('\n'));
    if (!parsed) return null;
    out[starts[i].key] = parsed;
  }
  return out;
}

export function formatReviewGroupSublabel(progress: ReviewGroupProgress): string {
  return `必須 ${progress.must.done}/${progress.must.total} · 推奨 ${progress.should.done}/${progress.should.total} · 不要 ${progress.none.done}/${progress.none.total}`;
}

function groupStatusLabel(g: ReviewGroupCounts): string {
  if (g.total === 0) return '未達';
  if (g.done === g.total) return '完了';
  return '承認待ち';
}

export function formatReviewGroupDetailLine(label: string, g: ReviewGroupCounts): string {
  return `${label} · ${g.done}/${g.total} · ${groupStatusLabel(g)}`;
}

/** Drawer GATE-style rows for the review node. Empty when parse failed / absent. */
export function buildReviewGroupDetailEvents(
  progress: ReviewGroupProgress | null | undefined,
): StreamEvent[] {
  if (!progress) return [];
  const rows: { label: string; g: ReviewGroupCounts }[] = [
    { label: '修正必須グループ', g: progress.must },
    { label: '修正推奨グループ', g: progress.should },
    { label: '修正不要グループ', g: progress.none },
  ];
  return rows.map(({ label, g }) => {
    const complete = g.total > 0 && g.done === g.total;
    return {
      ts: '00:00:00',
      step: 'S5',
      gate: 'PRレビュー検証',
      skill: 'workflow-orchestrator',
      prompt: formatReviewGroupDetailLine(label, g),
      status: complete ? 'pass' : 'info',
      kind: 'evidence' as const,
      gateId: 'review',
    };
  });
}
