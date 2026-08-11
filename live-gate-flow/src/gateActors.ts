import type { GateActorInfo, GateActorRow, GateDef } from './types';
import {
  type ResolvedModelConfig,
  resolveModelSlug,
  scriptLabelForSkill,
} from './modelConfig';
import type { ActorEvidence } from './transcripts';

export type AgentRole = 'main' | 'sub';
export type ToolRole = 'script' | 'skill';

const SCRIPT_SKILLS = new Set(['session-handover', 'quality-gate']);

/**
 * Subagent worker artifact gates only (worker-dispatch contract).
 * Used as fallback when transcript evidence is missing.
 */
const SUBAGENT_BY_GATE: Record<
  string,
  { modelKey: string; config: 'orchestrator' | 'requirement-analysis' }
> = {
  ga: { modelKey: 'normalize', config: 'requirement-analysis' },
  gb: { modelKey: 'depth_triage', config: 'requirement-analysis' },
  depth: { modelKey: 'depth_triage', config: 'requirement-analysis' },
  investigate: { modelKey: 'standard_investigation', config: 'requirement-analysis' },
  's1-env': { modelKey: 'standard_investigation', config: 'requirement-analysis' },
  report: { modelKey: 'step2_report', config: 'orchestrator' },
  impl3: { modelKey: 'step3_implementation', config: 'orchestrator' },
  rec3: { modelKey: 'step3_implementation', config: 'orchestrator' },
  test4: { modelKey: 'step4_testing', config: 'orchestrator' },
  rec4: { modelKey: 'step4_testing', config: 'orchestrator' },
};

const STEP_MODEL: Record<
  number,
  { modelKey: string; config: 'orchestrator' | 'requirement-analysis' }
> = {
  1: { modelKey: 'standard_investigation', config: 'requirement-analysis' },
  2: { modelKey: 'step2_report', config: 'orchestrator' },
  3: { modelKey: 'step3_implementation', config: 'orchestrator' },
  4: { modelKey: 'step4_testing', config: 'orchestrator' },
};

function isScriptSkill(skill: string): boolean {
  return SCRIPT_SKILLS.has(skill);
}

interface ModelName {
  name: string;
  detail?: string;
}

/** MAIN model: observed slug from progress.jsonl, else the display setting. */
function mainModelName(config: ResolvedModelConfig, evidence?: ActorEvidence): ModelName {
  if (evidence?.mainModel) {
    return { name: evidence.mainModel, detail: evidence.mainModelDetail };
  }
  return { name: config.mainAgentModel };
}

/** SUB model: observed dispatch model from progress.jsonl, else worker-dispatch config. */
function subModelName(
  gateId: string,
  config: ResolvedModelConfig,
  evidence?: ActorEvidence,
  step?: number,
): ModelName {
  const observed = evidence?.subModels?.[gateId];
  if (observed?.name) {
    return { name: observed.name, detail: observed.detail };
  }
  const mapped = SUBAGENT_BY_GATE[gateId] ?? (step != null ? STEP_MODEL[step] : undefined);
  if (!mapped) return { name: '—' };
  return { name: resolveModelSlug(config, mapped.config, mapped.modelKey) };
}

function scriptDisplayName(command: string): string {
  const m =
    /workflow-gate\.sh\s+(\S+)/.exec(command) ||
    /(?:bin\/)?quality-gate(?:\.sh)?\s+(\S+)/.exec(command);
  if (/workflow-gate\.sh/.test(command)) {
    return m ? `workflow-gate.sh ${m[1]}` : 'workflow-gate.sh';
  }
  if (/quality-gate/.test(command)) {
    return m ? `quality-gate ${m[1]}` : 'quality-gate';
  }
  return command.length > 64 ? `${command.slice(0, 61)}…` : command;
}

/**
 * Resolve MAIN/SUB + SCRIPT/SKILL rows for a catalog gate.
 * Evidence from agent-transcripts wins; otherwise static worker-dispatch fallback.
 */
