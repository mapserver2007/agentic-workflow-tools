import * as vscode from 'vscode';
import type { ExtensionStatePayload, HostToWebviewMessage, WebviewToHostMessage } from './types';
import type { GateStateStore } from './state';

export class LiveGatePanel {
  public static current: LiveGatePanel | undefined;
  public static readonly viewType = 'workflowProgress.liveGate';

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private unsub: (() => void) | undefined;

  private constructor(
    panel: vscode.WebviewPanel,
    private readonly extensionUri: vscode.Uri,
    private readonly store: GateStateStore,
  ) {
    this.panel = panel;
    this.panel.webview.html = this.getHtml(this.panel.webview);
    this.panel.onDidDispose(() => this.dispose(), null, this.disposables);

    this.panel.webview.onDidReceiveMessage(
      async (msg: WebviewToHostMessage) => {
        if (msg.type === 'ready') {
          const payload = this.store.get() ?? (await this.store.refresh());
          this.post({ type: 'init', payload });
        } else if (msg.type === 'refresh') {
          const payload = await this.store.refresh();
          this.post({ type: 'state', payload });
        }
      },
      null,
      this.disposables,
    );

    this.unsub = this.store.onChange((payload) => {
      this.post({ type: 'state', payload });
    });
  }

  public static show(extensionUri: vscode.Uri, store: GateStateStore): LiveGatePanel {
    const column = vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One;

    if (LiveGatePanel.current) {
      LiveGatePanel.current.panel.reveal(column);
      void store.refresh().then((payload) => {
        LiveGatePanel.current?.post({ type: 'state', payload });
      });
      return LiveGatePanel.current;
    }

    const panel = vscode.window.createWebviewPanel(
      LiveGatePanel.viewType,
      'AI Workflow Live Gate Flow',
      column,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, 'media')],
      },
    );

    LiveGatePanel.current = new LiveGatePanel(panel, extensionUri, store);
    return LiveGatePanel.current;
  }

  public post(message: HostToWebviewMessage): void {
    void this.panel.webview.postMessage(message);
  }

  public pushState(payload: ExtensionStatePayload): void {
    this.post({ type: 'state', payload });
  }

  private getHtml(webview: vscode.Webview): string {
    const cssUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'webview.css'));
    const jsUri = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, 'media', 'webview.js'));
    const nonce = getNonce();

    return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';" />
  <link rel="stylesheet" href="${cssUri}" />
  <title>AI Workflow Live Gate Flow</title>
</head>
<body>
  <div class="page">
    <div class="eyebrow">AI workflow · live gate visualization</div>
    <h1>Workflow progress — live gate flow</h1>
    <p class="subtitle">
      skill-kit 成果物（reports / artifacts / maintenance-docs / GOTCHAS）から実行中ワークフローを自動判定し、
      検出時のみ <strong>LIVE GATE FLOW</strong> に工程ブロックを表示します（未検出時は空）。
    </p>

    <div class="top-row">
      <span class="badge"><strong id="b-campaign">—</strong></span>
      <span class="badge" id="b-report">—</span>
      <span class="badge"><strong id="b-gates">—</strong> gates</span>
      <span class="badge">workflow: <strong id="b-workflow">—</strong></span>
      <button class="btn" id="btn-refresh" type="button">Refresh</button>
    </div>

    <div class="stats">
      <div class="stat-card">
        <div class="stat-label">Gates passed</div>
        <div class="stat-value"><span id="stat-done">0</span><span style="font-size:0.85rem;color:var(--muted)"> / <span id="stat-total">0</span></span></div>
        <div class="stat-sub">チェックポイント通過</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Active phase</div>
        <div class="stat-value" id="stat-phase" style="font-size:1.05rem">—</div>
        <div class="stat-sub" id="stat-phase-sub">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Current gate</div>
        <div class="stat-value" id="stat-gate" style="font-size:0.95rem">—</div>
        <div class="stat-sub" id="stat-skill">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">AI model</div>
        <div class="stat-value" id="stat-model-role" style="font-size:0.95rem">—</div>
        <div class="stat-sub" id="stat-model-name">—</div>
      </div>
    </div>

    <div class="status-banner mode-processing" id="status-banner">
      <div class="status-label" id="status-label">AI PROCESSING</div>
      <div class="status-body" id="status-body">—</div>
    </div>

    <section class="panel chain-panel">
      <h2>LIVE GATE FLOW</h2>
      <p class="hint">各工程の確認ポイントが順に点灯 · 矢印が進行を追跡</p>
      <div class="chain-wrap" id="chain-wrap">
        <svg class="flow-svg" id="flow-svg" aria-hidden="true">
          <defs>
            <linearGradient id="arrowGrad" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.3"/>
              <stop offset="100%" stop-color="#fbbf24"/>
            </linearGradient>
          </defs>
          <path class="flow-path-base" id="flow-path-base" d=""/>
          <path class="flow-path-active" id="flow-path-active" d=""/>
          <polygon class="flow-head" id="flow-head" points="" style="opacity:0"/>
        </svg>
        <div class="chain" id="chain"></div>
        <div class="chain-empty" id="chain-empty">
          ワークフロー未検出 — reports / artifacts / maintenance-docs / GOTCHAS を監視しています
        </div>
      </div>
    </section>

    <section class="panel">
      <h2>Live gate stream</h2>
      <div class="stream">
        <table class="stream-table">
          <colgroup>
            <col class="col-time">
            <col class="col-step">
            <col class="col-gate">
            <col class="col-skill">
            <col class="col-model">
            <col class="col-prompt">
          </colgroup>
          <thead>
            <tr>
              <th>time</th>
              <th>step</th>
              <th>gate</th>
              <th>skill</th>
              <th>model</th>
              <th>prompt</th>
            </tr>
          </thead>
          <tbody id="stream-body"></tbody>
        </table>
      </div>
    </section>
  </div>
  <script nonce="${nonce}" src="${jsUri}"></script>
</body>
</html>`;
  }

  public dispose(): void {
    LiveGatePanel.current = undefined;
    this.unsub?.();
    this.panel.dispose();
    while (this.disposables.length) {
      this.disposables.pop()?.dispose();
    }
  }
}

function getNonce(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let text = '';
  for (let i = 0; i < 32; i++) text += chars.charAt(Math.floor(Math.random() * chars.length));
  return text;
}
