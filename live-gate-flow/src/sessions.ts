import * as vscode from 'vscode';
import * as path from 'path';
import { readPathConfig } from './detect';
import type { SessionListItem } from './types';

const SESSION_ID_RE = /^[A-Za-z0-9._-]+$/;
const REPORT_SLUG_RE = /(?:docs\/agent-tasks\/reports\/|reports\/)([A-Za-z0-9._-]+)\.md/gi;

interface SessionStateJson {
  session_id?: string;
  started_at_iso?: string;
  prompt_count?: number;
  last_compact_at?: number | null;
}

function workspaceRoot(): vscode.Uri | null {
  return vscode.workspace.workspaceFolders?.[0]?.uri ?? null;
}

function isSessionStateFile(name: string): boolean {
  if (!name.endsWith('.json')) return false;
  const base = name.slice(0, -5);
  if (base.includes('.')) return false;
  return SESSION_ID_RE.test(base);
}

function shortId(id: string): string {
  if (id.length <= 12) return id;
  return `${id.slice(0, 8)}…${id.slice(-4)}`;
}

async function statMtimeMs(uri: vscode.Uri): Promise<number> {
  try {
    const st = await vscode.workspace.fs.stat(uri);
    return st.mtime;
  } catch {
    return 0;
  }
}

async function readText(uri: vscode.Uri): Promise<string | null> {
  try {
    const data = await vscode.workspace.fs.readFile(uri);
    return Buffer.from(data).toString('utf8');
  } catch {
    return null;
  }
}

function extractReportSlug(text: string): string | undefined {
  const matches = [...text.matchAll(REPORT_SLUG_RE)];
  if (!matches.length) return undefined;
  return matches[matches.length - 1][1];
}

function buildSessionLabel(
  id: string,
  promptCount: number,
  hasTracker: boolean,
  campaignHint?: string,
): string {
  const parts = [shortId(id), `p${promptCount}`];
  if (hasTracker) parts.push('tracker');
  if (campaignHint) parts.push(campaignHint);
  return parts.join(' · ');
}

/** List Cursor sessions from `.cursor/.session/{session_id}.json`. */
export async function listSessions(): Promise<SessionListItem[]> {
  const root = workspaceRoot();
  if (!root) return [];

  const paths = readPathConfig();
  const sessionDir = vscode.Uri.joinPath(root, paths.sessionDir);
  const pattern = new vscode.RelativePattern(sessionDir, '*.json');

  let files: vscode.Uri[];
  try {
    files = await vscode.workspace.findFiles(pattern, null, 100);
  } catch {
    return [];
  }

  const items: SessionListItem[] = [];

  for (const uri of files) {
    const name = path.basename(uri.fsPath);
    if (!isSessionStateFile(name)) continue;

    const id = name.slice(0, -5);
    const text = await readText(uri);
    if (!text) continue;

    let state: SessionStateJson = {};
    try {
      state = JSON.parse(text) as SessionStateJson;
    } catch {
      /* use defaults */
    }

    const trackingUri = vscode.Uri.joinPath(root, paths.trackingDir, `tracker-${id}.md`);
    let hasTracker = false;
    try {
      await vscode.workspace.fs.stat(trackingUri);
      hasTracker = true;
    } catch {
      hasTracker = false;
    }

    const turnsUri = vscode.Uri.joinPath(sessionDir, `${id}.turns.jsonl`);
    const stateMtime = await statMtimeMs(uri);
    const turnsMtime = await statMtimeMs(turnsUri);
    const trackerMtime = hasTracker ? await statMtimeMs(trackingUri) : 0;
    const lastActivityMs = Math.max(stateMtime, turnsMtime, trackerMtime);

    const campaignHint = await resolveCampaignSlug(id);

    items.push({
      id,
      label: buildSessionLabel(id, state.prompt_count ?? 0, hasTracker, campaignHint),
      startedAt: state.started_at_iso,
      promptCount: state.prompt_count ?? 0,
      hasTracker,
      campaignHint,
      lastActivityMs,
    });
  }

  items.sort((a, b) => b.lastActivityMs - a.lastActivityMs);
  return items;
}

/** Resolve orchestrator campaign slug from tracker / handoff / step envelopes. */
export async function resolveCampaignSlug(sessionId: string): Promise<string | undefined> {
  const root = workspaceRoot();
  if (!root || !SESSION_ID_RE.test(sessionId)) return undefined;

  const paths = readPathConfig();
  const trackingUri = vscode.Uri.joinPath(root, paths.trackingDir, `tracker-${sessionId}.md`);
  const handoffUri = vscode.Uri.joinPath(root, paths.sessionDir, `handoff-${sessionId}.md`);

  const trackerText = await readText(trackingUri);
  if (trackerText) {
    const slug = extractReportSlug(trackerText);
    if (slug) return slug;
  }

  const handoffText = await readText(handoffUri);
  if (handoffText) {
    const slug = extractReportSlug(handoffText);
    if (slug) return slug;
  }

  // Fallback: step2 envelope report_path for any slug (best-effort)
  const artifacts = await vscode.workspace.findFiles(
    new vscode.RelativePattern(root, paths.artifactsGlob),
    null,
    200,
  );
  for (const uri of artifacts) {
    const base = path.basename(uri.fsPath);
    const m = /^(.+)--step2\.md$/i.exec(base);
    if (!m) continue;
    const text = await readText(uri);
    if (!text) continue;
    const fm = parseFrontMatterSimple(text);
    const rp = fm.report_path;
    if (rp) {
      const slug = extractReportSlug(rp) ?? path.basename(rp, '.md');
      if (slug) return slug;
    }
  }

  return undefined;
}

function parseFrontMatterSimple(text: string): Record<string, string> {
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

const ORCHESTRATOR_SKILL_RE = /\/workflow-orchestrator\b/;

/**
 * Scan early turns.jsonl prompts for `/workflow-orchestrator`.
 * Used only for Step ① bootstrap when flow log is empty and reports are not ready.
 */
export async function inferOrchestratorFromTurns(
  sessionId: string,
): Promise<{ matched: boolean; hint?: string }> {
  const root = workspaceRoot();
  if (!root || !SESSION_ID_RE.test(sessionId)) return { matched: false };

  const paths = readPathConfig();
  const turnsUri = vscode.Uri.joinPath(root, paths.sessionDir, `${sessionId}.turns.jsonl`);
  const text = await readText(turnsUri);
  if (!text) return { matched: false };

  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 40);
  for (const line of lines) {
    let blob = line;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      blob = JSON.stringify(obj);
    } catch {
      /* raw line */
    }
    if (ORCHESTRATOR_SKILL_RE.test(blob)) {
      return {
        matched: true,
        hint: vscode.workspace.asRelativePath(turnsUri),
      };
    }
  }
  return { matched: false };
}
