/**
 * Campaign enumeration / primary scoring (vscode-free).
 */

export const BOOTSTRAP_PREFIX = '__bootstrap__';
export const BOOTSTRAP_LABEL = '— Step① 調査中 —';

const ARTIFACT_SLUG_RE = /^(.+)--step(?:\d+(?:-(?:normalize|depth-triage))?)\.md$/i;
const STEP1_ARTIFACT_RE = /^(.+)--step1(?:-(?:normalize|depth-triage))?\.md$/i;
const REPORT_SLUG_IN_TEXT_RE =
  /(?:docs\/agent-tasks\/reports\/|reports\/)([A-Za-z0-9._-]+)\.md/gi;
const ARTIFACT_SLUG_IN_TEXT_RE = /([A-Za-z0-9._-]+)--step\d+/gi;
const CAMPAIGN_SLUG_RE = /^[A-Za-z0-9._-]+$/;

export type CampaignKind = 'report' | 'step1-pending' | 'step1-bootstrap';

export interface CampaignListItemCore {
  slug: string;
  label: string;
  reportPath?: string;
  kind: CampaignKind;
  lastActivityMs: number;
  primarySessionId?: string;
  memberSessionIds?: string[];
}

export function isBootstrapSlug(slug: string): boolean {
  return slug.startsWith(BOOTSTRAP_PREFIX);
}

export function bootstrapSessionId(slug: string): string | null {
  if (!isBootstrapSlug(slug)) return null;
  const id = slug.slice(BOOTSTRAP_PREFIX.length);
  return CAMPAIGN_SLUG_RE.test(id) ? id : null;
}

export function makeBootstrapSlug(sessionId: string): string {
  return `${BOOTSTRAP_PREFIX}${sessionId}`;
}

export function isValidCampaignSlug(slug: string): boolean {
  if (!slug) return false;
  if (isBootstrapSlug(slug)) {
    return bootstrapSessionId(slug) != null;
  }
  return CAMPAIGN_SLUG_RE.test(slug);
}

/** Extract campaign slug mentions from free text (progress / turns / tracker). */
export function extractSlugMentions(text: string): string[] {
  if (!text) return [];
  const found = new Set<string>();
  for (const m of text.matchAll(REPORT_SLUG_IN_TEXT_RE)) {
    if (m[1]) found.add(m[1]);
  }
  for (const m of text.matchAll(ARTIFACT_SLUG_IN_TEXT_RE)) {
    if (m[1]) found.add(m[1]);
  }
  return [...found];
}

export interface ReportSource {
  slug: string;
  reportPath: string;
  mtimeMs: number;
}

export interface ArtifactSource {
  basename: string;
  mtimeMs: number;
}

export interface BootstrapSource {
  sessionId: string;
  lastActivityMs: number;
}

/**
 * Build campaign dropdown rows from reports / step1 artifacts / bootstrap sessions.
 */
export function buildCampaignList(opts: {
  reports: ReportSource[];
  artifacts: ArtifactSource[];
  bootstraps: BootstrapSource[];
}): CampaignListItemCore[] {
  const bySlug = new Map<string, CampaignListItemCore>();

  for (const r of opts.reports) {
    bySlug.set(r.slug, {
      slug: r.slug,
      label: r.slug,
      reportPath: r.reportPath,
      kind: 'report',
      lastActivityMs: r.mtimeMs,
    });
  }

  for (const a of opts.artifacts) {
    const m = STEP1_ARTIFACT_RE.exec(a.basename);
    if (!m) continue;
    const slug = m[1];
    const existing = bySlug.get(slug);
    if (existing) {
      existing.lastActivityMs = Math.max(existing.lastActivityMs, a.mtimeMs);
      continue;
    }
    bySlug.set(slug, {
      slug,
      label: slug,
      kind: 'step1-pending',
      lastActivityMs: a.mtimeMs,
    });
  }

  for (const a of opts.artifacts) {
    const m = ARTIFACT_SLUG_RE.exec(a.basename);
    if (!m) continue;
    const existing = bySlug.get(m[1]);
    if (existing) {
      existing.lastActivityMs = Math.max(existing.lastActivityMs, a.mtimeMs);
    }
  }

  const hasConcrete = bySlug.size > 0;
  if (!hasConcrete) {
    for (const b of opts.bootstraps) {
      const slug = makeBootstrapSlug(b.sessionId);
      bySlug.set(slug, {
        slug,
        label: BOOTSTRAP_LABEL,
        kind: 'step1-bootstrap',
        lastActivityMs: b.lastActivityMs,
        primarySessionId: b.sessionId,
        memberSessionIds: [b.sessionId],
      });
    }
  }

  return [...bySlug.values()].sort((a, b) => b.lastActivityMs - a.lastActivityMs);
}

export interface PrimaryCandidate {
  id: string;
  hasStateJson: boolean;
  hasTracker: boolean;
  lastActivityMs: number;
  hasSubagent?: boolean;
}

/** Score primary session: state+100, tracker+50, subagent+30, then lastActivityMs. */
export function scorePrimarySession(c: PrimaryCandidate): number {
  let score = c.lastActivityMs / 1e13;
  if (c.hasStateJson) score += 100;
  if (c.hasTracker) score += 50;
  if (c.hasSubagent) score += 30;
  return score;
}

export function pickPrimarySession(candidates: PrimaryCandidate[]): string | undefined {
  if (!candidates.length) return undefined;
  let best = candidates[0];
  let bestScore = scorePrimarySession(best);
  for (let i = 1; i < candidates.length; i++) {
    const s = scorePrimarySession(candidates[i]);
    if (s > bestScore) {
      best = candidates[i];
      bestScore = s;
    }
  }
  return best.id;
}
