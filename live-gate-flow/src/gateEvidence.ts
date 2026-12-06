/**
 * Evaluate gate evidence contracts against observed artifacts / shell / tracker / report.
 */

import {
  evidenceRuleFor,
  shellCommandKey,
  type ArtifactFmSpec,
  type EvidenceRule,
  type ReportChecksSpec,
  type ShellBannerSpec,
  type ShellCommandKey,
  type StopFieldSpec,
  type SubagentRunSpec,
  type TrackerTextSpec,
} from './gateEvidenceContract';
import { isSubagentFailStatus, isSubagentSuccessStop } from './subagentAttribution';
import type { ProgressReviewStart } from './progressParse';
import type { GateExecutionStatus, WorkflowId } from './types';

export type EvidenceVerdict = 'pass' | 'fail' | 'none';

export type EvidenceSourceKind =
  | 'artifact'
  | 'shell'
  | 'report'
  | 'tracker'
  | 'stop'
  | 'move'
  | 'manual'
  | 'progress'
  | 'composite'
  | 'subagent';

/** One leaf (or composite) evaluation branch with an explicit reason. */
export interface EvidenceTrace {
  verdict: EvidenceVerdict;
  source: EvidenceSourceKind;
  ref?: string;
  requirement: string;
  reason: string;
  at?: string;
}

export interface ArtifactFrontMatter {
  basename: string;
  fm: Record<string, string>;
  mtime?: number;
}

export interface ShellRunEvidence {
  command: string;
  commandKey: ShellCommandKey | null;
  gateIds: string[];
  at?: string;
  exitCode?: number;
  outputTail?: string;
  /** Coarse status from banners / exit_code (gate-agnostic). */
  status: 'pass' | 'fail' | 'unknown';
}

/** Subagent run observed in progress.jsonl (work-gate contracts). */
export interface EvidenceSubagentRun {
  id?: string;
  gateIds: string[];
  step?: number | null;
  model?: string;
  description?: string;
  at?: string;
  /** True after subagent_stop was seen for this id. */
  stopped?: boolean;
  status?: string;
  durationMs?: number;
}

export interface EvidenceContext {
  workflowId: WorkflowId;
  campaignSlug: string;
  artifacts: ArtifactFrontMatter[];
  shellRuns: ShellRunEvidence[];
  reportText?: string;
  trackerText?: string;
  hasArchivedReport?: boolean;
  po2Approved?: boolean;
  step1Acked?: boolean;
  /** From step1-depth-triage front matter when present. */
  analysisDepth?: string;
  /** Subagent start/stop runs for subagentRun contracts. */
  subagentRuns?: EvidenceSubagentRun[];
  /** Campaign-filtered review_start events for the wait5 boundary contract. */
  reviewStarts?: ProgressReviewStart[];
}

function asLower(value: string | undefined): string {
  return (value ?? '').trim().toLowerCase();
}

function truthyAck(value: string | undefined): boolean {
  if (!value) return false;
  return /^(true|yes|y|1|acked|done|complete|acknowledged)$/i.test(value.trim());
}

function isEmptyBlocking(value: string | undefined): boolean {
  if (value == null) return false;
  const v = value.trim();
  if (v === '' || v === '[]' || v === 'null' || v === '~') return true;
  // YAML inline empty list variants
  if (/^\[\s*\]$/.test(v)) return true;
  return false;
}

const REQUIREMENTS_DIGEST_RE = /^[0-9a-f]{64}$/i;

/**
 * Step① complete digest contract.
 * `requirements_ack` is optional legacy: when present it must be acknowledged
 * and equal `requirements_digest`. A digest-only envelope is ready.
 */
export function isRequirementsDigestReady(fm: Record<string, string>): boolean {
  const digest = (fm.requirements_digest ?? '').trim();
  if (!REQUIREMENTS_DIGEST_RE.test(digest)) return false;
  const status = (fm['requirements_ack.status'] ?? '').trim();
  const ackDigest = (fm['requirements_ack.digest'] ?? '').trim();
  const scalar = (fm.requirements_ack ?? '').trim();
  if (status === '' && ackDigest === '' && scalar === '') return true;
  if (status.toLowerCase() !== 'acknowledged') return false;
  if (!REQUIREMENTS_DIGEST_RE.test(ackDigest)) return false;
  return ackDigest.toLowerCase() === digest.toLowerCase();
}

