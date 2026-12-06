/**
 * Gate evidence contract (SoT).
 * DONE ⇔ observable evidence equivalent to workflow / QUALITY_GATE PASS.
 * Weak proxies (session json alone, file existence alone for shell gates, phase bulk) are forbidden.
 */

import type { WorkflowId } from './types';
import { scriptSubcommand } from './gateCommandMap';

/** Shell / workflow-gate / quality-gate command family. */
export type ShellCommandKey =
  | 'session-start'
  | 'step1'
  | 'step2'
  | 'step2-report'
  | 'step3'
  | 'step4'
  | 'step5'
  | 'step6'
  | 'archive'
  | 'adr'
  | 'verify'
  | 'gen'
  | 'review-start'
  | 'foundation-self';

export interface ShellBannerSpec {
  class: 'shellBanner';
  command: ShellCommandKey;
  /** Finding codes that must appear as `[PASS] … (CODE)`. */
  requirePassCodes?: string[];
  /** Finding codes that force fail when `[FAIL] … (CODE)` is present. */
  failCodes?: string[];
  /** Substring / regex source matched against output_tail for overall PASS. */
  passBanner?: string;
  failBanner?: string;
  /**
   * When true, exit_code === 0 is enough for PASS (quality-gate verify/gen have no [PASS] line).
   * Still fails on non-zero exit or FAIL banners.
   */
  exitZeroPass?: boolean;
}

export interface ArtifactFmSpec {
  class: 'artifactFm';
  /** Basename suffix after `{slug}--`. */
  suffix: string;
  requireStatus?: string;
  /** Exact FM key → expected value (case-insensitive string match). */
  requireEq?: Record<string, string>;
  /** FM key must be one of these values. */
  requireOneOf?: Record<string, string[]>;
  /** FM key must match this regex (full string). */
  requireMatch?: Record<string, string>;
  /**
   * Step① complete: `requirements_digest` is 64-hex SHA-256.
   * Legacy `requirements_ack`, when present, must be acknowledged and match the digest.
   * Absence of `requirements_ack` is valid. `ctx.step1Acked` (later step) also satisfies this.
   */
  requireDigest?: boolean;
  /** Dotted FM keys that must be unquoted YAML integers (quoted `"0"` does not match). */
  requireYamlInt?: Record<string, number>;
  /**
   * Dotted keys under the same parents must be exactly this set.
   * `__yaml` bookkeeping keys are ignored.
   */
  requireExactKeys?: string[];
  /** Legacy ack flag. New Step① contracts use requireDigest. */
  requireAck?: boolean;
  /** blocking_open_issues must be empty list (`[]` / empty). */
  requireEmptyBlocking?: boolean;
  /** Required FM keys must be present (any non-empty value). */
  requireKeys?: string[];
}

export interface TrackerTextSpec {
  class: 'trackerText';
  /** All of these heading substrings must appear. */
  requireHeadings?: string[];
  /** Review-approval block: heading + approved phrase + no open holds. */
  reviewApproval?: boolean;
  /** PO completion approval phrase in tracker. */
  poApproval?: boolean;
}

export interface ReportChecksSpec {
  class: 'reportChecks';
  /** Required markdown section titles (substring match). */
  requireSections?: string[];
  /** Required `- [x] …` checklist item labels (substring after checkbox). */
  requireChecked?: string[];
}

export interface StopFieldSpec {
  class: 'stopField';
  /** Use ctx.po2Approved (step2 envelope implementation_approval). */
  po2Approval?: boolean;
  /** Tracker / explicit PO5 approval text. */
  po5Approval?: boolean;
}

export interface MoveSpec {
  class: 'move';
}

export interface NeverAutoSpec {
  class: 'neverAuto';
}

export interface ReviewStartSpec {
  class: 'reviewStart';
}

/**
 * Subagent work-gate contract: DONE only on successful stop(s).
 * start-only → none (PROGRESS via progressGates); failed stop → fail.
 */
export interface SubagentRunSpec {
  class: 'subagentRun';
  /** Match ProgressSubagentRun / EvidenceSubagentRun gateIds. */
  gateId: string;
  /** Successful stops required (default 1; deep A/B uses 2). */
  requireCount?: number;
  /** When true, only applies if EvidenceContext.analysisDepth === 'deep'. */
  requireDeepAnalysis?: boolean;
}

