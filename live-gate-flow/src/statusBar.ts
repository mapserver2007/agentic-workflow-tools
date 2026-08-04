import * as vscode from 'vscode';
import type { ExtensionStatePayload, GateStatus } from './types';
import type { GateStateStore } from './state';

function countGates(states: Record<string, GateStatus>): { done: number; total: number } {
  const values = Object.values(states);
  const total = values.filter((s) => s !== 'skipped').length;
  const done = values.filter((s) => s === 'done').length;
  return { done, total };
}

function formatView(payload: ExtensionStatePayload): {
  text: string;
  tooltip: string;
  backgroundColor?: vscode.ThemeColor;
} {
  const { workflowId, meta, gateStates } = payload;

  if (!workflowId) {
    return {
      text: 'AI-Workflow — - 未検出',
      tooltip: 'ワークフロー未検出 — クリックで Live Gate Flow を開く',
    };
  }

  const { done, total } = countGates(gateStates);
  const progress = `${done}/${total}`;
  const detail = meta.gate || meta.phase || '—';
  const text = `AI-Workflow ${progress} - ${detail}`;

  if (meta.waitForUser) {
    return {
      text,
      tooltip: meta.nextAction ?? `${meta.phase} — ${meta.gate}\nクリックで Live Gate Flow を開く`,
      backgroundColor: new vscode.ThemeColor('statusBarItem.warningBackground'),
    };
  }

  const tooltip = meta.aiProcessing
    ? `${meta.aiProcessing}\nクリックで Live Gate Flow を開く`
    : `${meta.phase} — ${meta.skill}\nクリックで Live Gate Flow を開く`;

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
