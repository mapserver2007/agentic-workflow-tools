/** Map shell / workflow-gate commands to gate ids (shared by transcripts + detailEvents). */

export function gatesForCommand(cmd: string): string[] {
  const c = cmd.replace(/\s+/g, ' ');
  if (/workflow-gate\.sh\s+session-start\b/.test(c)) return ['pre-arch', 'pre-warn'];
  if (/workflow-gate\.sh\s+step2-report\b/.test(c)) return ['g2r'];
  if (/workflow-gate\.sh\s+step1\b/.test(c)) return ['s1-env'];
  if (/workflow-gate\.sh\s+step2\b/.test(c)) return ['g2'];
  if (/workflow-gate\.sh\s+step3\b/.test(c)) return ['rec3'];
  if (/workflow-gate\.sh\s+step4\b/.test(c)) return ['g4e', 'g4r', 'rec4'];
  if (/workflow-gate\.sh\s+step5\b/.test(c)) return ['g5'];
  if (/workflow-gate\.sh\s+step6\b/.test(c)) return ['g6'];
  if (/workflow-gate\.sh\s+archive\b/.test(c)) return ['garch'];
  if (/workflow-gate\.sh\s+adr\b/.test(c)) return ['adr', 'adr3'];
  if (/quality-gate(?:\.sh)?\s+verify\b/.test(c) || /bin\/quality-gate\s+verify\b/.test(c)) {
    return ['g4v', 'post'];
  }
  if (/quality-gate(?:\.sh)?\s+gen\b/.test(c) || /bin\/quality-gate\s+gen\b/.test(c)) {
    return ['ggen'];
  }
  return [];
}

export function shortCommand(cmd: string): string {
  const m =
    /workflow-gate\.sh\s+(\S+)/.exec(cmd) ||
    /quality-gate(?:\.sh)?\s+(\S+)/.exec(cmd) ||
    /bin\/quality-gate\s+(\S+)/.exec(cmd);
  if (/workflow-gate\.sh/.test(cmd)) {
    return m ? `workflow-gate.sh ${m[1]}` : 'workflow-gate.sh';
  }
  if (/quality-gate/.test(cmd)) {
    return m ? `quality-gate ${m[1]}` : 'quality-gate';
  }
  const trimmed = cmd.trim();
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}…` : trimmed;
}
