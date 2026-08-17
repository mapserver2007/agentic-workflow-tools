import * as vscode from 'vscode';
import type { ExtensionStatePayload, HostToWebviewMessage, WebviewToHostMessage } from './types';
import type { GateStateStore } from './state';
import { buildGateLog } from './gateEvents';

export class LiveGatePanel {
  public static current: LiveGatePanel | undefined;
  public static readonly viewType = 'workflowProgress.liveGate';

  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];
  private unsub: (() => void) | undefined;
  /** Gate whose log drawer is open; kept so live updates can be pushed to it. */
  private openGateId: string | null = null;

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
        } else if (msg.type === 'selectCampaign') {
          this.openGateId = null;
          const payload = await this.store.setSelectedCampaign(msg.campaignSlug);
          this.post({ type: 'state', payload });
        } else if (msg.type === 'followActive') {
          const payload = await this.store.setFollowMode('follow');
          this.post({ type: 'state', payload });
        } else if (msg.type === 'openGateLog') {
          this.openGateId = msg.gateId;
          await this.postGateLog(msg.gateId);
        } else if (msg.type === 'closeGateLog') {
          this.openGateId = null;
        }
      },
      null,
      this.disposables,
    );

    this.unsub = this.store.onChange((payload) => {
      this.post({ type: 'state', payload });
      if (this.openGateId) void this.postGateLog(this.openGateId);
    });
  }

  /** Build and push the per-gate event log (drawer content). */
  private async postGateLog(gateId: string): Promise<void> {
    const payload = this.store.get();
    const slug = this.store.getSelectedCampaignSlug();
    const sessionId = this.store.getSelectedSessionId();
    const entries = slug ? await this.store.getFlowLog().readEntries(slug) : [];
    const log = await buildGateLog(gateId, sessionId, entries, payload);
    this.post({ type: 'gateLog', payload: log });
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
  <title>AGENTIC WORKFLOW LIVE GATE FLOW</title>
</head>
<body>
  <div class="page">
    <h1><strong>AGENTIC WORKFLOW LIVE GATE FLOW</strong></h1>

    <div class="session-row">
      <label class="session-label" for="campaign-select">Campaign</label>
      <select class="session-select" id="campaign-select" aria-label="キャンペーンを選択">
        <option value="">— キャンペーンを選択 —</option>
      </select>
      <span class="badge badge-follow" id="b-follow-mode">Follow</span>
      <button class="btn" id="btn-follow" type="button" hidden>Follow</button>
      <span class="badge" id="b-restored" hidden>restored from log</span>
    </div>

    <div class="top-row">
      <span class="badge"><strong id="b-campaign">—</strong></span>
      <span class="badge" id="b-report">—</span>
      <span class="badge"><strong id="b-gates">—</strong> gates</span>
      <span class="badge">workflow: <strong id="b-workflow">—</strong></span>
      <button class="btn" id="btn-refresh" type="button">Refresh</button>
    </div>

    <div class="status-banner mode-processing" id="status-banner">
      <div class="status-label" id="status-label">AI PROCESSING</div>
      <div class="status-body" id="status-body">—</div>
    </div>

    <section class="panel chain-panel">
      <h2>LIVE GATE FLOW</h2>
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
          ワークフロー未検出 — キャンペーンを選択し、flow log / reports・artifacts の更新を待機しています
        </div>
      </div>
      <div class="chain-hint">ゲートをクリックすると、証跡（GATE）と観測イベントを時系列表示します（右側／重なる場合は左側）。</div>
    </section>
  </div>

  <aside class="gate-drawer" id="gate-drawer" aria-hidden="true" aria-label="ゲートイベントログ">
    <div class="drawer-head">
      <div class="drawer-title-row">
        <div>
          <div class="drawer-eyebrow" id="drawer-phase">—</div>
          <div class="drawer-title" id="drawer-title">—</div>
        </div>
        <button class="drawer-close" id="drawer-close" type="button" aria-label="閉じる">×</button>
      </div>
      <div class="drawer-badges">
        <span class="exec-badge" id="drawer-badge">—</span>
        <span class="drawer-chip" id="drawer-type">—</span>
        <span class="drawer-chip" id="drawer-skill">—</span>
        <span class="drawer-live" id="drawer-live"><span class="live-dot"></span>LIVE</span>
      </div>
    </div>
    <div class="drawer-actors" id="drawer-actors"></div>
    <div class="gate-log-filters" id="gate-log-filters" role="group" aria-label="イベント種別フィルタ">
      <button type="button" class="log-filter active" data-kind="all">ALL</button>
      <button type="button" class="log-filter" data-kind="evidence">GATE</button>
      <button type="button" class="log-filter" data-kind="prompt">PROMPT</button>
      <button type="button" class="log-filter" data-kind="shell">SHELL</button>
      <button type="button" class="log-filter" data-kind="subagent">SUBAGENT</button>
    </div>
    <div class="drawer-log" id="drawer-log"></div>
  </aside>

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