/** Artifact-only Step① exit (no later-step bypass). */
export function isStep1ExitReady(fm: Record<string, string>): boolean {
  if ((fm.status ?? '').toLowerCase() !== 'complete') return false;
  for (const key of [
    'gate_result',
    'requirement_gate',
    'spec_consistency_gate',
    'feasibility_gate',
  ]) {
    if ((fm[key] ?? '').toUpperCase() !== 'PASS') return false;
  }
  if ((fm.acceptance_criteria_status ?? '').toLowerCase() !== 'complete') return false;
  if (!isEmptyBlocking(fm.blocking_open_issues)) return false;
  return isRequirementsDigestReady(fm);
}

/** Incomplete exit that is waiting on the user (missing answers), not on digest alone. */
export function step1ExitNeedsUser(fm: Record<string, string>): boolean {
  if (isStep1ExitReady(fm)) return false;
  if ((fm.gate_result ?? '').toUpperCase() === 'INCOMPLETE') return true;
  const blocking = (fm.blocking_open_issues ?? '').trim();
  if (!blocking) return false;
  return !isEmptyBlocking(blocking);
}

/** Coarse shell pass/fail from output_tail + exit_code (drawer / stream). */
export function resolveShellRunStatus(opts: {
  exitCode?: number;
  outputTail?: string;
}): 'pass' | 'fail' | 'unknown' {
  const out = opts.outputTail ?? '';
  if (
    /\[FAIL\]/.test(out) ||
    /gate:\s*FAIL/i.test(out) ||
    /gate:\s*FATAL/i.test(out) ||
    /^FAIL:/m.test(out)
  ) {
    return 'fail';
  }
  if (typeof opts.exitCode === 'number' && opts.exitCode !== 0) {
    return 'fail';
  }
  if (/\[PASS\]/.test(out) || /gate:\s*PASS/i.test(out) || /^PASS:/m.test(out)) {
    return 'pass';
  }
  // quality-gate verify/gen: banner only + exit 0
  if (typeof opts.exitCode === 'number' && opts.exitCode === 0) {
    return 'pass';
  }
  return 'unknown';
}

function matchingShellRuns(
  ctx: EvidenceContext,
  command: ShellCommandKey,
): ShellRunEvidence[] {
  return ctx.shellRuns.filter((r) => r.commandKey === command);
}

function hasPassCode(output: string, code: string): boolean {
  const re = new RegExp(`\\[PASS\\][^\\n]*\\(${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`);
  return re.test(output);
}

function hasFailCode(output: string, code: string): boolean {
  const re = new RegExp(`\\[FAIL\\][^\\n]*\\(${code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\)`);
  return re.test(output);
}

function expectedArtifactBasename(ctx: EvidenceContext, suffix: string): string {
  return ctx.campaignSlug ? `${ctx.campaignSlug}--${suffix}` : `--${suffix}`;
}

function describeArtifactRequirement(spec: ArtifactFmSpec): string {
  const parts: string[] = [`suffix=${spec.suffix}`];
  if (spec.requireStatus) parts.push(`status=${spec.requireStatus}`);
  if (spec.requireEq) {
    for (const [k, v] of Object.entries(spec.requireEq)) parts.push(`${k}=${v}`);
  }
  if (spec.requireOneOf) {
    for (const [k, vs] of Object.entries(spec.requireOneOf)) {
      parts.push(`${k}∈{${vs.join('|')}}`);
    }
  }
  if (spec.requireMatch) {
    for (const [k, p] of Object.entries(spec.requireMatch)) parts.push(`${k}~/${p}/`);
  }
  if (spec.requireKeys?.length) parts.push(`keys=${spec.requireKeys.join(',')}`);
  if (spec.requireEmptyBlocking) parts.push('blocking_open_issues=[]');
  if (spec.requireDigest) parts.push('requirements_digest');
  if (spec.requireYamlInt) {
    for (const [k, v] of Object.entries(spec.requireYamlInt)) parts.push(`${k}:int=${v}`);
  }
  if (spec.requireExactKeys?.length) parts.push(`exact=${spec.requireExactKeys.join(',')}`);
  if (spec.requireAck) parts.push('requirements_ack');
  return parts.join(', ');
}

