import * as vscode from 'vscode';
import { gatesForCommand } from './gateCommandMap';
import {
  resolveShellRunStatus,
  shellCommandKey,
  shellStatusForGate,
  type ShellRunEvidence,
} from './gateEvidence';
import { gatesForSubagentText } from './subagentAttribution';
import {
  emptyProgressEvidence,
  isReviewPromptSummary,
  isReviewShellCommand,
  parseProgressEvidence,
  type ProgressEvidence,
  type ProgressReviewActivity,
  type ProgressReviewStart,
  type ProgressSubagentRun,
} from './progressParse';
import type { StreamEvent, StreamEventKind, WorkflowId } from './types';

/**
 * Reader for `{sessionDir}/{session_id}.progress.jsonl` written by the
 * `session-progress-emitter.sh` hook. This is the only source that records the
 * actual model slugs (MAIN per turn, SUB per subagent dispatch).
 */

const SESSION_ID_RE = /^[A-Za-z0-9._-]+$/;
/** `auto-smart` etc. are composer selection labels, not resolved model slugs. */
const AUTO_MODEL_RE = /^auto(?:$|[-_])/i;
const DETAIL_KINDS = new Set<string>([
  'prompt',
  'shell',
  'subagent_start',
  'subagent_stop',
  'review_start',
]);
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_DETAIL_EVENTS = 300;
const PROMPT_SUMMARY_MAX = 200;

export type { ProgressEvidence, ProgressReviewActivity, ProgressReviewStart, ProgressSubagentRun };
export { parseProgressEvidence } from './progressParse';

interface CacheEntry {
  mtime: number;
  evidence: ProgressEvidence;
}

interface DetailCacheEntry {
  mtime: number;
  tipGateId: string;
  workflowId: WorkflowId;
  events: StreamEvent[];
}

interface ShellCacheEntry {
  mtime: number;
  runs: ShellRunEvidence[];
}

const cache = new Map<string, CacheEntry>();
const detailCache = new Map<string, DetailCacheEntry>();
const shellCache = new Map<string, ShellCacheEntry>();

function emptyEvidence(): ProgressEvidence {
  return emptyProgressEvidence();
}

function sessionDirSetting(): string {
  return vscode.workspace
    .getConfiguration('workflowProgress')
    .get<string>('sessionDir', '.cursor/.session');
}

function progressLogUri(sessionId: string): vscode.Uri | null {
  if (!SESSION_ID_RE.test(sessionId)) return null;
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return null;
  const rel = sessionDirSetting().split('/').filter(Boolean);
  return vscode.Uri.joinPath(folder.uri, ...rel, `${sessionId}.progress.jsonl`);
}

/** mtime of the session progress log (0 when absent) — used for cache keys. */
export async function progressLogMtime(sessionId: string): Promise<number> {
  const uri = progressLogUri(sessionId);
  if (!uri) return 0;
  try {
    const st = await vscode.workspace.fs.stat(uri);
    return st.mtime;
  } catch {
    return 0;
  }
}

/** Re-export attribution helper for callers / tests. */
export { gatesForSubagentText } from './subagentAttribution';

function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

interface RawEvent {
  at?: string;
  kind?: string;
  summary?: string;
  extra?: Record<string, unknown>;
}

