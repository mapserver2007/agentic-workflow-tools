/**
 * Load workspace evidence (artifacts / report / tracker / shell) for contract evaluation.
 * Isolates vscode FS access so gateEvidence / evidenceRows stay vscode-free.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import {
  type ArtifactFrontMatter,
  type EvidenceContext,
  type ShellRunEvidence,
} from './gateEvidence';
import {
  loadProgressEvidence,
  loadShellRuns,
  progressLogMtime,
  type ProgressEvidence,
} from './progressLog';
import { isSubagentSuccessStop } from './subagentAttribution';
import { applyReviewSignalsToProgressGates, mergeReviewStarts } from './campaignMerge';
import { parseFrontMatter } from './frontMatter';
import { promoteEnvelopeMaxStep } from './catalogs';
import {
  DEFAULT_REVIEWS_GLOB,
  isCampaignReviewReport,
  parseReviewGroups,
  reviewCacheStamp,
  type ReviewGroupProgress,
} from './reviewReport';
import type { WorkflowId } from './types';

export { parseFrontMatter } from './frontMatter';

export interface PathConfig {
  reportsGlob: string;
  artifactsGlob: string;
  sessionDir: string;
  trackingDir: string;
  reviewsGlob: string;
}

export interface LoadedEvidence {
  context: EvidenceContext;
  artifactBasenames: string[];
  /** Artifact URIs for the campaign (same order as context.artifacts when possible). */
  artifactUris: vscode.Uri[];
  reportUri: vscode.Uri | null;
  /** Modification stamps used by campaign-level evidence cache invalidation. */
  reportMtime: number;
  trackerMtime: number;
  hasReport: boolean;
  hasTracker: boolean;
  progressGates: Record<string, 'active' | 'done'>;
  shellRuns: ShellRunEvidence[];
  progressEvidence: ProgressEvidence;
  hasReviewReport: boolean;
  reviewReportMtime: number;
  reviewGroupProgress: ReviewGroupProgress | null;
  /** Envelope / approval helpers for tip resolution. */
  step2Status: string;
  step2ApprovalStatus: string;
  po2Approved: boolean;
  step1Acked: boolean;
  maxStep: number;
  envelopeStatusByStep: Map<number, string>;
  latestArtifact: vscode.Uri | null;
  latestArtifactStatus: string;
}

interface CacheEntry {
  stamp: string;
  loaded: LoadedEvidence;
}

const cache = new Map<string, CacheEntry>();

function workspaceRoot(): vscode.Uri | null {
  return vscode.workspace.workspaceFolders?.[0]?.uri ?? null;
}

export function readEvidencePathConfig(): PathConfig {
  const cfg = vscode.workspace.getConfiguration('workflowProgress');
  return {
    reportsGlob: cfg.get<string>('reportsGlob', 'docs/agent-tasks/reports/*.md'),
    artifactsGlob: cfg.get<string>('artifactsGlob', '.cursor/.artifacts/*--*.md'),
    sessionDir: cfg.get<string>('sessionDir', '.cursor/.session'),
    trackingDir: cfg.get<string>('trackingDir', '.cursor/.tracking'),
    reviewsGlob: cfg.get<string>('reviewsGlob', DEFAULT_REVIEWS_GLOB),
  };
}

function isArchivePath(fsPath: string): boolean {
  return /[/\\]archives[/\\]/.test(fsPath);
}

