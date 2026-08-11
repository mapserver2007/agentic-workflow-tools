import type { PhaseDef, WorkflowId, WorkflowMeta } from './types';

/** Skill-kit Step Gate Matrix — workflow-orchestrator (generic labels). */
export const ORCH_CATALOG: PhaseDef[] = [
  {
    id: 'pre', label: '前提', short: 'PRE', gates: [
      { id: 'pre-arch', name: '片付け確認', type: '自動', skill: 'session-handover', prompt: 'session-start' },
      { id: 'pre-warn', name: '再開注意', type: '自動', skill: 'session-handover', prompt: 'session-start' },
    ],
  },
  {
    id: 's1', label: '① 調査・分析', short: 'S1', gates: [
      { id: 'ga', name: '依頼内容の確認', type: 'ルール', skill: 'requirement-analysis', prompt: 'gate-a' },
      { id: 'gb', name: '仕様との整合', type: 'ルール', skill: 'requirement-analysis', prompt: 'gate-b' },
      { id: 'depth', name: '調査の深さ判定', type: 'ルール', skill: 'requirement-analysis', prompt: 'depth-check' },
      { id: 'investigate', name: '調査作業', type: '委譲', skill: 'requirement-analysis', prompt: 'standard-investigation' },
      { id: 'deep', name: '多角分析', type: '委譲', skill: 'deep-thinking', prompt: 'deep-thinking-ab' },
      { id: 'gc', name: '実現可否の確認', type: 'ルール', skill: 'requirement-analysis', prompt: 'gate-c' },
      { id: 'exit1', name: '調査完了確認', type: 'ルール', skill: 'workflow-orchestrator', prompt: 'exit-gate-1' },
      { id: 'ticket', name: 'チケット番号確認', type: 'ルール', skill: 'workflow-orchestrator', prompt: 'ticket-id' },
      { id: 'adr', name: '設計方針の記録', type: '条件', skill: 'adr-worker', prompt: 'adr-draft' },
      { id: 's1-env', name: '調査結果の保存', type: '自動', skill: 'session-handover', prompt: 'step1-envelope' },
    ],
  },
  {
    id: 's2', label: '② レポート作成', short: 'S2', gates: [
      { id: 'report', name: 'レポート作成', type: '成果物', skill: 'workflow-orchestrator', prompt: 'step2-report-create' },
      { id: 'g2r', name: 'レポート完成確認', type: '自動', skill: 'session-handover', prompt: 'step2-report' },
      { id: 'g2', name: 'レポート工程の確認', type: '自動', skill: 'session-handover', prompt: 'step2' },
      { id: 'po2', name: 'PO 承認', type: 'STOP', skill: 'workflow-orchestrator', prompt: 'po-approval-2' },
    ],
  },
  {
    id: 's3', label: '③ 実装', short: 'S3', gates: [
      { id: 'bound', name: '禁止事項の確認', type: 'ルール', skill: 'workflow-orchestrator', prompt: 'boundaries-check' },
      { id: 'adr3', name: '設計方針の記録', type: '条件', skill: 'adr-worker', prompt: 'adr-draft' },
      { id: 'mdocs', name: '仕様書更新の起票', type: 'ルール', skill: 'maintenance-docs-workflow', prompt: 'queue-check' },
      { id: 'impl3', name: '実装作業', type: '委譲', skill: 'workflow-orchestrator', prompt: 'step3-implementation' },
      { id: 'rec3', name: '実装結果の保存', type: '成果物', skill: 'session-handover', prompt: 'step3-envelope' },
    ],
  },
  {
    id: 's4', label: '④ テスト', short: 'S4', gates: [
      { id: 'g4e', name: '前工程の確認', type: '自動', skill: 'session-handover', prompt: 'step4-envelope-check' },
      { id: 'test4', name: 'テスト作業', type: '委譲', skill: 'workflow-orchestrator', prompt: 'step4-testing' },
      { id: 'ggen', name: 'コード自動生成', type: '自動', skill: 'quality-gate', prompt: 'gen' },
      { id: 'g4v', name: 'ビルド・テスト', type: '自動', skill: 'quality-gate', prompt: 'verify' },
      { id: 'g4r', name: '完了チェック3項目', type: '自動', skill: 'session-handover', prompt: 'step4-report-check' },
      { id: 'rec4', name: 'テスト結果の保存', type: '成果物', skill: 'session-handover', prompt: 'step4-envelope' },
      { id: 'wait5', name: 'レビュー GO', type: 'STOP', skill: 'workflow-orchestrator', prompt: 'review-go-wait' },
    ],
  },
  {
    id: 's5', label: '⑤ PR レビュー', short: 'S5', gates: [
      { id: 'rev-go', name: 'レビュー開始確認', type: 'STOP', skill: 'workflow-orchestrator', prompt: 'review-go-check' },
      { id: 'devin', name: 'PR作成依頼', type: '委譲', skill: 'devin-create-pr', prompt: 'create-pr' },
      { id: 'url', name: 'PR URL 待ち', type: 'STOP', skill: 'workflow-orchestrator', prompt: 'pr-url-wait' },
      { id: 'acr1', name: 'レビュー方式選択', type: '委譲', skill: 'agent-code-review', prompt: 'mode-select' },
      { id: 'acr2', name: '自動レビュー待ち', type: '委譲', skill: 'agent-code-review', prompt: 'wait-autoreview' },
      { id: 'acr3', name: '指摘の取得', type: '委譲', skill: 'agent-code-review', prompt: 'fetch-comments' },
      { id: 'acr4', name: '指摘の妥当性確認', type: '委譲', skill: 'agent-code-review', prompt: 'verify-findings' },
      { id: 'acr56', name: '指摘への対応確認', type: 'STOP', skill: 'agent-code-review', prompt: 'approval-loop' },
      { id: 'post', name: '修正後の再テスト', type: '自動', skill: 'quality-gate', prompt: 'verify' },
      { id: 'po5', name: 'PO 完了承認', type: 'STOP', skill: 'workflow-orchestrator', prompt: 'po-approval-5' },
      { id: 'acr7', name: 'レビュー報告書', type: '委譲', skill: 'agent-code-review', prompt: 'review-report' },
      { id: 'g5', name: 'レビュー工程の確認', type: '自動', skill: 'session-handover', prompt: 'step5' },
      { id: 'g6', name: '完了工程の確認', type: '自動', skill: 'session-handover', prompt: 'step6' },
    ],
  },
  {
    id: 's6', label: '⑥ 完了報告', short: 'S6', gates: [
      { id: 'mdoc6', name: '仕様書の最終確認', type: 'ルール', skill: 'maintenance-docs-workflow', prompt: 'final-check' },
      { id: 'chk6', name: '完了チェック6項目', type: '手動', skill: 'workflow-orchestrator', prompt: 'completion-checklist' },
      { id: 'move', name: 'レポートの保管', type: '成果物', skill: 'workflow-orchestrator', prompt: 'archive-move' },
      { id: 'garch', name: '保管処理の実行', type: '自動', skill: 'session-handover', prompt: 'archive' },
      { id: 'gotcha', name: '失敗事例の記録', type: 'ルール', skill: 'maintenance-gotchas-workflow', prompt: 'gotcha-check' },
    ],
  },
];

