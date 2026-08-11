import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import type { GateDef } from './types';
import { gatesForCommand, shortCommand } from './gateCommandMap';
import {
  clearProgressCache,
  gatesForSubagentText,
  loadProgressEvidence,
  progressLogMtime,
  type ProgressEvidence,
  type ProgressSubagentRun,
} from './progressLog';

export interface ActorEvidence {
  /** gateId → SUB 実測（subagent step から） */
  subGates: Record<string, { step: number; source: string }>;
  /** MAIN が処理した gateId */
  mainGates: Set<string>;
  /** gateId → 実行されたスクリプトコマンドと、その実行主体モデル */
  scriptRuns: Record<
    string,
    {
      command: string;
      actor: 'main' | 'sub';
      actorModel?: string;
      actorDetail?: string;
      subagentId?: string;
    }
  >;
  /** gateId → MAIN が読んだ skill */
  skillRuns: Record<string, { skill: string }>;
  /** MAIN 実測モデル（progress.jsonl） */
  mainModel?: string;
  mainModelDetail?: string;
  /** gateId → SUB 実測モデル（progress.jsonl） */
  subModels: Record<string, { name: string; detail?: string }>;
}

interface CacheEntry {
  fingerprint: string;
  evidence: ActorEvidence;
}

const cache = new Map<string, CacheEntry>();

const SKILL_MD_RE = /[/\\]\.cursor[/\\]skills[/\\]([^/\\]+)[/\\]SKILL\.md$/i;

function emptyEvidence(): ActorEvidence {
  return {
    subGates: {},
    mainGates: new Set(),
    scriptRuns: {},
    skillRuns: {},
    subModels: {},
  };
}

/** Cursor project slug from workspace fsPath (non-alnum → `-`, strip leading `-`). */
export function projectSlugFromFsPath(fsPath: string): string {
  return fsPath.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+/, '').replace(/-+$/, '');
}

/** Parent of the per-session transcript dir (exists before the session folder). */
export function resolveTranscriptRoot(): string | null {
  const cfg = vscode.workspace.getConfiguration('workflowProgress');
  const override = cfg.get<string>('transcriptRoot', '')?.trim();
  if (override) return override;

  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) return null;
  const slug = projectSlugFromFsPath(folder.uri.fsPath);
  return path.join(os.homedir(), '.cursor', 'projects', slug, 'agent-transcripts');
}

/** Absolute dir for a session's agent-transcripts (outside workspace). */
export function resolveTranscriptSessionDir(sessionId: string): string | null {
  if (!sessionId || !/^[A-Za-z0-9._-]+$/.test(sessionId)) return null;
  const root = resolveTranscriptRoot();
  if (!root) return null;
  return path.join(root, sessionId);
}

async function readTextFile(uri: vscode.Uri): Promise<string | null> {
  try {
    const data = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(data).toString('utf8');
  } catch {
    return null;
  }
}

async function statMtime(uri: vscode.Uri): Promise<number> {
  try {
    const st = await vscode.workspace.fs.stat(uri);
    return st.mtime;
  } catch {
    return 0;
  }
}

function parseToolUses(text: string): Array<{ name: string; input: Record<string, unknown> }> {
  const out: Array<{ name: string; input: Record<string, unknown> }> = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;
    const message = (obj as { message?: { content?: unknown } }).message;
    const content = message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (!block || typeof block !== 'object') continue;
      const b = block as { type?: string; name?: string; input?: Record<string, unknown> };
      if (b.type !== 'tool_use' || !b.name) continue;
      out.push({ name: b.name, input: b.input ?? {} });
    }
  }
  return out;
}

function firstUserText(text: string): string {
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed) as {
        role?: string;
        message?: { content?: unknown };
      };
      if (obj.role !== 'user') continue;
      const content = obj.message?.content;
      if (typeof content === 'string') return content;
      if (Array.isArray(content)) {
        return content
          .map((c) =>
            c && typeof c === 'object' && (c as { type?: string }).type === 'text'
              ? String((c as { text?: string }).text ?? '')
              : '',
          )
          .join('\n');
      }
    } catch {
      /* skip */
    }
  }
  return '';
}

