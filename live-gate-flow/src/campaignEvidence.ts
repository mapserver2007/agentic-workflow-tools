/**
 * Merge progress evidence across campaign member sessions (vscode loaders).
 * Pure merge helpers live in campaignMerge.ts.
 */

import {
  loadEvidenceContext,
  type LoadedEvidence,
} from './evidenceContext';
import {
  discoverCampaignSessions,
  isBootstrapSlug,
  type CampaignSessionIndex,
} from './campaigns';
import {
  dedupeDetailEvents,
  mergeProgressBits,
  type MergedProgressBits,
} from './campaignMerge';
import {
  loadDetailEvents,
  loadProgressEvidence,
  loadShellRuns,
  progressLogMtime,
} from './progressLog';
import { MAX_DETAIL_EVENTS, mergeDetailEvents, buildEvidenceEvents } from './evidenceRows';
import type { StreamEvent, WorkflowId, WorkflowMeta } from './types';

export {
  mergeSubagentRuns,
  mergeShellRuns,
  mergeProgressBits,
  progressGatesFromSubagents,
} from './campaignMerge';
export type { MergedProgressBits };

interface MergeCacheEntry {
  stamp: string;
  loaded: LoadedEvidence;
  index: CampaignSessionIndex;
}

const mergeCache = new Map<string, MergeCacheEntry>();

export function clearCampaignEvidenceCache(): void {
  mergeCache.clear();
}

/**
 * Load evidence for a campaign: campaign-scoped artifacts/report from primary,
 * shell/subagent/progressGates merged across all members.
 */
export async function loadMergedEvidenceContext(
  campaignSlug: string,
  workflowId: WorkflowId = 'orchestrator',
  opts?: { hintSessionId?: string },
): Promise<{ loaded: LoadedEvidence; index: CampaignSessionIndex }> {
  const index = await discoverCampaignSessions(campaignSlug, {
    hintSessionId: opts?.hintSessionId,
  });
  const primary = index.primarySessionId ?? '';
  const members =
    index.memberSessionIds.length > 0
      ? index.memberSessionIds
      : primary
        ? [primary]
        : [];

  const evidenceSlug = isBootstrapSlug(campaignSlug) ? '' : campaignSlug;
  const base = await loadEvidenceContext(primary, evidenceSlug, workflowId);

  const [shellLists, progressLists] = await Promise.all([
    Promise.all(members.map((id) => loadShellRuns(id))),
    Promise.all(members.map((id) => loadProgressEvidence(id))),
  ]);

  const merged = mergeProgressBits({
    shells: shellLists,
    subagents: progressLists.map((p) => p.subagents),
  });

  let maxProgressM = 0;
  for (const id of members) {
    maxProgressM = Math.max(maxProgressM, await progressLogMtime(id));
  }
  const stamp = `${campaignSlug}|${maxProgressM}|${members.join(',')}|${base.artifactBasenames.join(',')}`;
  const cacheKey = campaignSlug;
  const cached = mergeCache.get(cacheKey);
  if (cached && cached.stamp === stamp) {
    return { loaded: cached.loaded, index: cached.index };
  }

  const context = {
    ...base.context,
    campaignSlug: evidenceSlug || base.context.campaignSlug,
    shellRuns: merged.shellRuns,
    subagentRuns: merged.subagentRuns,
  };

  const loaded: LoadedEvidence = {
    ...base,
    context,
    shellRuns: merged.shellRuns,
    progressGates: merged.progressGates,
    progressEvidence: {
      ...base.progressEvidence,
      subagents: merged.subagentRuns.map((r) => ({
        id: r.id,
        gateIds: r.gateIds,
        step: r.step ?? null,
        model: r.model ?? '',
        description: r.description,
        at: r.at,
        stopped: r.stopped,
        status: r.status,
        durationMs: r.durationMs,
      })),
    },
  };

  mergeCache.set(cacheKey, { stamp, loaded, index });
  return { loaded, index };
}

/** Load and merge drawer detail events from all member sessions. */
export async function loadMergedDetailEvents(
  index: CampaignSessionIndex,
  tipGateId: string | null | undefined,
  workflowId: WorkflowId,
  loaded: LoadedEvidence,
  wfMeta: WorkflowMeta,
): Promise<StreamEvent[]> {
  const members =
    index.memberSessionIds.length > 0
      ? index.memberSessionIds
      : index.primarySessionId
        ? [index.primarySessionId]
        : [];

  const lists = await Promise.all(
    members.map((id) => loadDetailEvents(id, tipGateId, workflowId)),
  );
  const progressEvents = dedupeDetailEvents(lists.flat());
  const evidenceEvents = buildEvidenceEvents(workflowId, wfMeta, loaded.context);
  const merged = mergeDetailEvents(progressEvents, evidenceEvents);
  return merged.length > MAX_DETAIL_EVENTS
    ? merged.slice(merged.length - MAX_DETAIL_EVENTS)
    : merged;
}
