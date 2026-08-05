import * as vscode from 'vscode';
import * as path from 'path';
import { ORCH_STEP_ACTIVE, ORCH_STEP_PHASES, buildCatalogs } from './catalogs';
import { resolveGateExecution, type GateExecutionContext } from './gateExecution';
import type {
  ExtensionStatePayload,
  GateStatus,
  StateMeta,
  StreamEvent,
  WorkflowId,
  WorkflowMeta,
} from './types';

export interface PathConfig {
  reportsGlob: string;
  artifactsGlob: string;
  sessionDir: string;
  trackingDir: string;
}

export function readPathConfig(): PathConfig {
  const cfg = vscode.workspace.getConfiguration('workflowProgress');
  return {
    reportsGlob: cfg.get<string>('reportsGlob', 'docs/agent-tasks/reports/*.md'),
    artifactsGlob: cfg.get<string>('artifactsGlob', '.cursor/.artifacts/*--*.md'),
    sessionDir: cfg.get<string>('sessionDir', '.cursor/.session'),
    trackingDir: cfg.get<string>('trackingDir', '.cursor/.tracking'),
  };
}

function pendingStates(meta: WorkflowMeta): Record<string, GateStatus> {
  const states: Record<string, GateStatus> = {};
  const skip = new Set(meta.skip);
  for (const phase of meta.catalog) {
    for (const g of phase.gates) {
      states[g.id] = skip.has(g.id) ? 'skipped' : 'pending';
    }
  }
  return states;
}

function markPhasesDone(
  states: Record<string, GateStatus>,
  meta: WorkflowMeta,
  phaseIds: string[],
): void {
  const skip = new Set(meta.skip);
  for (const id of phaseIds) {
    const phase = meta.catalog.find((p) => p.id === id);
    if (!phase) continue;
    for (const g of phase.gates) {
      if (!skip.has(g.id)) states[g.id] = 'done';
    }
  }
}

function parseFrontMatter(text: string): Record<string, string> {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const out: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    out[kv[1]] = kv[2].replace(/^["']|["']$/g, '').trim();
  }
  return out;
}

function basenameNoExt(fsPath: string): string {
  return path.basename(fsPath, path.extname(fsPath));
}

function isArchivePath(fsPath: string): boolean {
  return /[/\\]archives[/\\]/.test(fsPath);
}

async function findFiles(glob: string): Promise<vscode.Uri[]> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders?.length) return [];
  return vscode.workspace.findFiles(new vscode.RelativePattern(folders[0], glob), null, 200);
}

async function readText(uri: vscode.Uri): Promise<string | null> {
  try {
    const data = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(data).toString('utf8');
  } catch {
    return null;
  }
}

