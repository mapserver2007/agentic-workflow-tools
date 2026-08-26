/** Shared types for Host ↔ Webview messaging and detection state. */

import type { SessionFollowMode } from './followActive';

export type { SessionFollowMode };

export type WorkflowId = 'orchestrator' | 'mdocs' | 'gotchas';

export type GateStatus = 'pending' | 'active' | 'wait' | 'done' | 'fail' | 'skipped';

/** Whether a gate was actually executed vs skipped/inferred (UI badge). */
export type GateExecutionStatus =
  | 'pending'
  | 'done'
  | 'skip'
  | 'infer'
  | 'active'
  | 'wait'
  | 'fail';

export type GateType = '自動' | 'STOP' | '委譲' | 'ルール' | '条件' | '成果物' | '手動';

export interface GateDef {
  id: string;
  name: string;
  type: GateType;
  skill: string;
  prompt: string;
}

export interface PhaseDef {
  id: string;
  label: string;
  short: string;
  gates: GateDef[];
}

export interface WorkflowMeta {
  id: WorkflowId;
  label: string;
  catalog: PhaseDef[];
  skip: string[];
}

export type StreamEventKind =
  | 'prompt'
  | 'shell'
  | 'subagent_start'
  | 'subagent_stop'
  | 'review_start'
  | 'artifact'
  | 'evidence';

export interface StreamEvent {
  ts: string;
  step: string;
  gate: string;
  skill: string;
  prompt: string;
  status?: 'pass' | 'wait' | 'fail' | 'active' | 'info';
  /** Progress.jsonl kind for drawer detail rows; detect artifacts omit or use `artifact`. */
  kind?: StreamEventKind;
  /** ISO timestamp for stable chronological sort (drawer merge). Display still uses `ts`. */
  at?: string;
  /** @deprecated use agentRole */
  modelRole?: 'main' | 'sub' | 'script';
  /** @deprecated use agentModel */
  model?: string;
  agentRole?: 'main' | 'sub';
  agentModel?: string;
  toolRole?: 'script' | 'skill';
  toolName?: string;
  gateId?: string | null;
}

export interface StateMeta {
  campaign: string;
  report: string;
  phase: string;
  phaseSub: string;
  gate: string;
  skill: string;
  waitForUser: boolean;
  nextAction?: string;
  aiProcessing?: string;
  /** @deprecated use agentRole */
  modelRole?: string;
  /** @deprecated use agentModel */
  model?: string;
  agentRole?: 'main' | 'sub';
  agentModel?: string;
  toolRole?: 'script' | 'skill';
  toolName?: string;
  sessionId?: string;
  sessionLabel?: string;
}

/** Per-gate actor rows (MAIN/SUB + SCRIPT/SKILL) for webview node badges. */
export interface GateActorRow {
  layer: 'agent' | 'tool';
  role: 'main' | 'sub' | 'script' | 'skill';
  name: string;
  /** true = gate attribution from agent-transcripts / progress.jsonl; false/undefined = static estimate */
  observed?: boolean;
  /** Tooltip describing where the name came from (set when measured). */
  detail?: string;
}

export interface GateActorInfo {
  rows: GateActorRow[];
}

/** Internal session row (not shown in dropdown; used for member discovery). */
export interface SessionListItem {
  id: string;
  label: string;
  startedAt?: string;
  promptCount: number;
  hasTracker: boolean;
  campaignHint?: string;
  lastActivityMs: number;
  /** false = progress/turns only (no `{id}.json` state file). */
  hasStateJson: boolean;
}

/** Dropdown item: one in-progress workflow (= one campaign / report). */
export interface CampaignListItem {
  /** report/artifact campaign slug, or `__bootstrap__{sessionId}` before evidence exists. */
  slug: string;
  /** UI label (usually slug; bootstrap uses `— Step① 調査中 —`). */
  label: string;
  reportPath?: string;
  /** Report, Step① pending, Step②–④ artifact-only, or pre-artifact bootstrap. */
  kind: 'report' | 'step1-pending' | 'artifact-pending' | 'step1-bootstrap';
  lastActivityMs: number;
  primarySessionId?: string;
  memberSessionIds?: string[];
}

export interface ReviewGroupCounts {
  total: number;
  done: number;
  pending: number;
}

export interface ReviewGroupProgress {
  must: ReviewGroupCounts;
  should: ReviewGroupCounts;
  none: ReviewGroupCounts;
}

export interface ExtensionStatePayload {
  workflowId: WorkflowId | null;
  gateStates: Record<string, GateStatus>;
  /** Per-gate execution evidence (DONE / SKIP / INFER …), separate from progress. */
  gateExecution: Record<string, GateExecutionStatus>;
  /** Per-gate actor display (MAIN/SUB + SCRIPT/SKILL). */
  gateActors: Record<string, GateActorInfo>;
  stream: StreamEvent[];
  /**
   * Fine-grained progress.jsonl events for the gate-log drawer only.
   * Shell status is pass|fail|active from banners / exit_code.
   * Never merge into `stream` for DONE (contracts own DONE); stream may still
   * carry shell pass/fail rows for the Live table.
   */
  detailEvents: StreamEvent[];
  meta: StateMeta;
  catalogs: Record<WorkflowId, WorkflowMeta>;
  campaigns: CampaignListItem[];
  selectedCampaignSlug: string | null;
  restoredFromLog?: boolean;
  /** Auto-follow prompt sessions (`follow`) or manual pin (`pin`). */
  followMode: SessionFollowMode;
  /** Step ⑤ group counts from `{slug}-review.md`. Omitted when parse failed / absent. */
  reviewGroupProgress?: ReviewGroupProgress;
}

export type FlowLogTrigger = 'detect' | 'select' | 'refresh';

export interface FlowLogEntry {
  ts: string;
  /** @deprecated Prefer campaignSlug; kept for migration / debug. */
  sessionId?: string;
  /** Campaign primary key for flow-logs/{campaignSlug}.jsonl */
  campaignSlug: string;
  primarySessionId?: string;
  workflowId: WorkflowId | null;
  gateStates: Record<string, GateStatus>;
  gateExecution?: Record<string, GateExecutionStatus>;
  gateActors?: Record<string, GateActorInfo>;
  meta: StateMeta;
  stream: StreamEvent[];
  trigger: FlowLogTrigger;
}

/** One row in a gate's event log drawer. */
export interface GateLogEvent {
  /** ISO timestamp when known, else a clock string from the stream event. */
  ts?: string;
  kind: 'state' | 'execution' | 'stream' | 'subagent' | 'script' | 'skill';
  label: string;
  detail?: string;
  status?: GateExecutionStatus | 'info';
}

export interface GateLogPayload {
  gateId: string;
  gateName: string;
  gateType?: string;
  phaseLabel?: string;
  skill?: string;
  state?: GateStatus;
  execution?: GateExecutionStatus;
  actors: GateActorRow[];
  /**
   * @deprecated Webview drawer body uses `ExtensionStatePayload.detailEvents` only.
   * `events` remains for header/metadata builders; do not drive the timeline from it.
   */
  events: GateLogEvent[];
  /** Primary session the log was built for (null = nothing selected). */
  sessionId: string | null;
}

export type HostToWebviewMessage =
  | { type: 'init'; payload: ExtensionStatePayload }
  | { type: 'state'; payload: ExtensionStatePayload }
  | { type: 'gateLog'; payload: GateLogPayload };

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'selectCampaign'; campaignSlug: string | null }
  | { type: 'followActive' }
  | { type: 'openGateLog'; gateId: string }
  | { type: 'closeGateLog' };
