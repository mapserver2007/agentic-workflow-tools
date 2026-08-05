/** Shared types for Host ↔ Webview messaging and detection state. */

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

export interface StreamEvent {
  ts: string;
  step: string;
  gate: string;
  skill: string;
  prompt: string;
  status?: 'pass' | 'wait' | 'fail' | 'active';
  modelRole?: 'main' | 'sub' | 'script';
  model?: string;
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
  modelRole?: string;
  model?: string;
  sessionId?: string;
  sessionLabel?: string;
}

export interface SessionListItem {
  id: string;
  label: string;
  startedAt?: string;
  promptCount: number;
  hasTracker: boolean;
  campaignHint?: string;
  lastActivityMs: number;
}

export interface ExtensionStatePayload {
  workflowId: WorkflowId | null;
  gateStates: Record<string, GateStatus>;
  /** Per-gate execution evidence (DONE / SKIP / INFER …), separate from progress. */
  gateExecution: Record<string, GateExecutionStatus>;
  stream: StreamEvent[];
  meta: StateMeta;
  catalogs: Record<WorkflowId, WorkflowMeta>;
  sessions: SessionListItem[];
  selectedSessionId: string | null;
  restoredFromLog?: boolean;
}

export type FlowLogTrigger = 'detect' | 'select' | 'refresh';

export interface FlowLogEntry {
  ts: string;
  sessionId: string;
  workflowId: WorkflowId | null;
  campaignSlug?: string;
  gateStates: Record<string, GateStatus>;
  gateExecution?: Record<string, GateExecutionStatus>;
  meta: StateMeta;
  stream: StreamEvent[];
  trigger: FlowLogTrigger;
}

export type HostToWebviewMessage =
  | { type: 'init'; payload: ExtensionStatePayload }
  | { type: 'state'; payload: ExtensionStatePayload };

export type WebviewToHostMessage =
  | { type: 'ready' }
  | { type: 'refresh' }
  | { type: 'selectSession'; sessionId: string | null };