function fmtTs(d = new Date()): string {
  const h = String(d.getHours()).padStart(2, '0');
  const m = String(d.getMinutes()).padStart(2, '0');
  const s = String(d.getSeconds()).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function streamFromUri(
  uri: vscode.Uri,
  step: string,
  gate: string,
  skill: string,
  status: StreamEvent['status'] = 'pass',
  gateId?: string | null,
): StreamEvent {
  return {
    ts: fmtTs(),
    step,
    gate,
    skill,
    prompt: vscode.workspace.asRelativePath(uri),
    status,
    modelRole: 'script',
    model: 'fs-watcher',
    gateId: gateId ?? null,
  };
}

function sessionLabelOf(sessionId: string): string {
  return sessionId.length <= 12 ? sessionId : `${sessionId.slice(0, 8)}…`;
}

type DetectCore = Omit<ExtensionStatePayload, 'sessions' | 'selectedSessionId'>;

function attachGateExecution(
  core: Omit<DetectCore, 'gateExecution'>,
  ctx: Omit<GateExecutionContext, 'gateStates' | 'stream'>,
): DetectCore {
  const gateExecution = resolveGateExecution({
    ...ctx,
    gateStates: core.gateStates,
    stream: core.stream,
  });
  return { ...core, gateExecution };
}

function parseStepFromArtifact(fsPath: string): number | null {
  const m = /--step(\d+)\.md$/i.exec(path.basename(fsPath));
  return m ? Number(m[1]) : null;
}

async function detectOrchestrator(
  catalogs: Record<WorkflowId, WorkflowMeta>,
  paths: PathConfig,
  sessionId: string,
  campaignSlug: string,
): Promise<DetectCore | null> {
  let reports = (await findFiles(paths.reportsGlob)).filter((u) => !isArchivePath(u.fsPath));
  reports = reports.filter((u) => basenameNoExt(u.fsPath) === campaignSlug);
  if (!reports.length) return null;

  const allArtifacts = await findFiles(paths.artifactsGlob);
  const artifacts = allArtifacts.filter((u) =>
    path.basename(u.fsPath).startsWith(`${campaignSlug}--`),
  );
  let maxStep = 0;
  let activeStatus = 'incomplete';
  let latestArtifact: vscode.Uri | null = null;

  for (const uri of artifacts) {
    const step = parseStepFromArtifact(uri.fsPath);
    if (step == null) continue;
    if (step >= maxStep) {
      maxStep = step;
      latestArtifact = uri;
      const text = await readText(uri);
      if (text) {
        const fm = parseFrontMatter(text);
        activeStatus = (fm.status || 'incomplete').toLowerCase();
      }
    }
  }

  if (maxStep === 0) maxStep = 2; // report exists ⇒ at least Step ②

  const metaWf = catalogs.orchestrator;
  const states = pendingStates(metaWf);
  const donePhases = ORCH_STEP_PHASES[maxStep] || ORCH_STEP_PHASES[1];
  markPhasesDone(states, metaWf, donePhases);

  const active = ORCH_STEP_ACTIVE[maxStep] || ORCH_STEP_ACTIVE[2];
  if (activeStatus === 'complete' && maxStep < 6) {
    const phase = metaWf.catalog.find(
      (p) => p.label.startsWith(active.phase.slice(0, 1)) || p.id === `s${maxStep}`,
    );
    if (phase) {
      for (const g of phase.gates) {
        if (!metaWf.skip.includes(g.id)) states[g.id] = 'done';
      }
    }
  }

  const tipGate = active.gate;
  if (states[tipGate] !== 'skipped') {
    states[tipGate] = active.wait ? 'wait' : 'active';
  }

  const report = reports[0];
  const campaign = basenameNoExt(report.fsPath);
  const label = sessionLabelOf(sessionId);
  const artifactBasenames = artifacts.map((u) => path.basename(u.fsPath));
  const sessionItem = (await findFiles(`${paths.sessionDir}/${sessionId}.json`)).length > 0;
  const trackerItem =
    (await findFiles(`${paths.trackingDir}/tracker-${sessionId}.md`)).length > 0;

  const stream: StreamEvent[] = [
    streamFromUri(
      report,
      active.phase,
      active.gate,
      'workflow-orchestrator',
      active.wait ? 'wait' : 'active',
      'report',
    ),
  ];
  if (latestArtifact) {
    const step = parseStepFromArtifact(latestArtifact.fsPath);
    stream.push(
      streamFromUri(
        latestArtifact,
        `Step ${maxStep}`,
        `envelope step${maxStep}`,
        'session-handover',
        activeStatus === 'complete' ? 'pass' : 'active',
        step === 1 ? 's1-env' : step === 2 ? 'g2r' : step === 3 ? 'rec3' : step === 4 ? 'rec4' : null,
      ),
    );
  }

  const coreBase: Omit<DetectCore, 'gateExecution'> = {
    workflowId: 'orchestrator',
    gateStates: states,
    stream,
    meta: {
      campaign,
      report: vscode.workspace.asRelativePath(report),
      phase: active.phase,
      phaseSub: active.wait ? 'ユーザー待ち' : '実行中',
      gate: tipGate,
      skill: 'workflow-orchestrator',
      waitForUser: !!active.wait,
      nextAction: active.wait
        ? '次の明示指示（実装開始 / レビュー開始 等）を待っています。'
        : undefined,
      aiProcessing: active.wait ? undefined : `${active.phase} を進行中…`,
      modelRole: 'main',
      model: '—',
      sessionId,
      sessionLabel: label,
    },
    catalogs,
  };

  return attachGateExecution(coreBase, {
    workflowId: 'orchestrator',
    meta: metaWf,
    artifactBasenames,
    campaignSlug: campaign,
    hasReport: true,
    hasSessionJson: sessionItem,
    hasTracker: trackerItem,
  });
}

/** Session-scoped orchestrator progress. Returns null when no matching report. */
export async function detectOrchestratorProgress(
  sessionId: string,
  campaignSlug: string,
): Promise<DetectCore | null> {
  if (!campaignSlug) return null;
  const catalogs = buildCatalogs();
  const paths = readPathConfig();
  return detectOrchestrator(catalogs, paths, sessionId, campaignSlug);
}

/** Build Step ① snapshot when turns.jsonl shows /workflow-orchestrator and reports are not ready yet. */
export function buildOrchestratorStep1Snapshot(
  sessionId: string,
  turnsHint?: string,
): DetectCore {
  const catalogs = buildCatalogs();
  const metaWf = catalogs.orchestrator;
  const states = pendingStates(metaWf);
  markPhasesDone(states, metaWf, ORCH_STEP_PHASES[1]);
  const active = ORCH_STEP_ACTIVE[1];
  if (states[active.gate] !== 'skipped') {
    states[active.gate] = 'active';
  }
  const label = sessionLabelOf(sessionId);
  const meta: StateMeta = {
    campaign: '—',
    report: '—',
    phase: active.phase,
    phaseSub: '実行中',
    gate: active.gate,
    skill: 'workflow-orchestrator',
    waitForUser: false,
    aiProcessing: `${active.phase} を進行中…（reports 未作成）`,
    modelRole: 'main',
    model: '—',
    sessionId,
    sessionLabel: label,
  };
  const stream: StreamEvent[] = [
    {
      ts: fmtTs(),
      step: active.phase,
      gate: active.gate,
      skill: 'workflow-orchestrator',
      prompt: turnsHint || `${sessionId}.turns.jsonl`,
      status: 'active',
      modelRole: 'script',
      model: 'turns-bootstrap',
      gateId: 'exit1',
    },
  ];
  const coreBase: Omit<DetectCore, 'gateExecution'> = {
    workflowId: 'orchestrator',
    gateStates: states,
    meta,
    stream,
    catalogs,
  };
  return attachGateExecution(coreBase, {
    workflowId: 'orchestrator',
    meta: metaWf,
    artifactBasenames: [],
    campaignSlug: '',
    hasReport: false,
    hasSessionJson: true,
    hasTracker: false,
  });
}