/** maintenance-docs-workflow Phase 1–6 */
export const MDOCS_CATALOG: PhaseDef[] = [
  {
    id: 'pre', label: '前提', short: 'PRE', gates: [
      { id: 'md-pre', name: 'セッション確認', type: '自動', skill: 'session-handover', prompt: 'session-start' },
    ],
  },
  {
    id: 'p1', label: '① スキャン', short: 'P1', gates: [
      { id: 'md-scan', name: 'キュー一覧', type: '自動', skill: 'maintenance-docs-workflow', prompt: 'maintenance-docs-scan' },
      { id: 'md-extract', name: '起票内容抽出', type: 'ルール', skill: 'maintenance-docs-workflow', prompt: 'frontmatter-extract' },
    ],
  },
  {
    id: 'p2', label: '② 判定', short: 'P2', gates: [
      { id: 'md-read', name: '対象 docs 読込', type: 'ルール', skill: 'maintenance-docs-workflow', prompt: 'target-docs-read' },
      { id: 'md-judge', name: '反映要否判定', type: 'ルール', skill: 'maintenance-docs-workflow', prompt: 'reflect-judge' },
      { id: 'md-scale', name: '変更規模判定', type: 'ルール', skill: 'maintenance-docs-workflow', prompt: 'fast-or-full-path' },
      { id: 'md-approve', name: '修正候補承認', type: 'STOP', skill: 'maintenance-docs-workflow', prompt: 'candidate-approval' },
    ],
  },
  {
    id: 'p3', label: '③ 更新', short: 'P3', gates: [
      { id: 'md-read2', name: '変更前読込', type: 'ルール', skill: 'maintenance-docs-workflow', prompt: 'pre-update-read' },
      { id: 'md-update', name: 'docs 更新', type: '成果物', skill: 'maintenance-docs-workflow', prompt: 'docs-update' },
      { id: 'md-diff', name: 'diff 承認', type: 'STOP', skill: 'maintenance-docs-workflow', prompt: 'diff-approval' },
    ],
  },
  {
    id: 'p4', label: '④ 検証', short: 'P4', gates: [
      { id: 'md-link', name: 'リンク検証', type: '自動', skill: 'maintenance-docs-workflow', prompt: 'link-check' },
      { id: 'md-struct', name: '構造検証', type: '自動', skill: 'maintenance-docs-workflow', prompt: 'structure-check' },
      { id: 'md-qg', name: 'コードゲート', type: '条件', skill: 'quality-gate', prompt: 'build-lint' },
    ],
  },
  {
    id: 'p5', label: '⑤ デリバリ', short: 'P5', gates: [
      { id: 'md-commit', name: 'コミット', type: '成果物', skill: 'maintenance-docs-workflow', prompt: 'commit' },
      { id: 'md-devin', name: 'PR 作成依頼', type: '委譲', skill: 'devin-create-pr', prompt: 'create-pr' },
    ],
  },
  {
    id: 'p6', label: '⑥ 完了', short: 'P6', gates: [
      { id: 'md-review', name: 'レビュー対応', type: '委譲', skill: 'agent-code-review', prompt: 'review-loop' },
      { id: 'md-archive', name: 'archives 移動', type: '成果物', skill: 'maintenance-docs-workflow', prompt: 'queue-archive' },
      { id: 'md-report', name: '完了報告', type: '手動', skill: 'maintenance-docs-workflow', prompt: 'completion-report' },
    ],
  },
];

