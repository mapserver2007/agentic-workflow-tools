/**
 * Latch DONE gateExecution across flow-log history (vscode-free).
 * Once a gate is `done` for the same campaign in this session's log,
 * later detect snapshots keep DONE unless the live verdict is `fail`.
 */

import type { GateExecutionStatus } from './types';

export interface LatchHistoryEntry {
  campaignSlug?: string;
  gateExecution?: Record<string, GateExecutionStatus>;
  /** Fallback when campaignSlug is missing (older log lines). */
  meta?: { campaign?: string };
}

function normalizeCampaign(raw: string | undefined): string {
  const c = (raw ?? '').trim();
  if (!c || c === '—') return '';
  return c;
}

function entryCampaign(e: LatchHistoryEntry): string {
  return normalizeCampaign(e.campaignSlug ?? e.meta?.campaign);
}

/**
 * Collect gateIds that were `done` in history for the given campaign,
 * then keep DONE on next unless next is `fail`.
 */
export function latchDoneExecution(
  history: LatchHistoryEntry[],
  next: Record<string, GateExecutionStatus>,
  campaignSlug: string,
): Record<string, GateExecutionStatus> {
  const campaign = normalizeCampaign(campaignSlug);
  if (!campaign) return { ...next };

  const sticky = new Set<string>();
  for (const e of history) {
    if (entryCampaign(e) !== campaign) continue;
    const ge = e.gateExecution;
    if (!ge) continue;
    for (const [gateId, status] of Object.entries(ge)) {
      if (status === 'done') sticky.add(gateId);
    }
  }

  if (!sticky.size) return { ...next };

  const out: Record<string, GateExecutionStatus> = { ...next };
  for (const gateId of sticky) {
    const cur = out[gateId];
    if (cur === 'fail') continue;
    out[gateId] = 'done';
  }
  return out;
}

/** Replace one gate with current evidence before applying the historical DONE latch. */
export function refreshCurrentGateExecution(
  saved: Record<string, GateExecutionStatus>,
  current: Record<string, GateExecutionStatus>,
  gateId: string,
): Record<string, GateExecutionStatus> {
  if (!Object.prototype.hasOwnProperty.call(current, gateId)) return { ...saved };
  return { ...saved, [gateId]: current[gateId] };
}
