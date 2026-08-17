import * as vscode from 'vscode';
import { LiveGatePanel } from './panel';
import { GateStateStore } from './state';
import { LiveGateStatusBar } from './statusBar';
import { SkillKitWatcher } from './watcher';

let store: GateStateStore;
let watcher: SkillKitWatcher;

export function activate(context: vscode.ExtensionContext): void {
  store = new GateStateStore(context);
  watcher = new SkillKitWatcher(store);
  const statusBar = new LiveGateStatusBar(store);
  watcher.start();
  statusBar.start();

  context.subscriptions.push(
    watcher,
    statusBar,
    vscode.commands.registerCommand('workflowProgress.open', async () => {
      await store.hydrate();
      LiveGatePanel.show(context.extensionUri, store);
    }),
    vscode.commands.registerCommand('workflowProgress.refresh', async () => {
      const payload = await store.refresh();
      LiveGatePanel.current?.pushState(payload);
      vscode.window.setStatusBarMessage('AI Workflow: flow log reloaded', 2000);
    }),
    vscode.commands.registerCommand('workflowProgress.reset', async () => {
      const payload = await store.reset();
      LiveGatePanel.current?.pushState(payload);
      vscode.window.setStatusBarMessage('AI Workflow: campaign selection cleared', 2000);
    }),
    vscode.commands.registerCommand('workflowProgress.followActive', async () => {
      const payload = await store.setFollowMode('follow');
      LiveGatePanel.current?.pushState(payload);
      vscode.window.setStatusBarMessage('AI Workflow: Follow Active Campaign', 2000);
    }),
    vscode.commands.registerCommand('workflowProgress.openFlowLogFolder', async () => {
      const dir = await store.getFlowLog().ensureLogsDir();
      if (!dir) {
        vscode.window.showWarningMessage(
          'AI Workflow: workspace storage is unavailable (open a folder workspace).',
        );
        return;
      }
      await vscode.commands.executeCommand('revealFileInOS', dir);
      vscode.window.setStatusBarMessage(`AI Workflow: flow logs → ${dir.fsPath}`, 4000);
    }),
  );

  // Restore from flow log when a campaign is selected; else empty initial state
  void store.hydrate();
}

export function deactivate(): void {
  LiveGatePanel.current?.dispose();
}