function mtimeIso(mtime?: number): string | undefined {
  if (mtime == null || !Number.isFinite(mtime) || mtime <= 0) return undefined;
  return new Date(mtime).toISOString();
}

function findArtifact(
  ctx: EvidenceContext,
  suffix: string,
): ArtifactFrontMatter | undefined {
  if (!ctx.campaignSlug) return undefined;
  const exact = `${ctx.campaignSlug}--${suffix}`;
  return ctx.artifacts.find((a) => a.basename === exact);
}

function explainArtifactFm(spec: ArtifactFmSpec, ctx: EvidenceContext): EvidenceTrace {
  const requirement = describeArtifactRequirement(spec);
  const expected = expectedArtifactBasename(ctx, spec.suffix);
  const art = findArtifact(ctx, spec.suffix);
  if (!art) {
    return {
      verdict: 'none',
      source: 'artifact',
      ref: expected,
      requirement,
      reason: `未達 — 期待ファイル未検出: ${expected}`,
    };
  }

  const fm = art.fm;
  const matched: string[] = [];
  const failed: string[] = [];
  const at = mtimeIso(art.mtime);

  if (spec.requireStatus) {
    const actual = fm.status ?? '';
    if (asLower(actual) !== asLower(spec.requireStatus)) {
      failed.push(`status=${actual || '(empty)'} (want ${spec.requireStatus})`);
    } else {
      matched.push(`status=${actual}`);
    }
  }
  if (spec.requireEq) {
    for (const [k, expectedVal] of Object.entries(spec.requireEq)) {
      const actual = fm[k] ?? '';
      if (asLower(actual) !== asLower(expectedVal)) {
        failed.push(`${k}=${actual || '(empty)'} (want ${expectedVal})`);
      } else {
        matched.push(`${k}=${actual}`);
      }
    }
  }
  if (spec.requireOneOf) {
    for (const [k, allowed] of Object.entries(spec.requireOneOf)) {
      const actual = fm[k] ?? '';
      const v = asLower(actual);
      if (!allowed.some((a) => asLower(a) === v)) {
        failed.push(`${k}=${actual || '(empty)'} (want one of ${allowed.join('|')})`);
      } else {
        matched.push(`${k}=${actual}`);
      }
    }
  }
  if (spec.requireMatch) {
    for (const [k, pattern] of Object.entries(spec.requireMatch)) {
      const actual = fm[k] ?? '';
      if (!new RegExp(pattern, 'i').test(actual)) {
        failed.push(`${k}=${actual || '(empty)'} !~ /${pattern}/i`);
      } else {
        matched.push(`${k}~/${pattern}/`);
      }
    }
  }
  if (spec.requireKeys) {
    for (const k of spec.requireKeys) {
      if (!(fm[k] ?? '').trim()) {
        failed.push(`${k} missing`);
      } else {
        matched.push(`${k}=${fm[k]}`);
      }
    }
  }
  if (spec.requireEmptyBlocking) {
    if (!isEmptyBlocking(fm.blocking_open_issues)) {
      failed.push(`blocking_open_issues=${fm.blocking_open_issues || '(empty)'}`);
    } else {
      matched.push('blocking_open_issues=[]');
    }
  }
  if (spec.requireDigest) {
    if (ctx.step1Acked || isRequirementsDigestReady(fm)) {
      matched.push('requirements_digest');
    } else {
      failed.push('requirements_digest missing or legacy requirements_ack mismatch');
    }
  }
  if (spec.requireYamlInt) {
    for (const [k, expected] of Object.entries(spec.requireYamlInt)) {
      const actual = fm[k] ?? '';
      const yaml = fm[`${k}.__yaml`] ?? '';
      if (actual !== String(expected) || yaml !== 'int') {
        failed.push(`${k}=${actual || '(empty)'} yaml=${yaml || '(none)'} (want int ${expected})`);
      } else {
        matched.push(`${k}:int=${actual}`);
      }
    }
  }
  if (spec.requireExactKeys?.length) {
    const parents = new Set(
      spec.requireExactKeys
        .map((k) => k.slice(0, k.lastIndexOf('.')))
        .filter((p) => p.length > 0),
    );
    const actual = Object.keys(fm)
      .filter((k) => !k.endsWith('.__yaml'))
      .filter((k) => [...parents].some((p) => k.startsWith(`${p}.`)))
      .sort();
    const want = [...spec.requireExactKeys].sort();
    if (actual.join('\0') !== want.join('\0')) {
      failed.push(`exact keys want ${want.join(',')} got ${actual.join(',') || '(none)'}`);
    } else {
      matched.push(`exact=${want.join(',')}`);
    }
  }
  if (spec.requireAck) {
    const acked =
      truthyAck(fm.requirements_ack) ||
      truthyAck(fm.requirementsAck) ||
      truthyAck(fm['requirements_ack.status']) ||
      !!ctx.step1Acked;
    if (!acked) {
      failed.push('requirements_ack not acknowledged');
    } else {
      matched.push('requirements_ack');
    }
  }

  if (failed.length) {
    return {
      verdict: 'none',
      source: 'artifact',
      ref: art.basename,
      requirement,
      reason: `未達 — ${art.basename}: ${failed.join('; ')}`,
      at,
    };
  }

  const keys = matched.length ? matched.join(', ') : 'requirements met';
  return {
    verdict: 'pass',
    source: 'artifact',
    ref: art.basename,
    requirement,
    reason: `${art.basename} — ${keys}`,
    at,
  };
}