export type EvidenceAtom =
  | ShellBannerSpec
  | ArtifactFmSpec
  | TrackerTextSpec
  | ReportChecksSpec
  | StopFieldSpec
  | MoveSpec
  | NeverAutoSpec
  | ReviewStartSpec
  | SubagentRunSpec;

export type EvidenceRule =
  | EvidenceAtom
  | { class: 'anyOf'; rules: EvidenceRule[] }
  | { class: 'allOf'; rules: EvidenceRule[] };

const SESSION_START_PASS = '=== session-start gate: PASS ===';
const SESSION_START_FAIL = '=== session-start gate: FAIL ===';

const TRACKER_REPORT_SECTIONS = [
  '目的と完了条件',
  'スコープ',
  'タスク分解',
  '検証ゲート',
  '完了チェック',
  'レビュー完了承認',
  '例外承認記録',
];

const REPORT_SECTIONS = [
  'タスクの概要',
  '問題・要件の詳細',
  '原因・背景',
  '影響範囲',
  '実装方針',
  'コード変更の詳細',
  'テスト計画',
  '関連する既存コード',
  '追加調査が必要な項目',
  '完了チェック',
];

const G4R_CHECKS = ['実装完了', 'テスト完了', 'コードゲート通過'];
/** Step ⑤ boundary exit — same label as CHK6 item 4 (reports SoT). */
const REVIEW_EXIT_CHECKS = ['PRレビュー検証完了'];
const CHK6_CHECKS = [
  '実装完了',
  'テスト完了',
  'コードゲート通過',
  'PRレビュー検証完了',
  'maintenance-docs/ 起票判定',
  'ADR 起票判定',
];

