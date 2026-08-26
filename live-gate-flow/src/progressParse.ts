/**
 * vscode-free parser for `{session_id}.progress.jsonl`.
 * Collects MAIN/SUB model evidence, review_start, and review activity.
 */

import { gatesForSubagentText } from './subagentAttribution';

/** `auto-smart` etc. are composer selection labels, not resolved model slugs. */
const AUTO_MODEL_RE = /^auto(?:$|[-_])/i;
const MAIN_PRECISE_KINDS = new Set(['thought', 'response', 'prompt']);

const PR_URL_RE = /https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+/i;
const PR_HASH_RE = /(?:^|[^\w/])#\d+\b/;
const REVIEW_SHELL_LEAD_RE = /(?:^|\/)bin\/github-pr-(?:reviews|comment|reply)-safe$/;

export interface ProgressSubagentRun {
  /** Cursor subagent id; matches the transcript basename when available. */
  id?: string;
  gateIds: string[];
  step: number | null;
  model: string;
  subagentType?: string;
  description?: string;
  at?: string;
  /** True after a matching subagent_stop was observed. */
  stopped?: boolean;
  status?: string;
  durationMs?: number;
}

export interface ProgressReviewStart {
  at?: string;
  gateId: string;
  campaign?: string;
  pr?: string;
}

export interface ProgressReviewActivity {
  at?: string;
  kind: 'prompt' | 'shell';
  summary?: string;
  campaign?: string;
}

export interface ProgressEvidence {
  /** Resolved MAIN slug (`auto-*` labels excluded). */
  mainModel?: string;
  /** Kind of the event the resolved slug came from (`thought` / `shell` …). */
  mainKind?: string;
  mainAt?: string;
  /** Composer selection label, e.g. `auto-smart`. */
  mainSelection?: string;
  subagents: ProgressSubagentRun[];
  /** Observed review-start events (gate_id=review or unspecified). */
  reviewStarts: ProgressReviewStart[];
  /** Observed PR-review activity (prompt URL / github-pr-*-safe shell). */
  reviewActivity: ProgressReviewActivity[];
}

interface ModelHit {
  model: string;
  kind: string;
  at?: string;
}

interface RawEvent {
  at?: string;
  kind?: string;
  summary?: string;
  extra?: Record<string, unknown>;
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function campaignFromExtra(extra: Record<string, unknown>): string | undefined {
  const campaign = asString(extra.campaign).trim();
  return campaign || undefined;
}

/** Strip quoted spans so heredoc / arg mentions do not match. */
export function stripQuotedSpans(text: string): string {
  return text.replace(/'[^']*'|"[^"]*"/g, (m) => ' '.repeat(m.length));
}

function leadingTokens(cmd: string): string[] {
  const unquoted = stripQuotedSpans(cmd);
  const tokens: string[] = [];
  for (const seg of unquoted.split(/\s*(?:&&|\|\||[;|])\s*/)) {
    const lead = seg.trim().split(/\s+/).filter(Boolean)[0];
    if (lead) tokens.push(lead);
  }
  return tokens;
}

/** Unquoted prompt summary is a GitHub PR URL or `#123` form. */
export function isReviewPromptSummary(summary: string): boolean {
  if (!summary) return false;
  const unquoted = stripQuotedSpans(summary);
  return PR_URL_RE.test(unquoted) || PR_HASH_RE.test(unquoted);
}

/** Command leading token is `bin/github-pr-(reviews|comment|reply)-safe`. */
export function isReviewShellCommand(cmd: string): boolean {
  if (!cmd) return false;
  return leadingTokens(cmd).some((lead) => REVIEW_SHELL_LEAD_RE.test(lead));
}

export function emptyProgressEvidence(): ProgressEvidence {
  return { subagents: [], reviewStarts: [], reviewActivity: [] };
}

/**
 * Parse progress.jsonl text into model / subagent / review evidence.
 * `review_start` and review activity are collected before MAIN model gating
 * so missing `extra.model` does not drop the event.
 */
export function parseProgressEvidence(text: string): ProgressEvidence {
  const evidence = emptyProgressEvidence();
  let precise: ModelHit | undefined;
  let coarse: ModelHit | undefined;
  let selection: string | undefined;
  const byId = new Map<string, ProgressSubagentRun>();

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: RawEvent;
    try {
      obj = JSON.parse(trimmed) as RawEvent;
    } catch {
      continue;
    }
    const kind = asString(obj.kind);
    if (!kind) continue;
    const extra = obj.extra ?? {};
    const summary = asString(obj.summary);

    // Collect before model gating — review_start may omit extra.model.
    if (kind === 'review_start') {
      const gateRaw = asString(extra.gate_id).trim();
      const gateId = gateRaw || 'review';
      if (gateId !== 'review') continue;
      const campaign = campaignFromExtra(extra);
      const pr = asString(extra.pr).trim() || undefined;
      evidence.reviewStarts.push({
        at: obj.at,
        gateId,
        campaign,
        pr,
      });
      continue;
    }

    if (kind === 'prompt' && isReviewPromptSummary(summary)) {
      evidence.reviewActivity.push({
        at: obj.at,
        kind: 'prompt',
        summary,
        campaign: campaignFromExtra(extra),
      });
    } else if (kind === 'shell' && isReviewShellCommand(summary)) {
      evidence.reviewActivity.push({
        at: obj.at,
        kind: 'shell',
        summary,
        campaign: campaignFromExtra(extra),
      });
    }

    if (kind === 'subagent_start' || kind === 'subagent_stop') {
      const model = asString(extra.subagent_model) || asString(extra.model);
      const id = asString(extra.subagent_id);
      const existing = id ? byId.get(id) : undefined;
      // `subagent_stop` usually omits the model fields; it must still close a
      // known run, or work gates (impl3 / test4) never reach a success stop.
      if (!existing && !model) continue;
      const blob = [asString(extra.task), asString(extra.description), asString(obj.summary)].join(
        '\n',
      );
      const { gates, step } = gatesForSubagentText(blob);
      const run: ProgressSubagentRun = existing ?? {
        id: id || undefined,
        gateIds: gates,
        step,
        model,
        subagentType: asString(extra.subagent_type) || undefined,
        description: asString(extra.description) || undefined,
        at: obj.at,
      };
      if (!existing) {
        if (id) byId.set(id, run);
        evidence.subagents.push(run);
      } else if (gates.length && !existing.gateIds.length) {
        existing.gateIds = gates;
        existing.step = step;
      }
      if (kind === 'subagent_stop') {
        run.stopped = true;
        run.status = asString(extra.status) || run.status;
        run.durationMs = asNumber(extra.duration_ms) ?? run.durationMs;
      }
      continue;
    }

    // MAIN candidates. `subagent_*` kinds above carry the SUB model in `extra.model`.
    const model = asString(extra.model);
    if (!model) continue;
    if (kind === 'prompt') selection = model;
    if (AUTO_MODEL_RE.test(model)) continue;
    const hit: ModelHit = { model, kind, at: obj.at };
    if (MAIN_PRECISE_KINDS.has(kind)) precise = hit;
    else if (kind === 'shell') coarse = hit;
  }

  const main = precise ?? coarse;
  if (main) {
    evidence.mainModel = main.model;
    evidence.mainKind = main.kind;
    evidence.mainAt = main.at;
  } else if (selection) {
    evidence.mainModel = selection;
    evidence.mainKind = 'prompt';
  }
  evidence.mainSelection = selection;
  return evidence;
}