function fmtTsFromAt(at?: string): string {
  const d = at ? new Date(at) : new Date();
  if (Number.isNaN(d.getTime())) {
    return at || '00:00:00';
  }
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function truncateSummary(text: string): string {
  if (text.length <= PROMPT_SUMMARY_MAX) return text;
  return `${text.slice(0, PROMPT_SUMMARY_MAX)}…`;
}

function isFailStatus(status: string): boolean {
  return /^(fail|failed|error|aborted|abort|cancelled|canceled)$/i.test(status.trim());
}

function stepLabel(step: number | null): string {
  return step != null ? `Step ${step}` : '';
}

function makeDetailEvent(opts: {
  kind: StreamEventKind;
  at?: string;
  gateId: string;
  step: number | null;
  prompt: string;
  status: StreamEvent['status'];
  agentRole: 'main' | 'sub';
  agentModel?: string;
  skill?: string;
}): StreamEvent {
  const model = opts.agentModel || undefined;
  return {
    ts: fmtTsFromAt(opts.at),
    step: stepLabel(opts.step),
    gate: opts.gateId,
    skill: opts.skill || '',
    prompt: opts.prompt,
    status: opts.status,
    kind: opts.kind,
    gateId: opts.gateId,
    agentRole: opts.agentRole,
    agentModel: model,
    modelRole: opts.agentRole,
    model,
  };
}

function atSecondKey(at?: string): string {
  if (!at) return '';
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  return d.toISOString().slice(0, 19);
}

function modelFromRaw(obj: RawEvent): string {
  const extra = obj.extra ?? {};
  const kind = asString(obj.kind);
  if (kind === 'subagent_start' || kind === 'subagent_stop') {
    return asString(extra.subagent_model) || asString(extra.model);
  }
  return asString(extra.model);
}

/**
 * Drop Cursor duplicate progress rows (same kind+summary+at, auto + resolved model).
 * Prefer the non-auto model; otherwise keep the first occurrence.
 */
function dedupeProgressRawEvents(events: RawEvent[]): RawEvent[] {
  const best = new Map<string, RawEvent>();
  const order: string[] = [];
  for (const ev of events) {
    const kind = asString(ev.kind);
    const summary = asString(ev.summary);
    const key = `${kind}\0${summary}\0${atSecondKey(ev.at)}`;
    const existing = best.get(key);
    if (!existing) {
      best.set(key, ev);
      order.push(key);
      continue;
    }
    const existingAuto = AUTO_MODEL_RE.test(modelFromRaw(existing));
    const nextAuto = AUTO_MODEL_RE.test(modelFromRaw(ev));
    if (existingAuto && !nextAuto) {
      best.set(key, ev);
    }
  }
  return order.map((k) => best.get(k)!);
}

function collectDetailRawEvents(text: string): RawEvent[] {
  const raw: RawEvent[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: RawEvent;
    try {
      obj = JSON.parse(trimmed) as RawEvent;
    } catch {
      continue;
    }
    if (!DETAIL_KINDS.has(asString(obj.kind))) continue;
    raw.push(obj);
  }
  return raw;
}

function exitCodeFromExtra(extra: Record<string, unknown>): number | undefined {
  const raw = extra.exit_code ?? extra.exitCode ?? extra.status_code;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && /^-?\d+$/.test(raw.trim())) return Number(raw.trim());
  return undefined;
}

function outputTailFromExtra(extra: Record<string, unknown>): string {
  return asString(extra.output_tail) || asString(extra.outputTail);
}

function detailStatusFromShell(
  workflowId: WorkflowId,
  gateId: string,
  command: string,
  exitCode: number | undefined,
  outputTail: string,
): StreamEvent['status'] {
  const coarse = resolveShellRunStatus({ exitCode, outputTail });
  const perGate = shellStatusForGate(workflowId, gateId, {
    command,
    exitCode,
    outputTail,
    status: coarse,
  });
  if (perGate === 'fail') return 'fail';
  if (perGate === 'pass') return 'pass';
  // Ran but inconclusive (no banner / exit_code) — not a green pass.
  return 'active';
}