function describeShellRequirement(spec: ShellBannerSpec): string {
  const parts: string[] = [`command=${spec.command}`];
  if (spec.requirePassCodes?.length) {
    parts.push(`PASS codes=${spec.requirePassCodes.join(',')}`);
  }
  if (spec.passBanner) parts.push(`passBanner=${spec.passBanner}`);
  if (spec.failBanner) parts.push(`failBanner=${spec.failBanner}`);
  if (spec.failCodes?.length) parts.push(`FAIL codes=${spec.failCodes.join(',')}`);
  if (spec.exitZeroPass) parts.push('exitZeroPass');
  return parts.join(', ');
}

function explainShellBanner(spec: ShellBannerSpec, ctx: EvidenceContext): EvidenceTrace {
  const requirement = describeShellRequirement(spec);
  const runs = matchingShellRuns(ctx, spec.command);
  if (!runs.length) {
    return {
      verdict: 'none',
      source: 'shell',
      ref: spec.command,
      requirement,
      reason: `未達 — ${spec.command} 実行 0 回`,
    };
  }

  let sawPass = false;
  let sawFail = false;
  let passRun: ShellRunEvidence | undefined;
  let failRun: ShellRunEvidence | undefined;
  const notes: string[] = [];

  // When passBanner/failBanner are the contract, prefer banner evidence over
  // wrapper exit/status (e.g. step4 may exit≠0 after verify succeeded).
  const bannerDriven = !!(spec.passBanner || spec.failBanner);

  for (const run of runs) {
    const out = run.outputTail ?? '';
    const exitNote =
      typeof run.exitCode === 'number' ? `exit_code=${run.exitCode}` : 'exit_code=(none)';

    if (spec.failBanner && out.includes(spec.failBanner)) {
      sawFail = true;
      failRun = failRun ?? run;
      notes.push(`FAIL banner (${exitNote})`);
      continue;
    }
    if (spec.failCodes?.some((c) => hasFailCode(out, c))) {
      sawFail = true;
      failRun = failRun ?? run;
      const hit = spec.failCodes.filter((c) => hasFailCode(out, c));
      notes.push(`FAIL codes=${hit.join(',')} (${exitNote})`);
      continue;
    }
    if (!bannerDriven && typeof run.exitCode === 'number' && run.exitCode !== 0) {
      sawFail = true;
      failRun = failRun ?? run;
      notes.push(exitNote);
      continue;
    }
    if (!bannerDriven && run.status === 'fail') {
      sawFail = true;
      failRun = failRun ?? run;
      notes.push(`status=fail (${exitNote})`);
      continue;
    }

    let pass = false;
    let how = '';
    if (spec.requirePassCodes?.length) {
      pass = spec.requirePassCodes.every((c) => hasPassCode(out, c));
      how = `PASS codes=${spec.requirePassCodes.join(',')}`;
    } else if (spec.passBanner) {
      pass = out.includes(spec.passBanner);
      how = `passBanner`;
    } else if (spec.exitZeroPass) {
      pass = run.exitCode === 0;
      how = 'exit_code=0';
    } else {
      pass = run.status === 'pass';
      how = `status=${run.status}`;
    }

    if (pass) {
      sawPass = true;
      passRun = passRun ?? run;
      notes.push(`${how} (${exitNote})`);
    } else if (bannerDriven && typeof run.exitCode === 'number' && run.exitCode !== 0) {
      sawFail = true;
      failRun = failRun ?? run;
      notes.push(exitNote);
    } else if (bannerDriven && run.status === 'fail') {
      sawFail = true;
      failRun = failRun ?? run;
      notes.push(`status=fail (${exitNote})`);
    } else {
      notes.push(`inconclusive (${exitNote})`);
    }
  }

  const runSummary = `実行 ${runs.length} 回`;
  if (sawFail && !sawPass) {
    return {
      verdict: 'fail',
      source: 'shell',
      ref: failRun?.command || spec.command,
      requirement,
      reason: `FAIL — ${spec.command}: ${runSummary}; ${notes.join('; ')}`,
      at: failRun?.at,
    };
  }
  if (sawPass) {
    return {
      verdict: 'pass',
      source: 'shell',
      ref: passRun?.command || spec.command,
      requirement,
      reason: `PASS — ${spec.command}: ${runSummary}; ${notes.join('; ')}`,
      at: passRun?.at,
    };
  }
  if (sawFail) {
    return {
      verdict: 'fail',
      source: 'shell',
      ref: failRun?.command || spec.command,
      requirement,
      reason: `FAIL — ${spec.command}: ${runSummary}; ${notes.join('; ')}`,
      at: failRun?.at,
    };
  }
  return {
    verdict: 'none',
    source: 'shell',
    ref: spec.command,
    requirement,
    reason: `未達 — ${spec.command}: ${runSummary}; ${notes.join('; ') || 'バナー/コード未一致'}`,
    at: runs[runs.length - 1]?.at,
  };
}

