import * as vscode from 'vscode';
import { LiveGatePanel } from './panel';
import { GateStateStore } from './state';
import { SkillKitWatcher } from './watcher';

let store: GateStateStore;
let watcher: SkillKitWatcher;

export function activate(context: vscode.ExtensionContext): void {
  store = new GateStateStore();
  watcher = new SkillKitWatcher(store);
  watcher.start();

  context.subscriptions.push(
    watcher,
    vscode.commands.registerCommand('workflowProgress.open', async () => {
      await store.refresh();
      LiveGatePanel.show(context.extensionUri, store);
    }),
    vscode.commands.registerCommand('workflowProgress.refresh', async () => {
      const payload = await store.refresh();
      LiveGatePanel.current?.pushState(payload);
      vscode.window.setStatusBarMessage('Workflow Progress: refreshed', 2000);
    }),
    vscode.commands.registerCommand('workflowProgress.reset', async () => {
      const payload = await store.reset();
      LiveGatePanel.current?.pushState(payload);
      vscode.window.setStatusBarMessage('Workflow Progress: detection cleared', 2000);
    }),
  );

  // Initial scan (no panel required)
  void store.refresh();
}

export function deactivate(): void {
  LiveGatePanel.current?.dispose();
}
