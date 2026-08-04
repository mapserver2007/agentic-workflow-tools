import * as vscode from 'vscode';
import * as path from 'path';
import { ORCH_STEP_ACTIVE, ORCH_STEP_PHASES, buildCatalogs } from './catalogs';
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
  maintenanceDocsGlob: string;
  gotchasPath: string;
}

export function readPathConfig(): PathConfig {
  const cfg = vscode.workspace.getConfiguration('workflowProgress');
  return {
    reportsGlob: cfg.get<string>('reportsGlob', 'docs/agent-tasks/reports/*.md'),
    artifactsGlob: cfg.get<string>('artifactsGlob', '.cursor/.artifacts/*--step*.md'),
    maintenanceDocsGlob: cfg.get<string>('maintenanceDocsGlob', 'docs/agent-tasks/maintenance-docs/*.md'),
    gotchasPath: cfg.get<string>('gotchasPath', 'docs/GOTCHAS.md'),
  };
}

function emptyMeta(): StateMeta {
  return {
    campaign: '—',
    report: '—',
    phase: '—',
    phaseSub: '—',
    gate: '—',
    skill: '—',
    waitForUser: false,
    aiProcessing: 'ワークフローを検出待ち…',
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
  };
}

interface DetectResult {
  workflowId: WorkflowId | null;
  gateStates: Record<string, GateStatus>;
  meta: StateMeta;
  stream: StreamEvent[];
}

async function detectMdocs(
  catalogs: Record<WorkflowId, WorkflowMeta>,
  paths: PathConfig,
): Promise<DetectResult | null> {
  const files = (await findFiles(paths.maintenanceDocsGlob)).filter((u) => !isArchivePath(u.fsPath));
  const pending: vscode.Uri[] = [];
  for (const uri of files) {
    const text = await readText(uri);
    if (!text) continue;
    const fm = parseFrontMatter(text);
    const status = (fm.status || 'pending').toLowerCase();
    if (status !== 'done') pending.push(uri);
  }
  if (!pending.length) return null;

  const metaWf = catalogs.mdocs;
  const states = pendingStates(metaWf);
  markPhasesDone(states, metaWf, ['pre', 'p1']);
  states['md-read'] = 'done';
  states['md-judge'] = 'done';
  states['md-scale'] = 'done';
  states['md-approve'] = 'wait';

  const first = pending[0];
  const name = basenameNoExt(first.fsPath);
  const stream = pending.slice(0, 8).map((u) =>
    streamFromUri(u, '② 判定', '修正候補承認', 'maintenance-docs-workflow', 'wait'),
  );

  return {
    workflowId: 'mdocs',
    gateStates: states,
    meta: {
      campaign: name,
      report: vscode.workspace.asRelativePath(first),
      phase: '② 判定',
      phaseSub: '修正候補承認',
      gate: '修正候補承認',
      skill: 'maintenance-docs-workflow',
      waitForUser: true,
      nextAction: '修正候補リストを確認し、反映対象を承認してください。',
      modelRole: 'main',
      model: '—',
    },
    stream,
  };
}

function parseStepFromArtifact(fsPath: string): number | null {
  const m = /--step(\d+)\.md$/i.exec(path.basename(fsPath));
  return m ? Number(m[1]) : null;
}

async function detectOrchestrator(
  catalogs: Record<WorkflowId, WorkflowMeta>,
  paths: PathConfig,
): Promise<DetectResult | null> {
  const reports = (await findFiles(paths.reportsGlob)).filter((u) => !isArchivePath(u.fsPath));
  if (!reports.length) return null;

  const artifacts = await findFiles(paths.artifactsGlob);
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
    // envelope complete ⇒ treat current step gates as done and tip next wait if known
    const phase = metaWf.catalog.find((p) => p.label.startsWith(active.phase.slice(0, 1)) || p.id === `s${maxStep}`);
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
  const stream: StreamEvent[] = [
    streamFromUri(report, active.phase, active.gate, 'workflow-orchestrator', active.wait ? 'wait' : 'active'),
  ];
  if (latestArtifact) {
    stream.push(
      streamFromUri(
        latestArtifact,
        `Step ${maxStep}`,
        `envelope step${maxStep}`,
        'session-handover',
        activeStatus === 'complete' ? 'pass' : 'active',
      ),
    );
  }

  return {
    workflowId: 'orchestrator',
    gateStates: states,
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
    },
    stream,
  };
}

async function detectGotchas(
  catalogs: Record<WorkflowId, WorkflowMeta>,
  paths: PathConfig,
): Promise<DetectResult | null> {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders?.length) return null;
  const uri = vscode.Uri.joinPath(folders[0].uri, paths.gotchasPath);
  const text = await readText(uri);
  if (!text) return null;

  // Unsublimated entries: bullet lines that are not struck through
  const entries = text.split(/\r?\n/).filter((line) => /^\s*-\s+/.test(line) && !/~~/.test(line));
  if (entries.length === 0) return null;

  // Weak signal: only surface gotchas when file was recently touched OR no other WF
  // Caller uses this only as fallback (priority 3).

  const metaWf = catalogs.gotchas;
  const states = pendingStates(metaWf);
  markPhasesDone(states, metaWf, ['pre', 'p1']);
  states['gt-classify'] = 'done';
  states['gt-prior'] = 'done';
  states['gt-approve'] = 'wait';

  return {
    workflowId: 'gotchas',
    gateStates: states,
    meta: {
      campaign: 'GOTCHAS',
      report: paths.gotchasPath,
      phase: '② 判定',
      phaseSub: '修復候補承認',
      gate: '修復候補承認',
      skill: 'maintenance-gotchas-workflow',
      waitForUser: true,
      nextAction: '修復候補リストを確認し、実行対象を承認してください。',
      modelRole: 'main',
      model: '—',
    },
    stream: [
      streamFromUri(uri, '② 判定', '修復候補承認', 'maintenance-gotchas-workflow', 'wait'),
    ],
  };
}

export async function detectWorkspaceState(forceEmpty = false): Promise<ExtensionStatePayload> {
  const catalogs = buildCatalogs();
  if (forceEmpty) {
    return {
      workflowId: null,
      gateStates: {},
      stream: [],
      meta: emptyMeta(),
      catalogs,
    };
  }

  const paths = readPathConfig();
  const mdocs = await detectMdocs(catalogs, paths);
  if (mdocs) {
    return { ...mdocs, catalogs };
  }
  const orch = await detectOrchestrator(catalogs, paths);
  if (orch) {
    return { ...orch, catalogs };
  }
  const gotchas = await detectGotchas(catalogs, paths);
  if (gotchas) {
    return { ...gotchas, catalogs };
  }

  return {
    workflowId: null,
    gateStates: {},
    stream: [],
    meta: emptyMeta(),
    catalogs,
  };
}
