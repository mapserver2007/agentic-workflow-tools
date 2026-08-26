/**
 * vscode-free matcher for Step ① bootstrap detection.
 * Scans turns / progress JSONL for a workflow-orchestrator mention.
 */

/** Slash optional. Does not use `\b` (that would match `workflow-orchestrator-extra`). */
export const ORCHESTRATOR_SKILL_RE =
  /(?:^|[^A-Za-z0-9_-])\/?workflow-orchestrator(?![A-Za-z0-9_-])/;

export const DEFAULT_ORCHESTRATOR_SCAN_LINES = 80;

function normalizeMaxLines(maxLines: number): number {
  if (!Number.isFinite(maxLines) || maxLines < 0) return 0;
  return Math.floor(maxLines);
}

export function textMentionsOrchestrator(text: string): boolean {
  if (!text) return false;
  ORCHESTRATOR_SKILL_RE.lastIndex = 0;
  return ORCHESTRATOR_SKILL_RE.test(text);
}

/**
 * Inspect the first `maxLines` physical lines (empty lines count).
 * Valid JSON lines are re-serialized; broken JSON is tested as a raw line.
 */
export function jsonlMentionsOrchestrator(
  text: string,
  maxLines = DEFAULT_ORCHESTRATOR_SCAN_LINES,
): boolean {
  if (!text) return false;
  const limit = normalizeMaxLines(maxLines);
  if (limit <= 0) return false;

  let start = 0;
  let lineIndex = 0;
  while (lineIndex < limit && start <= text.length) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 ? text.length : nl;
    let line = text.slice(start, end);
    if (line.endsWith('\r')) line = line.slice(0, -1);
    lineIndex += 1;

    if (line.trim()) {
      let blob = line;
      try {
        blob = JSON.stringify(JSON.parse(line) as unknown);
      } catch {
        /* raw line */
      }
      if (textMentionsOrchestrator(blob)) return true;
    }

    if (nl === -1) break;
    start = nl + 1;
  }
  return false;
}

export function inferOrchestratorMention(opts: {
  turnsText?: string | null;
  progressText?: string | null;
  turnsHint: string;
  progressHint: string;
  maxLines?: number;
}): { matched: boolean; hint?: string } {
  const maxLines = opts.maxLines ?? DEFAULT_ORCHESTRATOR_SCAN_LINES;
  if (opts.turnsText && jsonlMentionsOrchestrator(opts.turnsText, maxLines)) {
    return { matched: true, hint: opts.turnsHint };
  }
  if (opts.progressText && jsonlMentionsOrchestrator(opts.progressText, maxLines)) {
    return { matched: true, hint: opts.progressHint };
  }
  return { matched: false };
}
