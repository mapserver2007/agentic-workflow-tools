/**
 * Campaign enumeration and session membership (vscode FS wrappers).
 * Pure helpers live in campaignCore.ts (vscode-free).
 */

import * as vscode from 'vscode';
import * as path from 'path';
import { readEvidencePathConfig } from './evidenceContext';
import {
  inferOrchestratorFromTurns,
  listSessions,
  resolveCampaignSlug,
} from './sessions';
import type { CampaignListItem, SessionListItem } from './types';
import { progressLogMtime } from './progressLog';
import {
  BOOTSTRAP_LABEL,
  BOOTSTRAP_PREFIX,
  archivesGlobFrom,
  bootstrapSessionId,
  buildCampaignList,
  extractSlugMentions,
  isBootstrapSlug,
  isValidCampaignSlug,
  makeBootstrapSlug,
  pickPrimarySession,
  pickConcreteHandoffSlug,
  scorePrimarySession,
  type ArtifactSource,
  type BootstrapSource,
  type PrimaryCandidate,
  type ReportSource,
} from './campaignCore';

export {
  BOOTSTRAP_LABEL,
  BOOTSTRAP_PREFIX,
  archivesGlobFrom,
  bootstrapSessionId,
  buildCampaignList,
  extractSlugMentions,
  isBootstrapSlug,
  isValidCampaignSlug,
  makeBootstrapSlug,
  pickPrimarySession,
  pickConcreteHandoffSlug,
  scorePrimarySession,
};
export type { ArtifactSource, BootstrapSource, PrimaryCandidate, ReportSource };

export interface CampaignSessionIndex {
  campaignSlug: string;
  primarySessionId: string | undefined;
  memberSessionIds: string[];
}

function workspaceRoot(): vscode.Uri | null {
  return vscode.workspace.workspaceFolders?.[0]?.uri ?? null;
}

function isArchivePath(fsPath: string): boolean {
  return /[/\\]archives[/\\]/.test(fsPath);
}

