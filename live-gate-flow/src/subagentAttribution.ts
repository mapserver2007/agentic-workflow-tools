/**
 * Map subagent task/description text → work / artifact gates (vscode-free).
 */

export interface SubagentGateHit {
  gates: string[];
  step: number | null;
}

const GATE_PATTERNS: Array<{ re: RegExp; gates: string[]; step: number | null }> = [
  { re: /--step1-normalize\.md/i, gates: ['ga'], step: 1 },
  { re: /--step1-depth-triage\.md/i, gates: ['gb', 'depth'], step: 1 },
  // Envelope path in a subagent prompt proves work activity, not that the file
  // was written — result-save gates stay on artifact evidence.
  { re: /--step1\.md/i, gates: ['investigate'], step: 1 },
  { re: /--step2\.md/i, gates: ['report'], step: 2 },
  { re: /--step3\.md/i, gates: ['impl3'], step: 3 },
  { re: /--step4\.md/i, gates: ['test4'], step: 4 },
  { re: /要求正規化|requirement\s*normaliz/i, gates: ['ga'], step: 1 },
  { re: /分析深度|depth[\s-]*triage/i, gates: ['gb', 'depth'], step: 1 },
  {
    re: /deep[\s_-]*thinking|deep\s*thinking|多角分析|深掘り分析|analysis\s*[AB]|視点[ＡAB]/i,
    gates: ['deep'],
    step: 1,
  },
  { re: /標準調査|standard[\s_-]*investigation/i, gates: ['investigate'], step: 1 },
  { re: /実装作業|step\s*3.*implement|implement.*step\s*3/i, gates: ['impl3'], step: 3 },
  { re: /テスト作業|step\s*4.*test|test.*step\s*4/i, gates: ['test4'], step: 4 },
  { re: /ADR\s*(?:草案|draft)/i, gates: ['adr', 'adr3'], step: null },
];

const STEP_GATES: Record<number, string[]> = {
  1: ['investigate'],
  2: ['report'],
  3: ['impl3'],
  4: ['test4'],
};

const CIRCLED = '①②③④⑤⑥';

function stepFromCircledText(text: string): number | null {
  const m = /\bStep\s*([①-⑥1-6])/i.exec(text);
  if (!m) return null;
  const idx = CIRCLED.indexOf(m[1]);
  if (idx >= 0) return idx + 1;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 1 && n <= 6 ? n : null;
}

/** Map a subagent task/description blob to the gates it materializes. */
export function gatesForSubagentText(text: string): SubagentGateHit {
  for (const p of GATE_PATTERNS) {
    if (p.re.test(text)) return { gates: p.gates, step: p.step };
  }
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