function basenameNoExt(fsPath: string): string {
  return path.basename(fsPath, path.extname(fsPath));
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

async function statMtimeMs(uri: vscode.Uri): Promise<number> {
  try {
    const st = await vscode.workspace.fs.stat(uri);
    return st.mtime;
  } catch {
    return 0;
  }
}

function isExactEnvelope(name: string): boolean {
  return /--step\d+\.md$/i.test(name);
}

function isExactStep1Envelope(name: string): boolean {
  return /--step1\.md$/i.test(name);
}

function parseStepFromArtifact(fsPath: string): number | null {
  const m = /--step(\d+)(?:-(?:normalize|depth-triage))?\.md$/i.exec(path.basename(fsPath));
  return m ? Number(m[1]) : null;
}

function truthyAck(value: string | undefined): boolean {
  if (!value) return false;
  return /^(true|yes|y|1|acked|done|complete)$/i.test(value.trim());
}

function isApprovalApproved(status: string | undefined): boolean {
  if (!status) return false;
  return /^(approved|yes|y|true|1)$/i.test(status.trim());
}

function progressGatesOf(
  evidence: ProgressEvidence,
): Record<string, 'active' | 'done'> {
  const out: Record<string, 'active' | 'done'> = {};
  for (const run of evidence.subagents) {
    const st: 'active' | 'done' = isSubagentSuccessStop({
      stopped: run.stopped,
      status: run.status,
    })
      ? 'done'
      : 'active';
    for (const gateId of run.gateIds) {
      if (out[gateId] === 'done') continue;
      out[gateId] = st;
    }
  }
  return applyReviewSignalsToProgressGates(out, {
    reviewStarts: evidence.reviewStarts ?? [],
    reviewActivity: evidence.reviewActivity ?? [],
  });
}

async function cacheStamp(
  sessionId: string,
  campaignSlug: string,
  artifactUris: vscode.Uri[],
  reportUri: vscode.Uri | null,
  trackerUri: vscode.Uri | null,
  reviewUri: vscode.Uri | null,
): Promise<string> {
  let maxArt = 0;
  for (const u of artifactUris) {
    maxArt = Math.max(maxArt, await statMtimeMs(u));
  }
  const reportM = reportUri ? await statMtimeMs(reportUri) : 0;
  const trackerM = trackerUri ? await statMtimeMs(trackerUri) : 0;
  const progressM = await progressLogMtime(sessionId);
  const reviewM = reviewUri ? await statMtimeMs(reviewUri) : 0;
  return `${sessionId}|${campaignSlug}|${maxArt}|${reportM}|${trackerM}|${progressM}|${reviewCacheStamp(!!reviewUri, reviewM)}`;
}

/**
 * Load campaign + session evidence for contract evaluation / tip helpers.
 * Cached by `{sessionId}|{campaignSlug}` + max mtime of artifacts/report/tracker/progress.
 * Empty `campaignSlug` (bootstrap) means zero campaign-owned evidence — not "unfiltered".
 */
export async function loadEvidenceContext(
  sessionId: string,
  campaignSlug: string,
  workflowId: WorkflowId = 'orchestrator',
): Promise<LoadedEvidence> {
  const paths = readEvidencePathConfig();
  const root = workspaceRoot();
  const cacheKey = `${sessionId}|${campaignSlug}`;

  let reports = (await findFiles(paths.reportsGlob)).filter((u) => !isArchivePath(u.fsPath));
  if (campaignSlug) {
    reports = reports.filter((u) => basenameNoExt(u.fsPath) === campaignSlug);
  } else {
    // Bootstrap has no campaign identity; unrelated reports are not evidence.
    reports = [];
  }
  const reportUri = reports[0] ?? null;

  const allArtifacts = await findFiles(paths.artifactsGlob);
  const artifactUris = campaignSlug
    ? allArtifacts.filter((u) => path.basename(u.fsPath).startsWith(`${campaignSlug}--`))
    : [];

  const trackerUri =
    root && sessionId
      ? vscode.Uri.joinPath(root, paths.trackingDir, `tracker-${sessionId}.md`)
      : null;

  const reviewUri = campaignSlug
    ? (await findFiles(paths.reviewsGlob)).find(
        (u) =>
          !isArchivePath(u.fsPath) &&
          isCampaignReviewReport(path.basename(u.fsPath), campaignSlug),
      ) ?? null
    : null;

  const stamp = await cacheStamp(
    sessionId,
    campaignSlug,
    artifactUris,
    reportUri,
    trackerUri,
    reviewUri,
  );
  const cached = cache.get(cacheKey);
  if (cached && cached.stamp === stamp) {
    return cached.loaded;
  }

  const [shellRuns, progressEvidence] = await Promise.all([
    loadShellRuns(sessionId),
    loadProgressEvidence(sessionId),
  ]);
  const reviewStarts =
    campaignSlug && !campaignSlug.startsWith('__bootstrap__')
      ? mergeReviewStarts([progressEvidence.reviewStarts ?? []], campaignSlug)
      : [];
  const scopedProgressEvidence: ProgressEvidence = {
    ...progressEvidence,
    reviewStarts,
  };

  const artifacts: ArtifactFrontMatter[] = [];
  let maxStep = 0;
  let latestStep = 0;
  let step2Status = 'incomplete';
  let step2ApprovalStatus = '';
  let latestArtifact: vscode.Uri | null = null;
  let latestArtifactStatus = 'incomplete';
  const envelopeStatusByStep = new Map<number, string>();

  for (const uri of artifactUris) {
    const base = path.basename(uri.fsPath);
    const step = parseStepFromArtifact(uri.fsPath);
    const text = await readText(uri);
    const fm = text ? parseFrontMatter(text) : {};
    const mtime = await statMtimeMs(uri);
    artifacts.push({ basename: base, fm, mtime });
    if (step == null) continue;
    const status = (fm.status || 'incomplete').toLowerCase();
    const isEnvelope = isExactEnvelope(base);
    if (isEnvelope && text) {
      envelopeStatusByStep.set(step, status);
    }
    if (step === 2 && isEnvelope) {
      step2Status = status;
      step2ApprovalStatus = (fm['implementation_approval.status'] || '').toLowerCase();
    }
    // Stream still shows the newest file, including leftover step5/step6 envelopes.
    if (step >= latestStep) {
      latestStep = step;
      latestArtifact = uri;
      latestArtifactStatus = text ? status : 'incomplete';
    }
    maxStep = promoteEnvelopeMaxStep(maxStep, step);
  }

  const hasReport = !!reportUri;
  if (maxStep === 0) {
    maxStep = hasReport ? 2 : campaignSlug && artifacts.length ? 1 : 0;
  }

  let hasRequirementsAck = false;
  if (campaignSlug) {
    const prefix = `${campaignSlug}--`;
    for (const art of artifacts) {
      if (!art.basename.startsWith(prefix) || !isExactStep1Envelope(art.basename)) continue;
      if (truthyAck(art.fm.requirements_ack) || truthyAck(art.fm.requirementsAck)) {
        hasRequirementsAck = true;
        break;
      }
    }
  }

  const po2Approved = isApprovalApproved(step2ApprovalStatus) || maxStep >= 3;
  const step1Acked = hasRequirementsAck || maxStep >= 2;

  let trackerText: string | undefined;
  let hasTracker = false;
  if (trackerUri) {
    const t = await readText(trackerUri);
    if (t != null) {
      hasTracker = true;
      trackerText = t;
    }
  }

  const reportText = reportUri ? (await readText(reportUri)) ?? undefined : undefined;

  const hasReviewReport = !!reviewUri;
  const reviewReportMtime = reviewUri ? await statMtimeMs(reviewUri) : 0;
  const reviewReportText = reviewUri ? (await readText(reviewUri)) : null;
  const reviewGroupProgress = reviewReportText ? parseReviewGroups(reviewReportText) : null;

  const archivedReports = (await findFiles('docs/agent-tasks/reports/archives/*.md')).filter(
    (u) => campaignSlug ? basenameNoExt(u.fsPath) === campaignSlug : false,
  );
  const hasArchivedReport = archivedReports.length > 0;

  const context: EvidenceContext = {
    workflowId,
    campaignSlug,
    artifacts,
    shellRuns,
    reportText,
    trackerText,
    hasArchivedReport,
    po2Approved,
    step1Acked,
    analysisDepth: (() => {
      const depthArt = artifacts.find((a) =>
        a.basename.endsWith('--step1-depth-triage.md'),
      );
      return depthArt?.fm.analysis_depth;
    })(),
    subagentRuns: progressEvidence.subagents.map((r) => ({
      id: r.id,
      gateIds: r.gateIds,
      step: r.step,
      model: r.model,
      description: r.description,
      at: r.at,
      stopped: r.stopped,
      status: r.status,
      durationMs: r.durationMs,
    })),
    reviewStarts,
  };

  const loaded: LoadedEvidence = {
    context,
    artifactBasenames: artifacts.map((a) => a.basename),
    artifactUris,
    reportUri,
    reportMtime: reportUri ? await statMtimeMs(reportUri) : 0,
    trackerMtime: trackerUri ? await statMtimeMs(trackerUri) : 0,
    hasReport,
    hasTracker,
    progressGates: applyReviewSignalsToProgressGates(progressGatesOf(scopedProgressEvidence), {
      hasReviewReport,
    }),
    shellRuns,
    progressEvidence: scopedProgressEvidence,
    hasReviewReport,
    reviewReportMtime,
    reviewGroupProgress,
    step2Status,
    step2ApprovalStatus,
    po2Approved,
    step1Acked,
    maxStep,
    envelopeStatusByStep,
    latestArtifact,
    latestArtifactStatus,
  };

  cache.set(cacheKey, { stamp, loaded });
  return loaded;
}

/** Drop evidence context cache (tests / reset). */
export function clearEvidenceContextCache(): void {
  cache.clear();
}
