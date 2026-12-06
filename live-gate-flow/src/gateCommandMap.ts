/** Map shell / workflow-gate commands to gate ids (shared by transcripts + detailEvents). */

/**
 * Strip single/double-quoted spans so mentions inside args/heredocs do not match.
 * Then split on shell separators and require the segment's leading token to be the script.
 */
function findScriptInvocation(
  cmd: string,
): { kind: 'workflow' | 'quality' | 'foundation'; sub: string } | null {
  const unquoted = cmd.replace(/'[^']*'|"[^"]*"/g, (m) => ' '.repeat(m.length));
  const segments = unquoted.split(/\s*(?:&&|\|\||[;|])\s*/);
  for (const seg of segments) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    if (tokens.length < 2) continue;
    const lead = tokens[0];
    const sub = tokens[1];
    if (/workflow-gate\.sh$/.test(lead)) {
      return { kind: 'workflow', sub };
    }
    if (/(?:^|\/)(?:bin\/)?quality-gate(?:\.sh)?$/.test(lead) || /quality-gate(?:\.sh)?$/.test(lead)) {
      return { kind: 'quality', sub };
    }
    if (/(?:^|\/)foundation-gate(?:\.sh)?$/.test(lead)) {
      return { kind: 'foundation', sub };
    }
  }
  return null;
}

export function gatesForCommand(cmd: string): string[] {
  const inv = findScriptInvocation(cmd);
  if (!inv) return [];
  if (inv.kind === 'foundation') {
    return inv.sub === 'self' ? ['g4v'] : [];
  }
  if (inv.kind === 'workflow') {
    switch (inv.sub) {
      case 'session-start':
        return ['pre-arch', 'pre-warn'];
      case 'step2-report':
        return ['g2r'];
      case 'step1':
        return ['s1-env'];
      case 'step2':
        return ['g2'];
      case 'step3':
        return ['rec3'];
      case 'step4':
        return ['g4e', 'g4r', 'rec4'];
      case 'step5':
        // ④→⑤ 検証→PR（verification-gate）。レビュー GO ではない。
        return ['g4v'];
      case 'review-start':
        return ['wait5'];
      case 'step6':
        return ['g6'];
      case 'archive':
        return ['garch'];
      case 'adr':
        return ['adr', 'adr3'];
      default:
        return [];
    }
  }
  if (inv.sub === 'verify') return ['g4v'];
  if (inv.sub === 'gen') return ['ggen'];
  return [];
}

export function shortCommand(cmd: string): string {
  const inv = findScriptInvocation(cmd);
  if (inv?.kind === 'workflow') return `workflow-gate.sh ${inv.sub}`;
  if (inv?.kind === 'quality') return `quality-gate ${inv.sub}`;
  if (inv?.kind === 'foundation') return `foundation-gate ${inv.sub}`;
  // Fallback display for non-script shells.
  if (/workflow-gate\.sh/.test(cmd)) {
    const m = /workflow-gate\.sh\s+(\S+)/.exec(cmd);
    return m ? `workflow-gate.sh ${m[1]}` : 'workflow-gate.sh';
  }
  if (/quality-gate/.test(cmd)) {
    const m = /quality-gate(?:\.sh)?\s+(\S+)/.exec(cmd) || /bin\/quality-gate\s+(\S+)/.exec(cmd);
    return m ? `quality-gate ${m[1]}` : 'quality-gate';
  }
  const trimmed = cmd.trim();
  return trimmed.length > 80 ? `${trimmed.slice(0, 77)}…` : trimmed;
}

/** Shared with shellCommandKey — leading-token script match only. */
export function scriptSubcommand(
  cmd: string,
): { kind: 'workflow' | 'quality' | 'foundation'; sub: string } | null {
  return findScriptInvocation(cmd);
}