/** ORCH gateId → evidence rule. Skip-listed gates still appear as skip in resolveGateExecution. */
export const ORCH_EVIDENCE: Record<string, EvidenceRule> = {
  // PRE
  'pre-arch': {
    class: 'shellBanner',
    command: 'session-start',
    requirePassCodes: ['G-SESSION-ARCH-001'],
    failCodes: ['G-SESSION-ARCH-001'],
    failBanner: SESSION_START_FAIL,
  },
  'pre-warn': {
    class: 'shellBanner',
    command: 'session-start',
    passBanner: SESSION_START_PASS,
    failBanner: SESSION_START_FAIL,
  },

  // Step ①
  ga: {
    class: 'artifactFm',
    suffix: 'step1-normalize.md',
    requireStatus: 'complete',
    requireEq: { gate_a: 'PASS' },
  },
  gb: {
    class: 'artifactFm',
    suffix: 'step1-depth-triage.md',
    requireStatus: 'complete',
    requireEq: { gate_b: 'PASS' },
  },
  depth: {
    class: 'allOf',
    rules: [
      {
        class: 'artifactFm',
        suffix: 'step1-depth-triage.md',
        requireStatus: 'complete',
        requireEq: { gate_b: 'PASS' },
        requireOneOf: { analysis_depth: ['standard', 'deep', 'deferred'] },
      },
    ],
  },
  investigate: {
    class: 'subagentRun',
    gateId: 'investigate',
    requireCount: 1,
  },
  deep: {
    class: 'subagentRun',
    gateId: 'deep',
    requireCount: 2,
    requireDeepAnalysis: true,
  },
  gc: {
    class: 'artifactFm',
    suffix: 'step1.md',
    requireEq: { feasibility_gate: 'PASS' },
  },
  exit1: {
    class: 'artifactFm',
    suffix: 'step1.md',
    requireStatus: 'complete',
    requireEq: {
      gate_result: 'PASS',
      requirement_gate: 'PASS',
      spec_consistency_gate: 'PASS',
      feasibility_gate: 'PASS',
      acceptance_criteria_status: 'complete',
    },
    requireEmptyBlocking: true,
    requireDigest: true,
  },
  adr: { class: 'neverAuto' },
  's1-env': {
    class: 'anyOf',
    rules: [
      {
        class: 'shellBanner',
        command: 'step1',
        passBanner: '=== artifact gate: PASS ===',
        failBanner: '=== artifact gate: FAIL ===',
        requirePassCodes: ['G-ARTIFACT-ALL'],
      },
      {
        class: 'artifactFm',
        suffix: 'step1.md',
        requireStatus: 'complete',
        requireEq: {
          gate_result: 'PASS',
          requirement_gate: 'PASS',
          spec_consistency_gate: 'PASS',
          feasibility_gate: 'PASS',
          acceptance_criteria_status: 'complete',
        },
        requireDigest: true,
      },
    ],
  },

  // Step ②
  report: {
    class: 'reportChecks',
    requireSections: REPORT_SECTIONS,
  },
  g2r: {
    class: 'anyOf',
    rules: [
      {
        class: 'shellBanner',
        command: 'step2-report',
        passBanner: '=== report gate: PASS ===',
        failBanner: '=== report gate: FAIL ===',
      },
      {
        class: 'artifactFm',
        suffix: 'step2.md',
        requireStatus: 'complete',
        requireKeys: ['report_path'],
      },
    ],
  },
  g2: {
    class: 'anyOf',
    rules: [
      {
        class: 'shellBanner',
        command: 'step2',
        passBanner: '=== plan gate: PASS ===',
        failBanner: '=== plan gate: FAIL ===',
        requirePassCodes: ['G-PLAN-SECTION-001'],
      },
      {
        class: 'trackerText',
        requireHeadings: TRACKER_REPORT_SECTIONS,
      },
    ],
  },
  po2: { class: 'stopField', po2Approval: true },

  // Step ③
  adr3: { class: 'neverAuto' },
  impl3: {
    class: 'subagentRun',
    gateId: 'impl3',
    requireCount: 1,
  },
  rec3: {
    class: 'artifactFm',
    suffix: 'step3.md',
    requireStatus: 'complete',
    requireKeys: [
      'changed_files',
      'untracked_files',
      'base_commit_sha',
      'impl_summary',
      'adr_needed',
    ],
  },

  // Step ④
  g4e: {
    class: 'anyOf',
    rules: [
      {
        class: 'shellBanner',
        command: 'step4',
        passBanner: 'PASS: step3/step4 envelope 検査通過',
        failBanner: '=== workflow gate step4: FAIL',
      },
      {
        class: 'allOf',
        rules: [
          {
            class: 'artifactFm',
            suffix: 'step3.md',
            requireStatus: 'complete',
          },
          {
            class: 'artifactFm',
            suffix: 'step4.md',
            requireStatus: 'complete',
          },
        ],
      },
    ],
  },
  ggen: { class: 'neverAuto' },
  test4: {
    class: 'subagentRun',
    gateId: 'test4',
    requireCount: 1,
  },
  g4v: {
    class: 'anyOf',
    rules: [
      {
        class: 'shellBanner',
        command: 'verify',
        exitZeroPass: true,
        failBanner: 'FAIL: bin/quality-gate verify',
      },
      {
        class: 'shellBanner',
        command: 'foundation-self',
        exitZeroPass: true,
        failBanner: 'FAIL: bin/foundation-gate self',
      },
      {
        class: 'shellBanner',
        command: 'step4',
        passBanner: '=== quality-gate verify ===',
        failBanner: 'FAIL: bin/quality-gate verify',
      },
      {
        class: 'shellBanner',
        command: 'step4',
        passBanner: '--- code gate (foundation profile: bin/foundation-gate self) ---',
        failBanner: 'FAIL: bin/foundation-gate self',
      },
      {
        class: 'artifactFm',
        suffix: 'step4.md',
        requireStatus: 'complete',
        requireYamlInt: {
          'gate_results.gen': 0,
          'gate_results.build': 0,
          'gate_results.lint': 0,
          'gate_results.test': 0,
        },
        requireExactKeys: [
          'gate_results.gen',
          'gate_results.build',
          'gate_results.lint',
          'gate_results.test',
        ],
      },
    ],
  },
  g4r: {
    class: 'reportChecks',
    requireChecked: G4R_CHECKS,
  },
  rec4: {
    class: 'artifactFm',
    suffix: 'step4.md',
    requireStatus: 'complete',
    requireKeys: ['gate_results', 'test_summary', 'advisory_loop_count'],
  },
  // Step ④→⑤ boundary + Step ⑤ orchestrator boundaries only.
  // Exit evidence (report check or tracker review approval) completes the
  // black-box review; neverAuto keeps evidence at none until then (tip PROGRESS).
  wait5: {
    class: 'anyOf',
    rules: [
      { class: 'neverAuto' },
      { class: 'reportChecks', requireChecked: REVIEW_EXIT_CHECKS },
      { class: 'trackerText', reviewApproval: true },
      { class: 'reviewStart' },
      {
        class: 'shellBanner',
        command: 'review-start',
        exitZeroPass: true,
      },
    ],
  },
  devin: {
    class: 'anyOf',
    rules: [
      { class: 'neverAuto' },
      { class: 'reportChecks', requireChecked: REVIEW_EXIT_CHECKS },
      { class: 'trackerText', reviewApproval: true },
    ],
  },
  url: {
    class: 'anyOf',
    rules: [
      { class: 'neverAuto' },
      { class: 'reportChecks', requireChecked: REVIEW_EXIT_CHECKS },
      { class: 'trackerText', reviewApproval: true },
    ],
  },
  review: {
    class: 'anyOf',
    rules: [
      { class: 'reportChecks', requireChecked: REVIEW_EXIT_CHECKS },
      { class: 'trackerText', reviewApproval: true },
    ],
  },
  po5: { class: 'stopField', po5Approval: true },
  g6: {
    class: 'anyOf',
    rules: [
      {
        class: 'shellBanner',
        command: 'step6',
        passBanner: '=== plan gate: PASS ===',
        failBanner: '=== plan gate: FAIL ===',
        requirePassCodes: ['G-PLAN-REVIEW-001'],
      },
      { class: 'trackerText', reviewApproval: true },
    ],
  },

  // Step ⑥
  mdoc6: { class: 'neverAuto' },
  chk6: {
    class: 'reportChecks',
    requireChecked: CHK6_CHECKS,
  },
  move: { class: 'move' },
  garch: {
    class: 'shellBanner',
    command: 'archive',
    passBanner: '=== archive gate: PASS ===',
    failBanner: '=== archive gate: FAIL ===',
    requirePassCodes: ['G-ARCHIVE-CHECK-001'],
  },
  gotcha: { class: 'neverAuto' },
};

