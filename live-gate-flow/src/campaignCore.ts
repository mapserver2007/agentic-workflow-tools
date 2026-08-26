/**
 * Campaign enumeration / primary scoring (vscode-free).
 */

export const BOOTSTRAP_PREFIX = '__bootstrap__';
export const BOOTSTRAP_LABEL = '— Step① 調査中 —';

/** Compact session id for disambiguating multiple in-flight bootstrap rows. */
function bootstrapShortId(id: string): string {
  if (id.length <= 8) return id;
  return `${id.slice(0, 4)}…${id.slice(-4)}`;
}

/** HH:MM from an epoch-ms timestamp; null when not a usable timestamp. */
function bootstrapClock(ms: number): string | null {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/**
 * Build a distinguishing label for a bootstrap (Step① 調査中) row.
 * Guarantees uniqueness within `used` by appending a counter on collision.
 */
function uniqueBootstrapLabel(
  b: { sessionId: string; lastActivityMs: number },
  used: Set<string>,
): string {
  const clock = bootstrapClock(b.lastActivityMs);
  const sid = bootstrapShortId(b.sessionId);
  const suffix = clock ? `${clock} · ${sid}` : sid;
  let label = `— Step① 調査中 (${suffix}) —`;
  let n = 2;
  while (used.has(label)) {
    label = `— Step① 調査中 (${suffix} #${n}) —`;
    n += 1;
  }
  return label;
}

const ARTIFACT_SLUG_RE =
  /^(.+)--step([1-4])(?:-(?:normalize|depth-triage))?\.md$/i;
const REPORT_SLUG_IN_TEXT_RE =
  /(?:docs\/agent-tasks\/reports\/|reports\/)([A-Za-z0-9._-]+)\.md/gi;
const ARTIFACT_SLUG_IN_TEXT_RE = /([A-Za-z0-9._-]+)--step\d+/gi;
const CAMPAIGN_SLUG_RE = /^[A-Za-z0-9._-]+$/;

export type CampaignKind =
  | 'report'
  | 'step1-pending'
  | 'artifact-pending'
  | 'step1-bootstrap';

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

/**
 * Archive glob for the configured report location, e.g.
 * `docs/agent-tasks/reports/*.md` → `docs/agent-tasks/reports/archives/*.md`.
 */
export function archivesGlobFrom(reportsGlob: string): string {
  const norm = (reportsGlob || '').replace(/\\/g, '/').trim();
  if (!norm) return 'archives/*.md';
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return `archives/${norm}`;
  return `${norm.slice(0, idx)}/archives/${norm.slice(idx + 1)}`;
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
 * Build campaign dropdown rows from reports / step1–4 artifacts / bootstrap sessions.
 */
export function buildCampaignList(opts: {
  reports: ReportSource[];
  artifacts: ArtifactSource[];
  bootstraps: BootstrapSource[];
  /** Report slugs already in archives/ — leftover artifacts must not reappear. */
  archivedSlugs?: string[];
}): CampaignListItemCore[] {
  const archived = new Set(opts.archivedSlugs ?? []);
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
    const m = ARTIFACT_SLUG_RE.exec(a.basename);
    if (!m) continue;
    const slug = m[1];
    const step = Number(m[2]);
    if (!isValidCampaignSlug(slug)) continue;
    const existing = bySlug.get(slug);
    if (existing) {
      existing.lastActivityMs = Math.max(existing.lastActivityMs, a.mtimeMs);
      if (existing.kind === 'artifact-pending' && step === 1) {
        existing.kind = 'step1-pending';
      }
      continue;
    }
    if (archived.has(slug)) continue;
    bySlug.set(slug, {
      slug,
      label: slug,
      kind: step === 1 ? 'step1-pending' : 'artifact-pending',
      lastActivityMs: a.mtimeMs,
    });
  }

  const hasConcrete = bySlug.size > 0;
  if (!hasConcrete) {
    const disambiguate = opts.bootstraps.length > 1;
    const usedLabels = new Set<string>();
    for (const b of opts.bootstraps) {
      const slug = makeBootstrapSlug(b.sessionId);
      const label = disambiguate
        ? uniqueBootstrapLabel(b, usedLabels)
        : BOOTSTRAP_LABEL;
      usedLabels.add(label);
      bySlug.set(slug, {
        slug,
        label,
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

/**
 * Pick a unique concrete campaign slug for bootstrap → named-campaign handoff.
 * Multiple mentions only win when `resolvedSlug` confirms one of them.
 */
export function pickConcreteHandoffSlug(
  campaignSlugs: string[],
  mentionedSlugs: string[],
  resolvedSlug?: string,
): string | undefined {
  const inList: string[] = [];
  const seen = new Set<string>();
  for (const slug of mentionedSlugs) {
    if (!slug || isBootstrapSlug(slug)) continue;
    if (!campaignSlugs.includes(slug)) continue;
    if (seen.has(slug)) continue;
    seen.add(slug);
    inList.push(slug);
  }
  if (inList.length === 1) return inList[0];
  if (inList.length > 1) {
    if (resolvedSlug && inList.includes(resolvedSlug)) return resolvedSlug;
    return undefined;
  }
  if (
    resolvedSlug &&
    !isBootstrapSlug(resolvedSlug) &&
    campaignSlugs.includes(resolvedSlug)
  ) {
    return resolvedSlug;
  }
  return undefined;
}
