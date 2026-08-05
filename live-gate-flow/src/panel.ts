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
          const payload = this.store.get() ?? (await this.store.hydrate());
          this.post({ type: 'init', payload });
        } else if (msg.type === 'refresh') {
          const payload = await this.store.refresh();
          this.post({ type: 'state', payload });
        } else if (msg.type === 'selectSession') {
          const payload = await this.store.setSelectedSession(msg.sessionId);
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
      void store.hydrate().then((payload) => {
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

    <div class="session-row">
      <label class="session-label" for="session-select">Session</label>
      <select class="session-select" id="session-select" aria-label="セッションを選択">
        <option value="">— セッションを選択 —</option>
      </select>
      <span class="badge" id="b-restored" hidden>restored from log</span>
    </div>

    <div class="top-row">
      <span class="badge"><strong id="b-campaign">—</strong></span>
      <span class="badge" id="b-report">—</span>
      <span class="badge"><strong id="b-gates">—</strong> gates</span>
      <span class="badge">workflow: <strong id="b-workflow">—</strong></span>
      <button class="btn" id="btn-refresh" type="button">Refresh</button>
    </div>

    <div class="stats">
      <div class="stat-card">
        <div class="stat-label">Executed (DONE)</div>
        <div class="stat-value"><span id="stat-done">0</span><span style="font-size:0.85rem;color:var(--muted)"> / <span id="stat-total">0</span></span></div>
        <div class="stat-sub">INFER（推定のみ）: <span id="stat-infer">0</span></div>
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
      <p class="hint">Attack-chain 風の経路表示 · 実線=DONE実行済 / 点線=INFER推定 / 橙点線=現在位置</p>
      <div class="flow-legend" aria-hidden="true">
        <span class="legend-item"><i class="legend-line legend-done"></i>DONE 経路</span>
        <span class="legend-item"><i class="legend-line legend-infer"></i>INFER 経路</span>
        <span class="legend-item"><i class="legend-line legend-active"></i>現在フロント</span>
        <span class="legend-item"><i class="legend-line legend-base"></i>未到達</span>
      </div>
      <div class="chain-wrap" id="chain-wrap">
        <div class="chain" id="chain"></div>
        <svg class="flow-svg" id="flow-svg" aria-hidden="true">
          <defs>
            <linearGradient id="gradActive" x1="0%" y1="0%" x2="100%" y2="0%">
              <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.35"/>
              <stop offset="100%" stop-color="#fbbf24"/>
            </linearGradient>
            <marker id="arrowDone" markerWidth="6" markerHeight="6" refX="5.4" refY="3" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0,0 L6,3 L0,6 Z" fill="#4ade80"/>
            </marker>
            <marker id="arrowInfer" markerWidth="6" markerHeight="6" refX="5.4" refY="3" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0,0 L6,3 L0,6 Z" fill="#fcd34d"/>
            </marker>
            <marker id="arrowActive" markerWidth="7" markerHeight="7" refX="6.3" refY="3.5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0,0 L7,3.5 L0,7 Z" fill="#fbbf24"/>
            </marker>
            <marker id="arrowDoneLg" markerWidth="8" markerHeight="8" refX="7.2" refY="4" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0,0 L8,4 L0,8 Z" fill="#4ade80"/>
            </marker>
            <marker id="arrowInferLg" markerWidth="8" markerHeight="8" refX="7.2" refY="4" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0,0 L8,4 L0,8 Z" fill="#fcd34d"/>
            </marker>
            <marker id="arrowActiveLg" markerWidth="9" markerHeight="9" refX="8.1" refY="4.5" orient="auto" markerUnits="userSpaceOnUse">
              <path d="M0,0 L9,4.5 L0,9 Z" fill="#fbbf24"/>
            </marker>
          </defs>
          <g id="flow-edges-base" class="flow-edges-base"></g>
          <g id="flow-edges-infer" class="flow-edges-infer"></g>
          <g id="flow-edges-done" class="flow-edges-done"></g>
          <g id="flow-edges-active" class="flow-edges-active"></g>
          <circle id="flow-frontier-dot" class="flow-frontier-dot" r="5" cx="0" cy="0" style="opacity:0"/>
        </svg>
        <div class="chain-empty" id="chain-empty">
          ワークフロー未検出 — セッションを選択し、flow log / reports・artifacts の更新を待機しています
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