function applyShell(
  evidence: ActorEvidence,
  cmd: string,
  actor: 'main' | 'sub',
  actorModel?: string,
  actorDetail?: string,
  subagentId?: string,
): void {
  const gates = gatesForCommand(cmd);
  if (!gates.length) return;
  const label = shortCommand(cmd);
  for (const gateId of gates) {
    if (actor === 'main') evidence.mainGates.add(gateId);
    evidence.scriptRuns[gateId] = {
      command: label,
      actor,
      actorModel,
      actorDetail,
      subagentId,
    };
    // Keep full command for tooltip via longer storage when useful
    if (cmd.trim().length > label.length) {
      evidence.scriptRuns[gateId] = {
        command: cmd.trim(),
        actor,
        actorModel,
        actorDetail,
        subagentId,
      };
    }
  }
}

function applySkillRead(
  evidence: ActorEvidence,
  filePath: string,
  gates: GateDef[] | undefined,
): void {
  const m = SKILL_MD_RE.exec(filePath.replace(/\\/g, '/'));
  if (!m) return;
  const skill = m[1];
  if (!gates?.length) return;
  for (const g of gates) {
    if (g.skill === skill) {
      evidence.skillRuns[g.id] = { skill };
      evidence.mainGates.add(g.id);
    }
  }
}

/**
 * Attribute a dispatched subagent to gates.
 * The artifact path in the task text (`--step1-normalize.md` …) is more precise
 * than the `Step ①` heading, so gate mapping is shared with the progress log reader.
 */
function applySubDispatch(evidence: ActorEvidence, text: string, source: string): void {
  const { gates, step } = gatesForSubagentText(text);
  for (const gateId of gates) {
    evidence.subGates[gateId] = { step: step ?? 0, source };
  }
}