export function resolveGateActors(
  g: GateDef,
  config: ResolvedModelConfig,
  evidence?: ActorEvidence,
): GateActorInfo {
  const rows: GateActorRow[] = [];
  const observedSub = evidence?.subGates[g.id];
  const observedMain = evidence?.mainGates.has(g.id) ?? false;
  const scriptRun = evidence?.scriptRuns[g.id];
  const skillRun = evidence?.skillRuns[g.id];

  // A Shell tool-use is direct evidence of both the script and the agent that
  // invoked it. Handle it before generic gate attribution: a Step ④ subagent,
  // for example, can run quality-gate for g4v even when its dispatch text only
  // maps to the rec4 artifact gate.
  if (scriptRun) {
    const actorModel =
      scriptRun.actorModel ||
      (scriptRun.actor === 'main'
        ? mainModelName(config, evidence).name
        : subModelName(g.id, config, evidence, observedSub?.step).name);
    rows.push({
      layer: 'agent',
      role: scriptRun.actor,
      name: actorModel,
      detail: scriptRun.actorDetail,
      observed: !!scriptRun.actorModel,
    });
    rows.push({
      layer: 'tool',
      role: 'script',
      name: scriptDisplayName(scriptRun.command),
      detail: `実測 agent-transcripts（${scriptRun.actor.toUpperCase()} が実行）`,
      observed: true,
    });
    return { rows };
  }

  if (observedSub) {
    const sub = subModelName(g.id, config, evidence, observedSub.step);
    rows.push({
      layer: 'agent',
      role: 'sub',
      name: sub.name,
      detail: sub.detail,
      observed: true,
    });
    if (isScriptSkill(g.skill)) {
      rows.push({
        layer: 'tool',
        role: 'script',
        name: scriptLabelForSkill(g.skill),
        observed: false,
      });
    } else if (skillRun || g.skill) {
      rows.push({
        layer: 'tool',
        role: 'skill',
        name: skillRun?.skill ?? g.skill,
        observed: !!skillRun,
      });
    }
    return { rows };
  }

  if (observedMain) {
    const main = mainModelName(config, evidence);
    rows.push({
      layer: 'agent',
      role: 'main',
      name: main.name,
      detail: main.detail,
      observed: true,
    });
    if (skillRun || g.skill) {
      rows.push({
        layer: 'tool',
        role: 'skill',
        name: skillRun?.skill ?? g.skill,
        observed: !!skillRun,
      });
    }
    return { rows };
  }

  // Static fallback (observed: false)
  if (SUBAGENT_BY_GATE[g.id]) {
    const sub = subModelName(g.id, config, evidence);
    rows.push({
      layer: 'agent',
      role: 'sub',
      name: sub.name,
      detail: sub.detail,
      observed: false,
    });
    if (isScriptSkill(g.skill)) {
      rows.push({
        layer: 'tool',
        role: 'script',
        name: scriptLabelForSkill(g.skill),
        observed: false,
      });
    } else if (g.skill) {
      rows.push({
        layer: 'tool',
        role: 'skill',
        name: g.skill,
        observed: false,
      });
    }
    return { rows };
  }

  if (isScriptSkill(g.skill)) {
    const main = mainModelName(config, evidence);
    rows.push({
      layer: 'agent',
      role: 'main',
      name: main.name,
      detail: main.detail,
      // Session MAIN from progress.jsonl counts as observed.
      observed: !!evidence?.mainModel,
    });
    rows.push({
      layer: 'tool',
      role: 'script',
      name: scriptLabelForSkill(g.skill),
      observed: false,
    });
    return { rows };
  }

  const main = mainModelName(config, evidence);
  rows.push({
    layer: 'agent',
    role: 'main',
    name: main.name,
    detail: main.detail,
    observed: false,
  });
  if (g.skill) {
    rows.push({
      layer: 'tool',
      role: 'skill',
      name: g.skill,
      observed: false,
    });
  }
  return { rows };
}

export function buildGateActorsMap(
  gates: GateDef[],
  config: ResolvedModelConfig,
  evidence?: ActorEvidence,
): Record<string, GateActorInfo> {
  const out: Record<string, GateActorInfo> = {};
  for (const g of gates) {
    out[g.id] = resolveGateActors(g, config, evidence);
  }
  return out;
}

/** Active gate meta for stat card (agent row + optional tool row). */
export function metaFromGate(
  g: GateDef | undefined,
  config: ResolvedModelConfig,
  evidence?: ActorEvidence,
): {
  agentRole?: AgentRole;
  agentModel?: string;
  toolRole?: ToolRole;
  toolName?: string;
  skill: string;
} {
  if (!g) {
    return { skill: '—' };
  }
  const info = resolveGateActors(g, config, evidence);
  const agent = info.rows.find((r) => r.layer === 'agent');
  const tool = info.rows.find((r) => r.layer === 'tool');
  return {
    agentRole: agent?.role as AgentRole | undefined,
    agentModel: agent?.name,
    toolRole: tool?.role as ToolRole | undefined,
    toolName: tool?.name,
    skill: g.skill,
  };
}

export function streamModelFields(
  g: GateDef | undefined,
  config: ResolvedModelConfig,
  evidence?: ActorEvidence,
): {
  modelRole?: 'main' | 'sub' | 'script';
  model?: string;
  agentRole?: AgentRole;
  agentModel?: string;
  toolRole?: ToolRole;
  toolName?: string;
} {
  if (!g) return {};
  const info = resolveGateActors(g, config, evidence);
  const agent = info.rows.find((r) => r.layer === 'agent');
  const tool = info.rows.find((r) => r.layer === 'tool');
  if (agent) {
    return {
      modelRole: agent.role as AgentRole,
      model: agent.name,
      agentRole: agent.role as AgentRole,
      agentModel: agent.name,
      toolRole: tool?.role as ToolRole | undefined,
      toolName: tool?.name,
    };
  }
  if (tool?.role === 'script') {
    return {
      modelRole: 'script',
      model: tool.name,
      toolRole: 'script',
      toolName: tool.name,
    };
  }
  if (tool?.role === 'skill') {
    return { toolRole: 'skill', toolName: tool.name };
  }
  return {};
}