/** Parse drawer-facing progress events (prompt / shell / subagent_*). */
function parseDetailEvents(
  text: string,
  tipGateId: string,
  workflowId: WorkflowId,
): StreamEvent[] {
  const tip = tipGateId && tipGateId !== '—' ? tipGateId : '';
  const events: StreamEvent[] = [];

  for (const obj of dedupeProgressRawEvents(collectDetailRawEvents(text))) {
    const kind = asString(obj.kind);
    const extra = obj.extra ?? {};
    const fullSummary = asString(obj.summary);
    const summary = truncateSummary(fullSummary || kind);

    if (kind === 'subagent_start' || kind === 'subagent_stop') {
      const model = asString(extra.subagent_model) || asString(extra.model);
      const blob = [asString(extra.task), asString(extra.description), fullSummary].join('\n');
      const { gates, step } = gatesForSubagentText(blob);
      const gateIds = gates.length ? gates : tip ? [tip] : [];
      if (!gateIds.length) continue;

      const stopStatus = asString(extra.status);
      const status: StreamEvent['status'] =
        kind === 'subagent_stop' && isFailStatus(stopStatus) ? 'fail' : 'pass';
      const promptParts = [
        kind === 'subagent_start' ? 'SUB start' : 'SUB stop',
        asString(extra.subagent_type),
        asString(extra.description) || summary,
        kind === 'subagent_stop' && stopStatus ? stopStatus : '',
      ].filter(Boolean);

      for (const gateId of gateIds) {
        events.push(
          makeDetailEvent({
            kind: kind as StreamEventKind,
            at: obj.at,
            gateId,
            step,
            prompt: truncateSummary(promptParts.join(' · ')),
            status,
            agentRole: 'sub',
            agentModel: model || undefined,
            skill: asString(extra.subagent_type) || undefined,
          }),
        );
      }
      continue;
    }

    if (kind === 'shell') {
      const mapped = gatesForCommand(fullSummary);
      const reviewShell = isReviewShellCommand(fullSummary);
      const gateIds = mapped.length
        ? mapped
        : reviewShell
          ? ['review']
          : tip
            ? [tip]
            : [];
      if (!gateIds.length) continue;
      const model = asString(extra.model);
      const exitCode = exitCodeFromExtra(extra);
      const outputTail = outputTailFromExtra(extra);
      for (const gateId of gateIds) {
        events.push(
          makeDetailEvent({
            kind: 'shell',
            at: obj.at,
            gateId,
            step: reviewShell ? 5 : null,
            prompt: summary,
            status: detailStatusFromShell(workflowId, gateId, fullSummary, exitCode, outputTail),
            agentRole: 'main',
            agentModel: model || undefined,
          }),
        );
      }
      continue;
    }

    if (kind === 'review_start') {
      const gateRaw = asString(extra.gate_id).trim();
      const gateId = gateRaw || 'review';
      if (gateId !== 'review') continue;
      const parts = [
        'review_start',
        asString(extra.campaign),
        asString(extra.pr) ? `pr=${asString(extra.pr)}` : '',
        fullSummary,
      ].filter(Boolean);
      events.push(
        makeDetailEvent({
          kind: 'review_start',
          at: obj.at,
          gateId,
          step: 5,
          prompt: truncateSummary(parts.join(' · ')),
          status: 'active',
          agentRole: 'main',
          agentModel: asString(extra.model) || undefined,
        }),
      );
      continue;
    }

    // prompt → review when PR URL / #N is observed; else tip gate
    if (kind === 'prompt') {
      const reviewPrompt = isReviewPromptSummary(fullSummary);
      const gateId = reviewPrompt ? 'review' : tip;
      if (!gateId) continue;
      const model = asString(extra.model);
      events.push(
        makeDetailEvent({
          kind: kind as StreamEventKind,
          at: obj.at,
          gateId,
          step: reviewPrompt ? 5 : null,
          prompt: summary,
          status: 'pass',
          agentRole: 'main',
          agentModel: model || undefined,
        }),
      );
      continue;
    }
    if (!tip) continue;
    const model = asString(extra.model);
    events.push(
      makeDetailEvent({
        kind: kind as StreamEventKind,
        at: obj.at,
        gateId: tip,
        step: null,
        prompt: summary,
        status: 'pass',
        agentRole: 'main',
        agentModel: model || undefined,
      }),
    );
  }

  return events.length > MAX_DETAIL_EVENTS
    ? events.slice(events.length - MAX_DETAIL_EVENTS)
    : events;
}