function sectionHas(text: string, heading: string): boolean {
  return text.includes(heading);
}

function explainTracker(spec: TrackerTextSpec, ctx: EvidenceContext): EvidenceTrace {
  const parts: string[] = [];
  if (spec.requireHeadings?.length) parts.push(`headings=${spec.requireHeadings.join(',')}`);
  if (spec.reviewApproval) parts.push('reviewApproval');
  if (spec.poApproval) parts.push('poApproval');
  const requirement = parts.join(', ') || 'trackerText';
  const text = ctx.trackerText ?? '';
  if (!text.trim()) {
    return {
      verdict: 'none',
      source: 'tracker',
      requirement,
      reason: '未達 — tracker 未検出または空',
    };
  }

  const missing: string[] = [];
  if (spec.requireHeadings?.length) {
    for (const h of spec.requireHeadings) {
      if (!sectionHas(text, h)) missing.push(`heading:${h}`);
    }
  }

  if (spec.reviewApproval) {
    const m = /##\s*レビュー完了承認\s*\n([\s\S]*?)(?=\n##\s|\s*$)/.exec(text);
    const block = m?.[1] ?? '';
    if (!block.includes('承認取得済み')) missing.push('レビュー完了承認:承認取得済み');
    if (/未対応|保留/.test(block)) missing.push('レビュー完了承認:未対応/保留');
  }

  if (spec.poApproval) {
    // Mirror evalTracker: phrase near 完了承認 / PO, then review block, else bare 承認取得済み.
    if (!/承認取得済み|PO\s*承認|完了承認/.test(text)) {
      missing.push('PO承認フレーズ');
    } else if (/##\s*レビュー完了承認/.test(text)) {
      const m = /##\s*レビュー完了承認\s*\n([\s\S]*?)(?=\n##\s|\s*$)/.exec(text);
      const block = m?.[1] ?? '';
      if (block.includes('承認取得済み') && !/未対応|保留/.test(block)) {
        // approved via review block — ok
      } else if (!/承認取得済み/.test(text)) {
        missing.push('承認取得済み');
      }
    } else if (!/承認取得済み/.test(text)) {
      missing.push('承認取得済み');
    }
  }

  if (missing.length) {
    return {
      verdict: 'none',
      source: 'tracker',
      requirement,
      reason: `未達 — 欠落: ${missing.join('; ')}`,
    };
  }
  return {
    verdict: 'pass',
    source: 'tracker',
    requirement,
    reason: `PASS — tracker 要件充足 (${requirement})`,
  };
}