/** maintenance-gotchas-workflow Phase 1–6 */
export const GOTCHAS_CATALOG: PhaseDef[] = [
  {
    id: 'pre', label: '前提', short: 'PRE', gates: [
      { id: 'gt-pre', name: 'セッション確認', type: '自動', skill: 'session-handover', prompt: 'session-start' },
    ],
  },
  {
    id: 'p1', label: '① 解析', short: 'P1', gates: [
      { id: 'gt-parse', name: 'GOTCHAS 読込', type: 'ルール', skill: 'maintenance-gotchas-workflow', prompt: 'gotchas-read' },
      { id: 'gt-extract', name: 'エントリ抽出', type: 'ルール', skill: 'maintenance-gotchas-workflow', prompt: 'entry-extract' },
    ],
  },
  {
    id: 'p2', label: '② 判定', short: 'P2', gates: [
      { id: 'gt-classify', name: '修復対象分類', type: 'ルール', skill: 'maintenance-gotchas-workflow', prompt: 'actionable-triage' },
      { id: 'gt-prior', name: '優先度付け', type: 'ルール', skill: 'maintenance-gotchas-workflow', prompt: 'priority-rank' },
      { id: 'gt-approve', name: '修復候補承認', type: 'STOP', skill: 'maintenance-gotchas-workflow', prompt: 'repair-approval' },
    ],
  },
  {
    id: 'p3', label: '③ 修復', short: 'P3', gates: [
      { id: 'gt-read', name: '関連ファイル読込', type: 'ルール', skill: 'maintenance-gotchas-workflow', prompt: 'related-files-read' },
      { id: 'gt-fix', name: '修復実行', type: '成果物', skill: 'maintenance-gotchas-workflow', prompt: 'meta-layer-fix' },
      { id: 'gt-diff', name: 'diff 承認', type: 'STOP', skill: 'maintenance-gotchas-workflow', prompt: 'diff-approval' },
    ],
  },
  {
    id: 'p4', label: '④ 検証', short: 'P4', gates: [
      { id: 'gt-verify', name: '種別別検証', type: '自動', skill: 'maintenance-gotchas-workflow', prompt: 'verify-matrix' },
    ],
  },
  {
    id: 'p5', label: '⑤ デリバリ', short: 'P5', gates: [
      { id: 'gt-commit', name: 'コミット', type: '成果物', skill: 'maintenance-gotchas-workflow', prompt: 'commit' },
      { id: 'gt-devin', name: 'PR 作成依頼', type: '委譲', skill: 'devin-create-pr', prompt: 'create-pr' },
    ],
  },
  {
    id: 'p6', label: '⑥ 完了', short: 'P6', gates: [
      { id: 'gt-acr', name: 'レビュー対応', type: '委譲', skill: 'agent-code-review', prompt: 'review-loop' },
      { id: 'gt-po', name: '完了承認', type: 'STOP', skill: 'maintenance-gotchas-workflow', prompt: 'completion-approval' },
      { id: 'gt-sublime', name: '昇華処理', type: '成果物', skill: 'maintenance-gotchas-workflow', prompt: 'gotchas-sublime' },
      { id: 'gt-report', name: '完了報告', type: '手動', skill: 'maintenance-gotchas-workflow', prompt: 'completion-report' },
    ],
  },
];