/** MDOCS / GOTCHAS share the contract interface; detect wiring is a follow-up release. */
function neverAutoCatalog(gateIds: string[]): Record<string, EvidenceRule> {
  const out: Record<string, EvidenceRule> = {};
  for (const id of gateIds) out[id] = { class: 'neverAuto' };
  return out;
}

export const MDOCS_EVIDENCE: Record<string, EvidenceRule> = neverAutoCatalog([
  'md-pre',
  'md-scan',
  'md-extract',
  'md-read',
  'md-judge',
  'md-scale',
  'md-approve',
  'md-read2',
  'md-update',
  'md-diff',
  'md-link',
  'md-struct',
  'md-qg',
  'md-commit',
  'md-devin',
  'md-review',
  'md-archive',
  'md-report',
]);

export const GOTCHAS_EVIDENCE: Record<string, EvidenceRule> = neverAutoCatalog([
  'gt-pre',
  'gt-parse',
  'gt-extract',
  'gt-classify',
  'gt-prior',
  'gt-approve',
  'gt-read',
  'gt-fix',
  'gt-diff',
  'gt-verify',
  'gt-commit',
  'gt-devin',
  'gt-acr',
  'gt-po',
  'gt-sublime',
  'gt-report',
]);

export function evidenceRulesFor(workflowId: WorkflowId): Record<string, EvidenceRule> {
  switch (workflowId) {
    case 'orchestrator':
      return ORCH_EVIDENCE;
    case 'mdocs':
      return MDOCS_EVIDENCE;
    case 'gotchas':
      return GOTCHAS_EVIDENCE;
    default:
      return {};
  }
}

export function evidenceRuleFor(
  workflowId: WorkflowId,
  gateId: string,
): EvidenceRule | undefined {
  return evidenceRulesFor(workflowId)[gateId];
}

/** Map a shell command string to a ShellCommandKey (leading-token script only). */
export function shellCommandKey(cmd: string): ShellCommandKey | null {
  const inv = scriptSubcommand(cmd);
  if (!inv) return null;
    if (inv.kind === 'workflow') {
    const allowed: ShellCommandKey[] = [
      'session-start',
      'step2-report',
      'step1',
      'step2',
      'step3',
      'step4',
      'step5',
      'step6',
      'archive',
      'adr',
      'review-start',
    ];
    return (allowed as string[]).includes(inv.sub) ? (inv.sub as ShellCommandKey) : null;
  }
  if (inv.kind === 'foundation') {
    return inv.sub === 'self' ? 'foundation-self' : null;
  }
  if (inv.sub === 'verify') return 'verify';
  if (inv.sub === 'gen') return 'gen';
  return null;
}