function hasCheckedItem(text: string, label: string): boolean {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`-\\s*\\[[xX]\\]\\s*${escaped}`);
  return re.test(text);
}

function explainReportChecks(spec: ReportChecksSpec, ctx: EvidenceContext): EvidenceTrace {
  const parts: string[] = [];
  if (spec.requireSections?.length) parts.push(`sections=${spec.requireSections.length}`);
  if (spec.requireChecked?.length) parts.push(`checked=${spec.requireChecked.join(',')}`);
  const requirement = parts.join(', ') || 'reportChecks';
  const text = ctx.reportText ?? '';
  if (!text.trim()) {
    return {
      verdict: 'none',
      source: 'report',
      requirement,
      reason: '未達 — report 未検出または空',
    };
  }

  const missing: string[] = [];
  if (spec.requireSections?.length) {
    for (const s of spec.requireSections) {
      if (!sectionHas(text, s)) missing.push(`section:${s}`);
    }
  }
  if (spec.requireChecked?.length) {
    for (const c of spec.requireChecked) {
      if (!hasCheckedItem(text, c)) missing.push(`check:${c}`);
    }
  }

  if (missing.length) {
    return {
      verdict: 'none',
      source: 'report',
      requirement,
      reason: `未達 — 欠落: ${missing.join('; ')}`,
    };
  }
  return {
    verdict: 'pass',
    source: 'report',
    requirement,
    reason: `PASS — report 要件充足 (${requirement})`,
  };
}

function explainStopField(spec: StopFieldSpec, ctx: EvidenceContext): EvidenceTrace {
  if (spec.po2Approval) {
    const requirement = 'po2Approval (implementation_approval.status=approved)';
    if (ctx.po2Approved) {
      return {
        verdict: 'pass',
        source: 'stop',
        requirement,
        reason: 'PASS — PO2 承認あり',
      };
    }
    return {
      verdict: 'none',
      source: 'stop',
      requirement,
      reason: '未達 — PO2 承認なし',
    };
  }
  if (spec.po5Approval) {
    return explainTracker({ class: 'trackerText', poApproval: true }, ctx);
  }
  return {
    verdict: 'none',
    source: 'stop',
    requirement: 'stopField',
    reason: '未達 — 承認条件未定義',
  };
}

function explainMove(ctx: EvidenceContext): EvidenceTrace {
  const requirement = 'archives にレポート移動済み';
  if (ctx.hasArchivedReport) {
    return {
      verdict: 'pass',
      source: 'move',
      requirement,
      reason: 'PASS — archives にレポートあり',
    };
  }
  return {
    verdict: 'none',
    source: 'move',
    requirement,
    reason: '未達 — archives にレポートなし',
  };
}

function explainSubagentRun(spec: SubagentRunSpec, ctx: EvidenceContext): EvidenceTrace {
  const need = spec.requireCount ?? 1;
  const requirement = `subagentRun gate=${spec.gateId} count≥${need}${
    spec.requireDeepAnalysis ? ' (deep only)' : ''
  }`;

  if (spec.requireDeepAnalysis) {
    const depth = (ctx.analysisDepth ?? '').trim().toLowerCase();
    if (depth !== 'deep') {
      return {
        verdict: 'none',
        source: 'subagent',
        ref: spec.gateId,
        requirement,
        reason: `対象外 — analysis_depth=${ctx.analysisDepth || '(unset)'}（deep 経路のみ）`,
      };
    }
  }

  const runs = (ctx.subagentRuns ?? []).filter((r) => r.gateIds.includes(spec.gateId));
  if (!runs.length) {
    return {
      verdict: 'none',
      source: 'subagent',
      ref: spec.gateId,
      requirement,
      reason: `未達 — ${spec.gateId} Subagent 実行 0 件`,
    };
  }

  const failed = runs.filter((r) => r.stopped && isSubagentFailStatus(r.status));
  const succeeded = runs.filter((r) =>
    isSubagentSuccessStop({ stopped: r.stopped, status: r.status }),
  );
  const active = runs.filter((r) => !r.stopped);

  if (failed.length) {
    const st = failed.map((r) => r.status || 'fail').join(',');
    return {
      verdict: 'fail',
      source: 'subagent',
      ref: failed[0].id || spec.gateId,
      requirement,
      reason: `FAIL — ${spec.gateId}: stop 失敗 (${st}); 成功 ${succeeded.length}/${need}`,
      at: failed[0].at,
    };
  }

  if (succeeded.length >= need) {
    return {
      verdict: 'pass',
      source: 'subagent',
      ref: succeeded[0].id || spec.gateId,
      requirement,
      reason: `PASS — ${spec.gateId}: Subagent 成功完了 ${succeeded.length}/${need}`,
      at: succeeded[succeeded.length - 1]?.at,
    };
  }

  if (active.length) {
    return {
      verdict: 'none',
      source: 'subagent',
      ref: active[0].id || spec.gateId,
      requirement,
      reason: `未達 — ${spec.gateId}: 実行中 ${active.length} / 成功 ${succeeded.length}/${need}`,
      at: active[0].at,
    };
  }

  return {
    verdict: 'none',
    source: 'subagent',
    ref: spec.gateId,
    requirement,
    reason: `未達 — ${spec.gateId}: 成功 ${succeeded.length}/${need}`,
  };
}