async function statMtimeMs(uri: vscode.Uri): Promise<number> {
  try {
    return (await vscode.workspace.fs.stat(uri)).mtime;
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

/** List in-progress campaigns for the dropdown. */
export async function listCampaigns(): Promise<CampaignListItem[]> {
  const root = workspaceRoot();
  if (!root) return [];
  const paths = readEvidencePathConfig();

  const reportUris = (
    await vscode.workspace.findFiles(
      new vscode.RelativePattern(root, paths.reportsGlob),
      null,
      200,
    )
  ).filter((u) => !isArchivePath(u.fsPath));

  const reports: ReportSource[] = [];
  for (const uri of reportUris) {
    const slug = path.basename(uri.fsPath, path.extname(uri.fsPath));
    if (!/^[A-Za-z0-9._-]+$/.test(slug)) continue;
    reports.push({
      slug,
      reportPath: vscode.workspace.asRelativePath(uri),
      mtimeMs: await statMtimeMs(uri),
    });
  }

  const artifactUris = await vscode.workspace.findFiles(
    new vscode.RelativePattern(root, paths.artifactsGlob),
    null,
    300,
  );
  const artifacts: ArtifactSource[] = [];
  for (const uri of artifactUris) {
    artifacts.push({
      basename: path.basename(uri.fsPath),
      mtimeMs: await statMtimeMs(uri),
    });
  }

  const archivedUris = await vscode.workspace.findFiles(
    new vscode.RelativePattern(root, archivesGlobFrom(paths.reportsGlob)),
    null,
    200,
  );
  const archivedSlugs = archivedUris
    .map((u) => path.basename(u.fsPath, path.extname(u.fsPath)))
    .filter((slug) => /^[A-Za-z0-9._-]+$/.test(slug));
  const archived = new Set(archivedSlugs);

  const bootstraps: BootstrapSource[] = [];
  if (!reports.length) {
    const hasStep1 = artifacts.some((a) => {
      const m = /^(.+)--step1(?:-(?:normalize|depth-triage))?\.md$/i.exec(a.basename);
      if (!m) return false;
      return !archived.has(m[1]);
    });
    if (!hasStep1) {
      const sessions = await listSessions();
      for (const s of sessions.slice(0, 20)) {
        const turns = await inferOrchestratorFromTurns(s.id);
        if (!turns.matched) continue;
        bootstraps.push({ sessionId: s.id, lastActivityMs: s.lastActivityMs });
      }
    }
  }

  const items = buildCampaignList({
    reports,
    artifacts,
    bootstraps,
    archivedSlugs,
  }) as CampaignListItem[];

  for (const item of items) {
    if (item.kind === 'step1-bootstrap') continue;
    const index = await discoverCampaignSessions(item.slug);
    item.primarySessionId = index.primarySessionId;
    item.memberSessionIds = index.memberSessionIds;
  }
  return items;
}

async function sessionMentionsSlug(sessionId: string, slug: string): Promise<boolean> {
  const root = workspaceRoot();
  if (!root) return false;
  const paths = readEvidencePathConfig();
  const progressUri = vscode.Uri.joinPath(root, paths.sessionDir, `${sessionId}.progress.jsonl`);
  const turnsUri = vscode.Uri.joinPath(root, paths.sessionDir, `${sessionId}.turns.jsonl`);
  for (const uri of [progressUri, turnsUri]) {
    const text = await readText(uri);
    if (!text) continue;
    if (text.includes(slug)) return true;
    if (extractSlugMentions(text).includes(slug)) return true;
  }
  return false;
}

async function slugsFromSessionFiles(sessionId: string): Promise<string[]> {
  const root = workspaceRoot();
  if (!root) return [];
  const paths = readEvidencePathConfig();
  const found = new Set<string>();
  for (const name of [`${sessionId}.progress.jsonl`, `${sessionId}.turns.jsonl`]) {
    const text = await readText(vscode.Uri.joinPath(root, paths.sessionDir, name));
    if (!text) continue;
    for (const s of extractSlugMentions(text)) found.add(s);
  }
  return [...found];
}

/**
 * Discover member sessions for a campaign and pick a primary.
 */
export async function discoverCampaignSessions(
  campaignSlug: string,
  opts?: { hintSessionId?: string },
): Promise<CampaignSessionIndex> {
  const bootId = bootstrapSessionId(campaignSlug);
  if (bootId) {
    return {
      campaignSlug,
      primarySessionId: bootId,
      memberSessionIds: [bootId],
    };
  }

  const sessions = await listSessions();
  const memberSet = new Set<string>();

  for (const s of sessions) {
    if (s.campaignHint === campaignSlug) memberSet.add(s.id);
  }

  for (const s of sessions) {
    if (memberSet.has(s.id)) continue;
    const mentioned = await slugsFromSessionFiles(s.id);
    if (mentioned.includes(campaignSlug)) memberSet.add(s.id);
  }

  if (opts?.hintSessionId) memberSet.add(opts.hintSessionId);

  for (const s of sessions) {
    if (memberSet.has(s.id)) continue;
    if (!(await sessionMentionsSlug(s.id, campaignSlug))) continue;
    const resolved = await resolveCampaignSlug(s.id);
    if (resolved === campaignSlug) memberSet.add(s.id);
  }

  const memberSessionIds = [...memberSet];
  const byId = new Map(sessions.map((s) => [s.id, s]));

  const candidates: PrimaryCandidate[] = [];
  for (const id of memberSessionIds) {
    const s = byId.get(id);
    const hasSubagent = await sessionHasSubagentStart(id);
    candidates.push({
      id,
      hasStateJson: s?.hasStateJson ?? false,
      hasTracker: s?.hasTracker ?? false,
      lastActivityMs: s?.lastActivityMs ?? (await progressLogMtime(id)),
      hasSubagent,
    });
  }

  if (!candidates.length && opts?.hintSessionId) {
    candidates.push({
      id: opts.hintSessionId,
      hasStateJson: byId.get(opts.hintSessionId)?.hasStateJson ?? false,
      hasTracker: byId.get(opts.hintSessionId)?.hasTracker ?? false,
      lastActivityMs: byId.get(opts.hintSessionId)?.lastActivityMs ?? 0,
      hasSubagent: await sessionHasSubagentStart(opts.hintSessionId),
    });
    memberSessionIds.push(opts.hintSessionId);
  }

  const primarySessionId = pickPrimarySession(candidates);
  return { campaignSlug, primarySessionId, memberSessionIds };
}

async function sessionHasSubagentStart(sessionId: string): Promise<boolean> {
  const root = workspaceRoot();
  if (!root) return false;
  const paths = readEvidencePathConfig();
  const uri = vscode.Uri.joinPath(root, paths.sessionDir, `${sessionId}.progress.jsonl`);
  const text = await readText(uri);
  if (!text) return false;
  const slice = text.length > 512 * 1024 ? text.slice(-512 * 1024) : text;
  return slice.includes('"kind":"subagent_start"') || slice.includes('"kind": "subagent_start"');
}

/** Prefer session file mentions over workspace-wide artifact fallback. */
export async function resolveCampaignSlugForFollow(
  sessionId: string,
): Promise<string | undefined> {
  const fromFiles = await slugsFromSessionFiles(sessionId);
  if (fromFiles.length === 1) return fromFiles[0];
  if (fromFiles.length > 1) {
    const resolved = await resolveCampaignSlug(sessionId);
    if (resolved && fromFiles.includes(resolved)) return resolved;
    return fromFiles[fromFiles.length - 1];
  }

  const resolved = await resolveCampaignSlug(sessionId);
  if (!resolved) {
    const turns = await inferOrchestratorFromTurns(sessionId);
    if (turns.matched) return makeBootstrapSlug(sessionId);
    return undefined;
  }
  if (await sessionMentionsSlug(sessionId, resolved)) return resolved;
  const sessions = await listSessions();
  const hit = sessions.find((s) => s.id === sessionId);
  if (hit?.campaignHint === resolved) return resolved;
  if (hit?.hasTracker) return resolved;

  const turns = await inferOrchestratorFromTurns(sessionId);
  if (turns.matched) return makeBootstrapSlug(sessionId);
  return undefined;
}

/**
 * When a bootstrap row disappears because a named campaign appeared,
 * pick the unique concrete slug for that session (or undefined to clear).
 */
export async function resolveBootstrapHandoffSlug(
  bootstrapSlug: string,
  campaignSlugs: string[],
): Promise<string | undefined> {
  const sessionId = bootstrapSessionId(bootstrapSlug);
  if (!sessionId) return undefined;
  const mentioned = await slugsFromSessionFiles(sessionId);
  const resolved = await resolveCampaignSlug(sessionId);
  return pickConcreteHandoffSlug(campaignSlugs, mentioned, resolved);
}

export type { SessionListItem };
