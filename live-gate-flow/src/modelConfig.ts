import * as vscode from 'vscode';

export type ModelConfigSource = 'orchestrator' | 'requirement-analysis';

const CONFIG_PATHS: Record<ModelConfigSource, string> = {
  orchestrator: '.cursor/skills/workflow-orchestrator/config.yaml',
  'requirement-analysis': '.cursor/skills/requirement-analysis/config.yaml',
};

/** Parse `models:` block values from skill config.yaml (no yaml dependency). */
function parseModelsYaml(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  let inModels = false;
  for (const raw of lines) {
    const line = raw.replace(/\t/g, '  ');
    if (/^models:\s*$/.test(line.trim())) {
      inModels = true;
      continue;
    }
    if (!inModels) continue;
    if (/^\S/.test(line) && !line.startsWith(' ')) break;
    const m = /^  ([A-Za-z0-9_]+):\s*"?([^"#]+)"?\s*(?:#.*)?$/.exec(line);
    if (m) out[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
  }
  return out;
}

async function readConfigModels(
  folder: vscode.WorkspaceFolder,
  source: ModelConfigSource,
): Promise<Record<string, string>> {
  const rel = CONFIG_PATHS[source];
  const uri = vscode.Uri.joinPath(folder.uri, ...rel.split('/'));
  try {
    const data = await vscode.workspace.fs.readFile(uri);
    return parseModelsYaml(Buffer.from(data).toString('utf8'));
  } catch {
    return {};
  }
}

export interface ResolvedModelConfig {
  orchestrator: Record<string, string>;
  requirementAnalysis: Record<string, string>;
  mainAgentModel: string;
}

export async function loadModelConfig(): Promise<ResolvedModelConfig> {
  const cfg = vscode.workspace.getConfiguration('workflowProgress');
  const mainAgentModel = cfg.get<string>('mainAgentModel', '—');
  const folder = vscode.workspace.workspaceFolders?.[0];
  if (!folder) {
    return { orchestrator: {}, requirementAnalysis: {}, mainAgentModel };
  }
  const [orchestrator, requirementAnalysis] = await Promise.all([
    readConfigModels(folder, 'orchestrator'),
    readConfigModels(folder, 'requirement-analysis'),
  ]);
  return { orchestrator, requirementAnalysis, mainAgentModel };
}

export function resolveModelSlug(
  config: ResolvedModelConfig,
  source: ModelConfigSource,
  key: string,
): string {
  const table = source === 'orchestrator' ? config.orchestrator : config.requirementAnalysis;
  return table[key] ?? '—';
}

export function scriptLabelForSkill(skill: string): string {
  if (skill === 'session-handover') return 'workflow-gate.sh';
  if (skill === 'quality-gate') return 'quality-gate';
  return skill;
}