function explainNeverAuto(): EvidenceTrace {
  return {
    verdict: 'none',
    source: 'manual',
    requirement: 'neverAuto',
    reason: '未達 — 自動判定なし（手動ゲート）',
  };
}

/** `review_start` proves the Step④→⑤ review GO boundary, not review completion. */
export function explainReviewStart(ctx: EvidenceContext): EvidenceTrace {
  const starts = ctx.reviewStarts ?? [];
  const latest = starts[starts.length - 1];
  if (starts.length > 0) {
    return {
      verdict: 'pass',
      source: 'progress',
      ref: 'review_start',
      requirement: 'review_start',
      reason: `PASS — review_start 検出 (${starts.length} 件)`,
      at: latest?.at,
    };
  }
  return {
    verdict: 'none',
    source: 'progress',
    ref: 'review_start',
    requirement: 'review_start',
    reason: '未達 — campaign-scoped review_start 未検出',
  };
}

function sortPassFirst(traces: EvidenceTrace[]): EvidenceTrace[] {
  return [...traces].sort((a, b) => {
    const rank = (v: EvidenceVerdict) => (v === 'pass' ? 0 : v === 'fail' ? 1 : 2);
    return rank(a.verdict) - rank(b.verdict);
  });
}

type AtomResult = { verdict: EvidenceVerdict; traces: EvidenceTrace[] };

/** Aggregate child verdicts only — never flatten descendant leaf traces into the decision. */
function combineVerdicts(
  verdicts: EvidenceVerdict[],
  mode: 'anyOf' | 'allOf',
): EvidenceVerdict {
  if (mode === 'anyOf') {
    if (verdicts.some((v) => v === 'pass')) return 'pass';
    if (verdicts.some((v) => v === 'fail')) return 'fail';
    return 'none';
  }
  if (verdicts.some((v) => v === 'fail')) return 'fail';
  if (verdicts.some((v) => v === 'none')) return 'none';
  return verdicts.length ? 'pass' : 'none';
}

function leafResult(trace: EvidenceTrace): AtomResult {
  return { verdict: trace.verdict, traces: [trace] };
}

