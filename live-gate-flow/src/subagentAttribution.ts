/**
 * Map subagent task/description text → work / artifact gates (vscode-free).
 */

export interface SubagentGateHit {
  gates: string[];
  step: number | null;
}

const CIRCLED = '①②③④⑤⑥';

function stepFromToken(tok: string): number | null {
  const idx = CIRCLED.indexOf(tok);
  if (idx >= 0) return idx + 1;
  const n = Number(tok);
  return Number.isFinite(n) && n >= 1 && n <= 6 ? n : null;
}

/**
 * Dispatch templates open with:
 *   あなたは workflow-orchestrator Step③ 実装 Subagent です。
 *   あなたは workflow-orchestrator Step① の standard 調査 Subagent です。
 */
function hitFromRoleDeclaration(text: string): SubagentGateHit | null {
  const m =
    /あなたは\s+workflow-orchestrator\s+Step\s*([①-⑥1-6])\s*(の)?\s*(.+?)\s*Subagent/i.exec(
      text,
    );
  if (!m) return null;
  const step = stepFromToken(m[1]);
  const role = m[3];
  if (/要求正規化|requirement\s*normaliz/i.test(role)) {
    return { gates: ['ga'], step: 1 };
  }
  if (/分析深度|depth[\s-]*triage/i.test(role)) {
    return { gates: ['gb', 'depth'], step: 1 };
  }
  if (/deep[\s_-]*thinking|多角分析|深掘り分析/i.test(role)) {
    return { gates: ['deep'], step: 1 };
  }
  if (/調査|investigation/i.test(role)) {
    return { gates: ['investigate'], step: 1 };
  }
  if (/レポート/i.test(role)) {
    return { gates: ['report'], step: 2 };
  }
  if (/実装/i.test(role)) {
    return { gates: ['impl3'], step: 3 };
  }
  if (/テスト/i.test(role)) {
    return { gates: ['test4'], step: 4 };
  }
  if (step != null && STEP_GATES[step]) {
    return { gates: STEP_GATES[step], step };
  }
  return null;
}

/** Fallback role keywords (no workflow-orchestrator declaration). */
const ROLE_KEYWORDS: Array<{ re: RegExp; gates: string[]; step: number | null }> = [
  { re: /要求正規化|requirement\s*normaliz/i, gates: ['ga'], step: 1 },
  { re: /分析深度判定|depth[\s-]*triage/i, gates: ['gb', 'depth'], step: 1 },
  {
    re: /deep[\s_-]*thinking|deep\s*thinking|多角分析|深掘り分析|analysis\s*[AB]|視点[ＡAB]/i,
    gates: ['deep'],
    step: 1,
  },
  { re: /標準調査|standard[\s_-]*investigation|standard\s+調査/i, gates: ['investigate'], step: 1 },
  { re: /実装作業|step\s*3.*implement|implement.*step\s*3/i, gates: ['impl3'], step: 3 },
  { re: /テスト作業|step\s*4.*test|test.*step\s*4/i, gates: ['test4'], step: 4 },
  { re: /レポート作成/i, gates: ['report'], step: 2 },
  { re: /ADR\s*(?:草案|draft)/i, gates: ['adr', 'adr3'], step: null },
];

/** Artifact path layer — when several match, keep the highest step. */
const ARTIFACT_PATTERNS: Array<{ re: RegExp; gates: string[]; step: number }> = [
  { re: /--step1-normalize\.md/i, gates: ['ga'], step: 1 },
  { re: /--step1-depth-triage\.md/i, gates: ['gb', 'depth'], step: 1 },
  { re: /--step1\.md/i, gates: ['investigate'], step: 1 },
  { re: /--step2\.md/i, gates: ['report'], step: 2 },
  { re: /--step3\.md/i, gates: ['impl3'], step: 3 },
  { re: /--step4\.md/i, gates: ['test4'], step: 4 },
];

const STEP_GATES: Record<number, string[]> = {
  1: ['investigate'],
  2: ['report'],
  3: ['impl3'],
  4: ['test4'],
};

function stepFromCircledText(text: string): number | null {
  const m = /\bStep\s*([①-⑥1-6])/i.exec(text);
  if (!m) return null;
  return stepFromToken(m[1]);
}

/** Map a subagent task/description blob to the gates it materializes. */
export function gatesForSubagentText(text: string): SubagentGateHit {
  const fromDecl = hitFromRoleDeclaration(text);
  if (fromDecl) return fromDecl;

  // Keyword fallback: only scan the leading prompt (avoid upstream artifact prose).
  const head = text.slice(0, 240);
  for (const p of ROLE_KEYWORDS) {
    if (p.re.test(head)) return { gates: p.gates, step: p.step };
  }

  let best: { gates: string[]; step: number } | null = null;
  for (const p of ARTIFACT_PATTERNS) {
    if (!p.re.test(text)) continue;
    if (!best || p.step > best.step) {
      best = { gates: p.gates, step: p.step };
    }
  }
  if (best) return best;

  const step = stepFromCircledText(text);
  if (step != null && STEP_GATES[step]) {
    return { gates: STEP_GATES[step], step };
  }
  return { gates: [], step: null };
}

/** True when subagent_stop status indicates failure / cancel / abort. */
export function isSubagentFailStatus(status: string | undefined): boolean {
  if (!status) return false;
  return /^(fail|failed|error|cancelled|canceled|aborted|interrupted|timeout|timed[_\s-]?out)$/i.test(
    status.trim(),
  );
}

/** True when a stop was recorded and is not a failure status. */
export function isSubagentSuccessStop(opts: {
  stopped?: boolean;
  status?: string;
}): boolean {
  if (!opts.stopped) return false;
  return !isSubagentFailStatus(opts.status);
}
