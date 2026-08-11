import * as vscode from 'vscode';
import type { ExtensionStatePayload } from './types';
import { countExecutionSummary } from './gateExecution';
import type { GateStateStore } from './state';

function formatView(payload: ExtensionStatePayload): {
  text: string;
  tooltip: string;
  backgroundColor?: vscode.ThemeColor;
} {
  const { workflowId, meta, gateStates, gateExecution, catalogs } = payload;

  if (!workflowId) {
    return {
      text: 'AI-Workflow — - 未検出',
      tooltip: 'ワークフロー未検出 — クリックで Live Gate Flow を開く',
    };
  }

  const wfMeta = catalogs[workflowId];
  const ex = wfMeta
    ? countExecutionSummary(gateExecution ?? {}, wfMeta)
    : { done: 0, progress: 0, skip: 0, total: 0 };
  const counts = `DONE ${ex.done}/${ex.total}`;
  const detail = meta.gate || meta.phase || '—';
  const sessionPrefix = meta.sessionLabel ? `[${meta.sessionLabel}] ` : '';
  const text = `${sessionPrefix}AI-Workflow ${counts} - ${detail}`;
  const breakdown = `実行: DONE ${ex.done} / PROGRESS ${ex.progress} / SKIP ${ex.skip}`;

  if (meta.waitForUser) {
    return {
      text,
      tooltip: `${meta.nextAction ?? `${meta.phase} — ${meta.gate}`}\n${breakdown}\nクリックで Live Gate Flow を開く`,
      backgroundColor: new vscode.ThemeColor('statusBarItem.warningBackground'),
    };
  }

  const tooltip = meta.aiProcessing
    ? `${meta.aiProcessing}\n${breakdown}\nクリックで Live Gate Flow を開く`
    : `${meta.phase} — ${meta.skill}\n${breakdown}\nクリックで Live Gate Flow を開く`;

  return { text, tooltip };
}

/** Footer status bar entry for live gate workflow state. */
export class LiveGateStatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private unsub: (() => void) | undefined;

  constructor(private readonly store: GateStateStore) {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
    this.item.name = 'AI Workflow Live Gate Flow';
    this.item.command = 'workflowProgress.open';
    this.item.show();
  }

  start(): void {
    this.unsub = this.store.onChange((payload) => this.render(payload));
    const current = this.store.get();
    if (current) this.render(current);
  }

  private render(payload: ExtensionStatePayload): void {
    const view = formatView(payload);
    this.item.text = view.text;
    this.item.tooltip = view.tooltip;
    this.item.backgroundColor = view.backgroundColor;
  }

  dispose(): void {
    this.unsub?.();
    this.item.dispose();
  }
}