function evalAtom(rule: EvidenceRule, ctx: EvidenceContext): AtomResult {
  if (rule.class === 'anyOf' || rule.class === 'allOf') {
    const children = rule.rules.map((r) => evalAtom(r, ctx));
    const verdict = combineVerdicts(
      children.map((c) => c.verdict),
      rule.class,
    );
    const summary: EvidenceTrace = {
      verdict,
      source: 'composite',
      requirement: `${rule.class}(${rule.rules.length})`,
      reason:
        rule.class === 'anyOf'
          ? verdict === 'pass'
            ? `PASS — anyOf 採用枝あり`
            : verdict === 'fail'
              ? `FAIL — anyOf 失敗枝のみ`
              : `未達 — anyOf 全枝未達`
          : verdict === 'pass'
            ? `PASS — allOf 全枝充足`
            : verdict === 'fail'
              ? `FAIL — allOf 失敗枝あり`
              : `未達 — allOf 未達枝あり`,
    };
    return {
      verdict,
      traces: [summary, ...sortPassFirst(children.flatMap((c) => c.traces))],
    };
  }

  switch (rule.class) {
    case 'shellBanner':
      return leafResult(explainShellBanner(rule, ctx));
    case 'artifactFm':
      return leafResult(explainArtifactFm(rule, ctx));
    case 'trackerText':
      return leafResult(explainTracker(rule, ctx));
    case 'reportChecks':
      return leafResult(explainReportChecks(rule, ctx));
    case 'stopField':
      return leafResult(explainStopField(rule, ctx));
    case 'move':
      return leafResult(explainMove(ctx));
    case 'subagentRun':
      return leafResult(explainSubagentRun(rule, ctx));
    case 'neverAuto':
      return leafResult(explainNeverAuto());
    case 'reviewStart':
      return leafResult(explainReviewStart(ctx));
    default:
      return leafResult({
        verdict: 'none',
        source: 'manual',
        requirement: 'unknown',
        reason: '未達 — 未知の契約クラス',
      });
  }
}

/**
 * Explain one gate's evidence contract with explicit traces (pass / fail / none).
 * Composite rules list a summary trace first, then child traces (pass branches first).
 * Overall verdict comes from direct child verdicts only (not flattened descendant leaves).
 */
export function explainGateEvidence(
  workflowId: WorkflowId,
  gateId: string,
  ctx: EvidenceContext,
): { verdict: EvidenceVerdict; traces: EvidenceTrace[] } {
  const rule = evidenceRuleFor(workflowId, gateId);
  if (!rule) {
    return {
      verdict: 'none',
      traces: [
        {
          verdict: 'none',
          source: 'manual',
          requirement: 'no-contract',
          reason: '未達 — 契約なし',
        },
      ],
    };
  }
  return evalAtom(rule, ctx);
}

/** Evaluate one gate's evidence contract. */
export function evaluateGateEvidence(
  workflowId: WorkflowId,
  gateId: string,
  ctx: EvidenceContext,
): EvidenceVerdict {
  return explainGateEvidence(workflowId, gateId, ctx).verdict;
}

/**
 * Per-gate shell status for a single progress shell event (drawer).
 * Uses the gate's shellBanner contract when present; otherwise coarse status.
 */
export function shellStatusForGate(
  workflowId: WorkflowId,
  gateId: string,
  run: Pick<ShellRunEvidence, 'command' | 'exitCode' | 'outputTail' | 'status'>,
): 'pass' | 'fail' | 'unknown' {
  const rule = evidenceRuleFor(workflowId, gateId);
  const key = shellCommandKey(run.command);
  const coarse = resolveShellRunStatus({
    exitCode: run.exitCode,
    outputTail: run.outputTail,
  });

  if (!rule || !key) return coarse;

  const shellSpecs: ShellBannerSpec[] = [];
  const collect = (r: EvidenceRule): void => {
    if (r.class === 'shellBanner') shellSpecs.push(r);
    else if (r.class === 'anyOf' || r.class === 'allOf') r.rules.forEach(collect);
  };
  collect(rule);
  const matched = shellSpecs.filter((s) => s.command === key);
  if (!matched.length) return coarse;

  const miniCtx: EvidenceContext = {
    workflowId,
    campaignSlug: '',
    artifacts: [],
    shellRuns: [
      {
        command: run.command,
        commandKey: key,
        gateIds: [gateId],
        exitCode: run.exitCode,
        outputTail: run.outputTail,
        status: coarse,
      },
    ],
  };

  let best: EvidenceVerdict = 'none';
  for (const spec of matched) {
    const v = explainShellBanner(spec, miniCtx).verdict;
    if (v === 'pass') return 'pass';
    if (v === 'fail') best = 'fail';
  }
  if (best === 'fail') return 'fail';
  return 'unknown';
}

export function verdictToExecution(verdict: EvidenceVerdict): GateExecutionStatus | null {
  if (verdict === 'pass') return 'done';
  if (verdict === 'fail') return 'fail';
  return null;
}

/** Re-export for callers that build ShellRunEvidence from raw progress. */
export { shellCommandKey };