/** Parse shell runs with exit_code / output_tail for evidence contracts. */
export function parseShellRuns(text: string): ShellRunEvidence[] {
  const runs: ShellRunEvidence[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: RawEvent;
    try {
      obj = JSON.parse(trimmed) as RawEvent;
    } catch {
      continue;
    }
    if (asString(obj.kind) !== 'shell') continue;
    const command = asString(obj.summary);
    if (!command) continue;
    const extra = obj.extra ?? {};
    const exitCode = exitCodeFromExtra(extra);
    const outputTail = outputTailFromExtra(extra);
    const status = resolveShellRunStatus({ exitCode, outputTail });
    runs.push({
      command,
      commandKey: shellCommandKey(command),
      gateIds: gatesForCommand(command),
      at: obj.at,
      exitCode,
      outputTail: outputTail || undefined,
      status,
    });
  }
  return runs;
}

/**
 * Load observed MAIN / SUB models for a session.
 * Never throws — a missing or unreadable log yields empty evidence (static fallback).
 */
export async function loadProgressEvidence(sessionId: string): Promise<ProgressEvidence> {
  try {
    const uri = progressLogUri(sessionId);
    if (!uri) return emptyEvidence();

    const mtime = await progressLogMtime(sessionId);
    if (!mtime) return emptyEvidence();
    const cached = cache.get(sessionId);
    if (cached && cached.mtime === mtime) return cached.evidence;

    const data = await vscode.workspace.fs.readFile(uri);
    if (data.byteLength > MAX_BYTES) return emptyEvidence();
    const evidence = parseProgressEvidence(Buffer.from(data).toString('utf8'));
    cache.set(sessionId, { mtime, evidence });
    return evidence;
  } catch {
    return emptyEvidence();
  }
}

/**
 * Load shell runs (exit_code + output_tail) for evidence contracts.
 * Never throws — missing log yields [].
 */
export async function loadShellRuns(sessionId: string): Promise<ShellRunEvidence[]> {
  try {
    const uri = progressLogUri(sessionId);
    if (!uri) return [];

    const mtime = await progressLogMtime(sessionId);
    if (!mtime) return [];
    const cached = shellCache.get(sessionId);
    if (cached && cached.mtime === mtime) return cached.runs;

    const data = await vscode.workspace.fs.readFile(uri);
    if (data.byteLength > MAX_BYTES) return [];
    const runs = parseShellRuns(Buffer.from(data).toString('utf8'));
    shellCache.set(sessionId, { mtime, runs });
    return runs;
  } catch {
    return [];
  }
}

/**
 * Load fine-grained progress events for the gate-log drawer.
 * Shell events fan out via gatesForCommand; prompt / ungated subagents use tip.
 * Shell status is pass|fail|active from banners / exit_code (never always-pass).
 * Never throws — missing log yields [].
 */
export async function loadDetailEvents(
  sessionId: string,
  tipGateId?: string | null,
  workflowId: WorkflowId = 'orchestrator',
): Promise<StreamEvent[]> {
  try {
    const tip = tipGateId ?? '';
    const uri = progressLogUri(sessionId);
    if (!uri) return [];

    const mtime = await progressLogMtime(sessionId);
    if (!mtime) return [];
    const cached = detailCache.get(sessionId);
    if (
      cached &&
      cached.mtime === mtime &&
      cached.tipGateId === tip &&
      cached.workflowId === workflowId
    ) {
      return cached.events;
    }

    const data = await vscode.workspace.fs.readFile(uri);
    if (data.byteLength > MAX_BYTES) return [];
    const events = parseDetailEvents(Buffer.from(data).toString('utf8'), tip, workflowId);
    detailCache.set(sessionId, { mtime, tipGateId: tip, workflowId, events });
    return events;
  } catch {
    return [];
  }
}

export function clearProgressCache(): void {
  cache.clear();
  detailCache.clear();
  shellCache.clear();
}

export type { ShellRunEvidence };