const ORCH_SKIP = ['adr', 'adr3', 'ggen', 'g5'];
const MDOCS_SKIP = ['md-qg', 'md-devin'];

export function buildCatalogs(): Record<WorkflowId, WorkflowMeta> {
  return {
    orchestrator: {
      id: 'orchestrator',
      label: 'workflow-orchestrator',
      catalog: ORCH_CATALOG,
      skip: ORCH_SKIP,
    },
    mdocs: {
      id: 'mdocs',
      label: 'maintenance-docs-workflow',
      catalog: MDOCS_CATALOG,
      skip: MDOCS_SKIP,
    },
    gotchas: {
      id: 'gotchas',
      label: 'maintenance-gotchas-workflow',
      catalog: GOTCHAS_CATALOG,
      skip: [],
    },
  };
}

/** Map skill-kit step envelope N → orchestrator phase ids completed before active step. */
export const ORCH_STEP_PHASES: Record<number, string[]> = {
  1: ['pre'],
  2: ['pre', 's1'],
  3: ['pre', 's1', 's2'],
  4: ['pre', 's1', 's2', 's3'],
  5: ['pre', 's1', 's2', 's3', 's4'],
  6: ['pre', 's1', 's2', 's3', 's4', 's5'],
};

export const ORCH_STEP_ACTIVE: Record<number, { phase: string; gate: string; wait?: boolean }> = {
  1: { phase: '① 調査・分析', gate: 'exit1' },
  2: { phase: '② レポート作成', gate: 'po2', wait: true },
  3: { phase: '③ 実装', gate: 'rec3' },
  4: { phase: '④ テスト', gate: 'wait5', wait: true },
  5: { phase: '⑤ PR レビュー', gate: 'url', wait: true },
  6: { phase: '⑥ 完了報告', gate: 'garch' },
};