function fmtClock(at?: string): string {
  if (!at) return '';
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return '';
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function describeMainModel(p: ProgressEvidence): string {
  const when = fmtClock(p.mainAt);
  const origin = [p.mainKind, when].filter(Boolean).join(' ');
  const base = `実測 progress.jsonl${origin ? `（${origin}）` : ''}`;
  return p.mainSelection && p.mainSelection !== p.mainModel
    ? `${base} · 選択 ${p.mainSelection}`
    : base;
}

function describeSubRun(run: ProgressSubagentRun): string {
  const when = fmtClock(run.at);
  const origin = [run.subagentType, when].filter(Boolean).join(' ');
  let out = `実測 progress.jsonl（subagent${origin ? ` ${origin}` : ''}）`;
  if (run.status) {
    const secs = run.durationMs != null ? ` ${Math.round(run.durationMs / 1000)}s` : '';
    out += ` · ${run.status}${secs}`;
  }
  return out;
}

/** Overlay observed models from progress.jsonl onto transcript-derived evidence. */
function applyProgressEvidence(evidence: ActorEvidence, p: ProgressEvidence): void {
  if (p.mainModel) {
    evidence.mainModel = p.mainModel;
    evidence.mainModelDetail = describeMainModel(p);
  }
  for (const run of p.subagents) {
    for (const gateId of run.gateIds) {
      evidence.subModels[gateId] = { name: run.model, detail: describeSubRun(run) };
      if (!evidence.subGates[gateId]) {
        evidence.subGates[gateId] = { step: run.step ?? 0, source: 'progress.jsonl' };
      }
    }
  }
  for (const [gateId, script] of Object.entries(evidence.scriptRuns)) {
    if (script.actor === 'main' && p.mainModel) {
      script.actorModel = p.mainModel;
      script.actorDetail = describeMainModel(p);
      continue;
    }
    if (script.actor !== 'sub') continue;
    const run =
      p.subagents.find((candidate) => candidate.id && candidate.id === script.subagentId) ??
      p.subagents.find((candidate) => candidate.gateIds.includes(gateId));
    if (run) {
      script.actorModel = run.model;
      script.actorDetail = describeSubRun(run);
    }
  }
}

async function fingerprintDir(sessionDir: string): Promise<string> {
  const dirUri = vscode.Uri.file(sessionDir);
  const parentName = path.basename(sessionDir);
  const parentUri = vscode.Uri.joinPath(dirUri, `${parentName}.jsonl`);
  const parts = [`p:${await statMtime(parentUri)}`];
  try {
    const subDir = vscode.Uri.joinPath(dirUri, 'subagents');
    const entries = await vscode.workspace.fs.readDirectory(subDir);
    for (const [name, typ] of entries) {
      if (typ !== vscode.FileType.File || !name.endsWith('.jsonl')) continue;
      const mt = await statMtime(vscode.Uri.joinPath(subDir, name));
      parts.push(`${name}:${mt}`);
    }
  } catch {
    /* no subagents */
  }
  return parts.sort().join('|');
}

/**
 * Load MAIN/SUB/SCRIPT/SKILL evidence from Cursor agent-transcripts,
 * overlaid with observed model slugs from `{session_id}.progress.jsonl`.
 * Never throws — parse failures return empty evidence (static fallback).
 */
export async function loadActorEvidence(
  sessionId: string,
  gates?: GateDef[],
): Promise<ActorEvidence> {
  try {
    const sessionDir = resolveTranscriptSessionDir(sessionId);
    const progressMtime = await progressLogMtime(sessionId);
    const fp = `${sessionDir ? await fingerprintDir(sessionDir) : 'no-transcripts'}|prog:${progressMtime}`;
    const cached = cache.get(sessionId);
    if (cached && cached.fingerprint === fp) {
      return cached.evidence;
    }

    const evidence = emptyEvidence();
    const progress = await loadProgressEvidence(sessionId);

    if (sessionDir) {
      const dirUri = vscode.Uri.file(sessionDir);
      const parentUri = vscode.Uri.joinPath(dirUri, `${path.basename(sessionDir)}.jsonl`);
      const parentText = await readTextFile(parentUri);

      if (parentText) {
        for (const tool of parseToolUses(parentText)) {
          const name = tool.name;
          if (name === 'Shell' || name === 'shell') {
            const cmd = String(tool.input.command ?? tool.input.cmd ?? '');
            if (cmd) {
              applyShell(
                evidence,
                cmd,
                'main',
                progress.mainModel,
                progress.mainModel ? describeMainModel(progress) : undefined,
              );
            }
          } else if (name === 'Read' || name === 'ReadFile') {
            const filePath = String(
              tool.input.path ?? tool.input.target_file ?? tool.input.filePath ?? '',
            );
            if (filePath) applySkillRead(evidence, filePath, gates);
          } else if (name === 'Task') {
            const blob = `${tool.input.description ?? ''} ${tool.input.prompt ?? ''}`;
            applySubDispatch(evidence, blob, 'parent-task');
          }
        }
      }

      try {
        const subDir = vscode.Uri.joinPath(dirUri, 'subagents');
        const entries = await vscode.workspace.fs.readDirectory(subDir);
        for (const [name, typ] of entries) {
          if (typ !== vscode.FileType.File || !name.endsWith('.jsonl')) continue;
          const uri = vscode.Uri.joinPath(subDir, name);
          const text = await readTextFile(uri);
          if (!text) continue;
          const subagentId = path.basename(name, '.jsonl');
          const progressRun = progress.subagents.find((run) => run.id === subagentId);
          applySubDispatch(evidence, firstUserText(text), name);
          for (const tool of parseToolUses(text)) {
            if (tool.name === 'Shell' || tool.name === 'shell') {
              const cmd = String(tool.input.command ?? tool.input.cmd ?? '');
              if (cmd) {
                applyShell(
                  evidence,
                  cmd,
                  'sub',
                  progressRun?.model,
                  progressRun ? describeSubRun(progressRun) : undefined,
                  subagentId,
                );
              }
            }
          }
        }
      } catch {
        /* no subagents dir */
      }
    }

    applyProgressEvidence(evidence, progress);

    cache.set(sessionId, { fingerprint: fp, evidence });
    return evidence;
  } catch {
    return emptyEvidence();
  }
}

/** Clear mtime cache (tests / config change). */
export function clearTranscriptCache(): void {
  cache.clear();
  clearProgressCache();
}
