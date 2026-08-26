/* global acquireVsCodeApi */
(function () {
  'use strict';

  const vscode = acquireVsCodeApi();

  const TYPE_CLASS = {
    '自動': 'auto', STOP: 'stop', '委譲': 'delegate', 'ルール': 'rule',
    '条件': 'conditional', '成果物': 'artifact', '手動': 'artifact',
  };

  let catalogs = {};
  let activeWfId = null;
  let gateOrder = [];
  let gateActors = {};
  let selectedCampaignSlug = null;
  let campaignSelectBusy = false;
  /** Gate whose log drawer is open (null = closed). */
  let openGateId = null;
  /** Fine-grained progress.jsonl events (drawer only; never from coarse stream). */
  let lastDetailEvents = [];
  /** Parsed `{slug}-review.md` group counts for the review node sublabel. */
  let lastReviewGroupProgress = null;
  /** Drawer kind filter: all | prompt | shell | subagent */
  let logKindFilter = 'all';
  const nodeEls = {};
  const connEls = {};
  const vertConnEls = {};

  function wf() {
    return activeWfId ? catalogs[activeWfId] : null;
  }
  function getCatalog() {
    return wf()?.catalog || [];
  }
  function getSkip() {
    return new Set(wf()?.skip || []);
  }

  function rebuildGateOrder() {
    gateOrder = getCatalog()
      .flatMap((p) => p.gates.map((g) => ({
        ...g, phaseId: p.id, phaseLabel: p.label, phaseShort: p.short,
      })))
      .filter((g) => !getSkip().has(g.id));
  }

  function roleLabel(role) {
    if (role === 'main') return 'MAIN';
    if (role === 'sub') return 'SUB';
    if (role === 'script') return 'SCRIPT';
    if (role === 'skill') return 'SKILL';
    return String(role || '').toUpperCase();
  }

  function renderNodeModels(gateId) {
    const info = gateActors[gateId];
    if (!info?.rows?.length) return '';
    const agentRows = info.rows.filter((r) => r.layer === 'agent');
    const toolRows = info.rows.filter((r) => r.layer === 'tool');
    let html = '<div class="node-models">';
    if (agentRows.length) {
      html += '<div class="node-model-section agent-section">';
      html += agentRows.map((m) => actorRowHtml(m)).join('');
      html += '</div>';
    }
    if (toolRows.length) {
      html += '<div class="node-model-section tool-section">';
      html += toolRows.map((m) => actorRowHtml(m)).join('');
      html += '</div>';
    }
    html += '</div>';
    return html;
  }

  function actorRowHtml(m) {
    const observed = m.observed === true;
    const est = !observed;
    const raw = String(m.name ?? '').trim();
    // `—` is the "no static value configured" placeholder from the host side.
    const hasName = raw !== '' && raw !== '—' && raw !== '-';
    const name = hasName ? (est ? '~' + raw : raw) : '-';
    const isAgent = m.role === 'main' || m.role === 'sub';
    const lines = [];
    if (m.detail) {
      lines.push(m.detail);
    } else if (m.role === 'script' && m.name) {
      lines.push(m.name);
    } else if (isAgent && est && hasName) {
      lines.push('モデル推定 — config.yaml / mainAgentModel 設定値');
    } else if (isAgent && est) {
      lines.push('モデル未実測 — progress.jsonl / agent-transcripts に記録なし');
    }
    lines.push(est ? 'ゲート帰属: 未実測（証跡なし）' : 'ゲート帰属: 実測');
    const title = `title="${esc(lines.join(' / '))}"`;
    return `
        <div class="node-model-row ${m.role}${est ? ' estimated' : ' observed'}" ${title}>
          <span class="model-role">${roleLabel(m.role)}</span>
          <span class="model-name">${esc(name)}</span>
        </div>`;
  }

  /**
   * Map gate execution evidence → box badge. `infer` (progress marked the phase
   * done but nothing proves the gate ran) is SKIP, not DONE.
   */
  function executionBadge(ex) {
    if (ex === 'done') return { label: 'DONE', cls: 'exec-done' };
    if (ex === 'active' || ex === 'wait' || ex === 'fail') return { label: 'PROGRESS', cls: 'exec-progress' };
    return { label: 'SKIP', cls: 'exec-skip' };
  }

  /** Flow logs written before execution evidence existed fall back to progress states. */
  function effectiveExecution(states, execution) {
    if (execution && Object.keys(execution).length) return execution;
    const out = {};
    gateOrder.forEach((g) => {
      const st = states?.[g.id];
      if (st === 'done' || st === 'active' || st === 'wait' || st === 'fail') out[g.id] = st;
      else if (st === 'skipped') out[g.id] = 'skip';
      else out[g.id] = 'pending';
    });
    return out;
  }

  function esc(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function clearChainUI() {
    Object.keys(nodeEls).forEach((k) => delete nodeEls[k]);
    Object.keys(connEls).forEach((k) => delete connEls[k]);
    Object.keys(vertConnEls).forEach((k) => delete vertConnEls[k]);
    document.getElementById('chain').innerHTML = '';
    document.getElementById('chain-wrap').classList.remove('has-flow');
    lastFlowContext = null;
    clearSvgGroup('flow-edges-base');
    clearSvgGroup('flow-edges-done');
    clearSvgGroup('flow-edges-infer');
    clearSvgGroup('flow-edges-active');
    const dot = document.getElementById('flow-frontier-dot');
    if (dot) dot.style.opacity = '0';
  }

  function buildChain() {
    Object.keys(nodeEls).forEach((k) => delete nodeEls[k]);
    Object.keys(connEls).forEach((k) => delete connEls[k]);
    Object.keys(vertConnEls).forEach((k) => delete vertConnEls[k]);
    const catalog = getCatalog();
    const skip = getSkip();
    const chain = document.getElementById('chain');
    chain.innerHTML = '';
    const visiblePhases = catalog.filter((phase) =>
      phase.gates.some((g) => !skip.has(g.id)),
    );
    visiblePhases.forEach((phase, pi) => {
      const col = document.createElement('div');
      col.className = 'chain-phase';
      col.dataset.phase = phase.id;
      const hdr = document.createElement('div');
      hdr.className = 'chain-phase-hdr';
      hdr.id = 'hdr-' + phase.id;
      hdr.textContent = phase.label;
      col.appendChild(hdr);
      const nodesWrap = document.createElement('div');
      nodesWrap.className = 'chain-nodes';
      const visible = phase.gates.filter((g) => !skip.has(g.id));
      visible.forEach((g, gi) => {
        if (gi > 0) {
          const vc = document.createElement('div');
          vc.className = 'node-connector';
          vc.id = 'vconn-' + visible[gi - 1].id + '-' + g.id;
          nodesWrap.appendChild(vc);
          vertConnEls[g.id] = vc;
        }
        const el = document.createElement('div');
        el.className = 'node';
        el.id = 'node-' + g.id;
        el.dataset.gateId = g.id;
        el.setAttribute('role', 'button');
        el.setAttribute('tabindex', '0');
        el.title = `${g.name} — クリックでイベントログを表示`;
        const models = renderNodeModels(g.id);
        const sublabel = g.id === 'review'
          ? '<div class="node-sublabel" id="sublabel-review" hidden></div>'
          : '';
        el.innerHTML = `<div class="node-head"><div class="node-title">${esc(g.name)}</div><span class="exec-badge" id="exec-${g.id}" hidden></span></div><div class="node-type">${esc(g.type)}</div>${sublabel}${models}`;
        nodesWrap.appendChild(el);
        nodeEls[g.id] = el;
      });
      col.appendChild(nodesWrap);
      if (pi < visiblePhases.length - 1) {
        const conn = document.createElement('div');
        conn.className = 'chain-connector';
        conn.id = 'conn-' + phase.id;
        col.appendChild(conn);
        connEls[phase.id] = conn;
      }
      chain.appendChild(col);
    });
    document.getElementById('chain-wrap').classList.add('has-flow');
  }

  function gateMeta(gateId) {
    for (const p of getCatalog()) {
      const g = p.gates.find((x) => x.id === gateId);
      if (g) return { ...g, phaseId: p.id, phaseLabel: p.label, phaseShort: p.short };
    }
    return null;
  }

  function getPrevGateId(gateId) {
    const idx = gateOrder.findIndex((g) => g.id === gateId);
    return idx > 0 ? gateOrder[idx - 1].id : null;
  }

  let lastFlowContext = null;

  function isGateReached(gateId, states, execution) {
    const st = states?.[gateId];
    const ex = execution?.[gateId];
    if (st === 'done' || st === 'active' || st === 'wait' || st === 'fail') return true;
    if (ex === 'done' || ex === 'infer' || ex === 'active' || ex === 'wait' || ex === 'fail') return true;
    return false;
  }

  /** True when the edge from→to was actually traversed (or leads to the current frontier). */
  function isSegmentTraversed(fromId, toId, states, execution, currentId) {
    if (!isGateReached(fromId, states, execution)) return false;
    if (toId === currentId) return true;
    return isGateReached(toId, states, execution);
  }

  function findCurrentGateId(states, execution, meta) {
    for (const g of gateOrder) {
      const st = states?.[g.id];
      if (st === 'active' || st === 'wait' || st === 'fail') return g.id;
    }
    if (meta?.gate && nodeEls[meta.gate]) return meta.gate;
    let last = null;
    for (const g of gateOrder) {
      if (isGateReached(g.id, states, execution)) last = g.id;
    }
    return last;
  }

  /**
   * Origin of the overlay coordinate space. The chain scrolls horizontally, so
   * points are kept in content space (scroll offset folded in) — the SVG is
   * absolutely positioned and scrolls with the content.
   */
  function wrapOrigin() {
    const wrap = document.getElementById('chain-wrap');
    const r = wrap.getBoundingClientRect();
    return { wrap, left: r.left - wrap.scrollLeft, top: r.top - wrap.scrollTop };
  }

  /** Gap between node box edge and SVG path endpoint (px). */
  const EDGE_INSET = 8;
  /** Min vertical stroke length so marker-end direction stays downward. */
  const MIN_VERTICAL_PX = 12;
  /** Extra endpoint offset for cross-phase marker-end (horizontal entry). */
  const CROSS_MARKER_CLEARANCE = 8;
  /** Horizontal padding of `.chain-wrap` (keep in sync with webview.css). */
  const CHAIN_SIDE_PADDING = 6;

  function nodePoint(gateId, point, opts = {}) {
    const el = nodeEls[gateId];
    if (!el) return null;
    const origin = wrapOrigin();
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2 - origin.left;
    const cy = r.top + r.height / 2 - origin.top;
    const markerExtra = opts.withMarkerEnd ? (opts.crossPhase ? CROSS_MARKER_CLEARANCE : 0) : 0;
    const inset = EDGE_INSET + markerExtra;
    switch (point) {
      case 'bottom': return { x: cx, y: r.bottom - origin.top + EDGE_INSET };
      case 'top': return { x: cx, y: r.top - origin.top - EDGE_INSET };
      case 'right': return { x: r.right - origin.left + EDGE_INSET, y: cy };
      case 'left': return { x: r.left - origin.left - inset, y: cy };
      default: return { x: cx, y: cy };
    }
  }

  function segmentSpec(fromId, toId) {
    const fm = gateMeta(fromId);
    const tm = gateMeta(toId);
    if (!fm || !tm) return null;
    const crossPhase = fm.phaseId !== tm.phaseId;
    if (!crossPhase) {
      const a = nodePoint(fromId, 'bottom');
      const topRef = nodePoint(toId, 'top');
      if (!a || !topRef) return null;
      const x = (a.x + topRef.x) / 2;
      // Keep end below start (downward flow). Large marker clearance on `top` inverted short gaps.
      const endY = Math.max(a.y + MIN_VERTICAL_PX, topRef.y - 2);
      return { d: `M ${x} ${a.y} L ${x} ${endY}`, crossPhase: false };
    }
    const a = nodePoint(fromId, 'right');
    const b = nodePoint(toId, 'left', { withMarkerEnd: true, crossPhase: true });
    if (!a || !b) return null;
    const midX = a.x + Math.max(16, (b.x - a.x) * 0.5);
    const endX = Math.max(midX + MIN_VERTICAL_PX, b.x);
    return {
      d: `M ${a.x} ${a.y} L ${midX} ${a.y} L ${midX} ${b.y} L ${endX} ${b.y}`,
      crossPhase: true,
    };
  }

  function segmentPath(fromId, toId) {
    return segmentSpec(fromId, toId)?.d ?? '';
  }

  function edgeMarkerId(edgeKind, crossPhase) {
    if (crossPhase) {
      if (edgeKind === 'active') return 'arrowActiveLg';
      if (edgeKind === 'done') return 'arrowDoneLg';
      return 'arrowInferLg';
    }
    if (edgeKind === 'active') return 'arrowActive';
    if (edgeKind === 'done') return 'arrowDone';
    return 'arrowInfer';
  }

  function clearSvgGroup(id) {
    const g = document.getElementById(id);
    if (g) g.innerHTML = '';
  }

  function appendPath(groupId, d, className, markerId) {
    if (!d) return;
    const g = document.getElementById(groupId);
    if (!g) return;
    const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', d);
    p.setAttribute('class', className);
    if (markerId) p.setAttribute('marker-end', `url(#${markerId})`);
    g.appendChild(p);
  }

  /** Overlay spans the scrollable content, not just the visible pane. */
  function syncFlowSvgSize(wrap, svg) {
    const chain = document.getElementById('chain');
    const contentW = chain ? chain.scrollWidth + 2 * CHAIN_SIDE_PADDING : 0;
    const w = Math.max(1, wrap.clientWidth, contentW);
    const h = Math.max(1, wrap.clientHeight);
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(h));
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  }

  function updateFlowGraph(states, execution, meta) {
    lastFlowContext = { states, execution, meta };
    const wrap = document.getElementById('chain-wrap');
    const svg = document.getElementById('flow-svg');
    if (!wrap || !svg || !gateOrder.length) return;

    syncFlowSvgSize(wrap, svg);
    clearSvgGroup('flow-edges-base');
    clearSvgGroup('flow-edges-done');
    clearSvgGroup('flow-edges-infer');
    clearSvgGroup('flow-edges-active');

    Object.values(vertConnEls).forEach((el) => el.classList.remove('lit', 'lit-infer', 'lit-active'));
    Object.values(connEls).forEach((el) => el.classList.remove('lit', 'lit-infer', 'lit-active'));

    const currentId = findCurrentGateId(states, execution, meta);

    for (let i = 0; i < gateOrder.length - 1; i += 1) {
      const fromId = gateOrder[i].id;
      const toId = gateOrder[i + 1].id;
      if (!isSegmentTraversed(fromId, toId, states, execution, currentId)) continue;

      const spec = segmentSpec(fromId, toId);
      if (!spec) continue;
      const { d, crossPhase } = spec;

      const fromEx = execution?.[fromId] || (states?.[fromId] === 'done' ? 'infer' : '');
      const isActiveSeg = toId === currentId;
      const edgeKind = isActiveSeg ? 'active' : (fromEx === 'done' ? 'done' : 'infer');
      const markerId = edgeMarkerId(edgeKind, crossPhase);

      if (vertConnEls[toId] && !crossPhase) {
        vertConnEls[toId].classList.add(edgeKind === 'active' ? 'lit-active' : edgeKind === 'done' ? 'lit' : 'lit-infer');
      }

      if (edgeKind === 'active') {
        appendPath('flow-edges-active', d, 'flow-edge flow-edge-active', markerId);
      } else if (edgeKind === 'done') {
        appendPath('flow-edges-done', d, 'flow-edge flow-edge-done', markerId);
      } else {
        appendPath('flow-edges-infer', d, 'flow-edge flow-edge-infer', markerId);
      }
    }

    const dot = document.getElementById('flow-frontier-dot');
    if (dot && currentId) {
      const c = nodePoint(currentId, 'center');
      if (c) {
        dot.setAttribute('cx', String(c.x));
        dot.setAttribute('cy', String(c.y));
        dot.style.opacity = '1';
        const curSt = states?.[currentId];
        dot.classList.toggle('wait', curSt === 'wait');
        dot.classList.toggle('fail', curSt === 'fail');
      } else {
        dot.style.opacity = '0';
      }
    } else if (dot) {
      dot.style.opacity = '0';
    }
  }

  function refreshFlowGraph() {
    if (!lastFlowContext) return;
    updateFlowGraph(lastFlowContext.states, lastFlowContext.execution, lastFlowContext.meta);
  }

  function applyGateVisual(gateId, st, prevDone) {
    const el = nodeEls[gateId];
    if (!el) return;
    const m = gateMeta(gateId);
    const typeCls = TYPE_CLASS[m?.type] || 'artifact';
    el.className = 'node lit ' + typeCls;
    if (st === 'active' || st === 'wait') el.classList.add('current');
    if (st === 'fail') el.classList.add('fail');
    if (st === 'wait') el.classList.add('stop');

    if (m && connEls[m.phaseId] === undefined) {
      /* phase connector keyed by phase id of completed phase */
    }
    const prev = prevDone || getPrevGateId(gateId);
    if (prev && vertConnEls[gateId]) {
      /* connector styling driven by updateFlowGraph */
    }
    if (prev) {
      const prevMeta = gateMeta(prev);
      const curMeta = gateMeta(gateId);
      if (prevMeta && curMeta && prevMeta.phaseId !== curMeta.phaseId && connEls[prevMeta.phaseId]) {
        /* phase connector styling driven by updateFlowGraph */
      }
    }
    if (st === 'done' && m) {
      const hdr = document.getElementById('hdr-' + m.phaseId);
      if (hdr) {
        const phaseGates = getCatalog().find((p) => p.id === m.phaseId)?.gates
          .filter((g) => !getSkip().has(g.id)) || [];
        const allDone = phaseGates.every((g) => {
          const n = nodeEls[g.id];
          return n && (n.classList.contains('lit') || n.classList.contains('skipped'));
        });
        if (allDone) { hdr.classList.add('done'); hdr.classList.remove('active'); }
        else { hdr.classList.add('active'); }
      }
    }
    if ((st === 'active' || st === 'wait' || st === 'fail') && m) {
      const hdr = document.getElementById('hdr-' + m.phaseId);
      if (hdr) { hdr.classList.add('active'); hdr.classList.remove('done'); }
    }
  }

  function resetChain() {
    Object.values(nodeEls).forEach((el) => { el.className = 'node off'; });
    Object.values(connEls).forEach((el) => el.classList.remove('lit', 'lit-infer', 'lit-active'));
    Object.values(vertConnEls).forEach((el) => el.classList.remove('lit', 'lit-infer', 'lit-active'));
    document.querySelectorAll('.chain-phase-hdr').forEach((h) => h.classList.remove('active', 'done'));
    lastFlowContext = null;
  }

  function applyReviewSublabel(progress) {
    const el = document.getElementById('sublabel-review');
    if (!el) return;
    if (!progress || !progress.must || !progress.should || !progress.none) {
      el.hidden = true;
      el.textContent = '';
      return;
    }
    el.hidden = false;
    el.textContent =
      `必須 ${progress.must.done}/${progress.must.total}` +
      ` · 推奨 ${progress.should.done}/${progress.should.total}` +
      ` · 不要 ${progress.none.done}/${progress.none.total}`;
  }

  function applyGateBadges(execution) {
    gateOrder.forEach((g) => {
      const slot = document.getElementById('exec-' + g.id);
      if (!slot) return;
      const badge = executionBadge(execution?.[g.id]);
      slot.hidden = false;
      slot.className = 'exec-badge ' + badge.cls;
      slot.textContent = badge.label;
    });
  }

  function executionSummary(execution) {
    const visible = gateOrder;
    let done = 0;
    let progress = 0;
    let skip = 0;
    visible.forEach((g) => {
      const label = executionBadge(execution?.[g.id]).label;
      if (label === 'DONE') done += 1;
      else if (label === 'PROGRESS') progress += 1;
      else skip += 1;
    });
    return { done, progress, skip, total: visible.length };
  }

  function setStatusBanner(waitForUser, body) {
    const banner = document.getElementById('status-banner');
    const label = document.getElementById('status-label');
    const bodyEl = document.getElementById('status-body');
    banner.classList.toggle('mode-wait', !!waitForUser);
    banner.classList.toggle('mode-processing', !waitForUser);
    label.textContent = waitForUser ? 'NEXT ACTION' : 'AI PROCESSING';
    bodyEl.textContent = body || '—';
  }

  function renderFromStates(states, meta, execution) {
    resetChain();
    const gateExec = effectiveExecution(states, execution);
    let prevDone = null;
    gateOrder.forEach((g) => {
      if (states[g.id] === 'skipped') { nodeEls[g.id]?.classList.add('skipped'); return; }
      if (gateExec[g.id] === 'done') { applyGateVisual(g.id, 'done', prevDone); prevDone = g.id; }
    });
    gateOrder.forEach((g) => {
      const st = gateExec[g.id];
      if (states[g.id] === 'skipped') return;
      if (st === 'active' || st === 'wait' || st === 'fail') applyGateVisual(g.id, st, prevDone);
    });

    applyGateBadges(gateExec);
    applyReviewSublabel(lastReviewGroupProgress);

    const ex = executionSummary(gateExec);
    document.getElementById('b-gates').textContent =
      `DONE ${ex.done} / PROGRESS ${ex.progress} / SKIP ${ex.skip}`;
    document.getElementById('b-campaign').textContent = meta.campaign || '—';
    document.getElementById('b-report').textContent = meta.report || '—';
    setStatusBanner(
      meta.waitForUser,
      meta.waitForUser ? meta.nextAction : meta.aiProcessing,
    );
    requestAnimationFrame(() => updateFlowGraph(states, gateExec, meta));
  }

  function renderCampaignSelect(campaigns, selectedSlug) {
    const sel = document.getElementById('campaign-select');
    if (!sel) return;

    campaignSelectBusy = true;
    sel.innerHTML = '';

    if (!campaigns?.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '— キャンペーン未検出 —';
      sel.appendChild(opt);
      sel.disabled = true;
      selectedCampaignSlug = null;
      campaignSelectBusy = false;
      return;
    }

    sel.disabled = false;

    // Placeholder: host selectedCampaignSlug === null means initial/empty state.
    // Do NOT auto-pick campaigns[0] — that re-creates the old "always progressing" UX.
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '— キャンペーンを選択 —';
    sel.appendChild(placeholder);

    for (const c of campaigns) {
      const opt = document.createElement('option');
      opt.value = c.slug;
      opt.textContent = c.label || c.slug;
      sel.appendChild(opt);
    }

    const next = selectedSlug && campaigns.some((c) => c.slug === selectedSlug)
      ? selectedSlug
      : '';
    sel.value = next;
    selectedCampaignSlug = next || null;
    campaignSelectBusy = false;
  }

  function applyEmpty(meta) {
    activeWfId = null;
    gateOrder = [];
    lastReviewGroupProgress = null;
    clearChainUI();
    document.getElementById('b-workflow').textContent = '—';
    document.getElementById('b-campaign').textContent = '—';
    document.getElementById('b-report').textContent = '—';
    document.getElementById('b-gates').textContent = '—';
    const body = meta?.aiProcessing || 'ワークフローを検出待ち…';
    setStatusBanner(false, body);
  }

  /* ---- Gate event log drawer ---------------------------------------- */

  function markSelectedNode(gateId) {
    Object.entries(nodeEls).forEach(([id, el]) => {
      el.classList.toggle('selected', id === gateId);
    });
  }

  function syncLogFilterChips() {
    document.querySelectorAll('#gate-log-filters .log-filter').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.kind === logKindFilter);
    });
  }

  function setLogKindFilter(kind) {
    logKindFilter = kind || 'all';
    syncLogFilterChips();
    renderGateLogDrawer();
  }

  /**
   * The drawer overlays the flow, so open it on the side that does not cover the
   * clicked gate. When both sides would cover it, keep the side with more clearance.
   */
  function drawerSideForGate(gateId, drawer) {
    const el = nodeEls[gateId];
    if (!el) return 'right';
    const w = drawer.getBoundingClientRect().width || 440;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const coveredOnRight = r.right > vw - w;
    const coveredOnLeft = r.left < w;
    if (coveredOnRight && !coveredOnLeft) return 'left';
    if (coveredOnLeft && !coveredOnRight) return 'right';
    if (coveredOnLeft && coveredOnRight) {
      return r.left > vw - r.right ? 'left' : 'right';
    }
    return 'right';
  }

  /**
   * Pin the off-screen start transform without animating it, then flush layout
   * before opening. Relying on the stylesheet value alone skips the slide on the
   * first click and whenever the side flips within the same frame.
   */
  function openDrawerOnSide(drawer, side) {
    const wantLeft = side === 'left';
    if (drawer.classList.contains('open') && drawer.classList.contains('side-left') === wantLeft) {
      return;
    }
    drawer.classList.remove('open');
    drawer.classList.toggle('side-left', wantLeft);
    drawer.style.transition = 'none';
    drawer.style.transform = wantLeft ? 'translateX(-100%)' : 'translateX(100%)';
    void drawer.offsetWidth;
    drawer.style.transition = '';
    drawer.style.transform = '';
    drawer.classList.add('open');
  }

  function openGateDrawer(gateId) {
    const drawer = document.getElementById('gate-drawer');
    // Measure before the open transition so the node position is the clicked one.
    const side = drawerSideForGate(gateId, drawer);
    openGateId = gateId;
    openDrawerOnSide(drawer, side);
    drawer.setAttribute('aria-hidden', 'false');
    markSelectedNode(gateId);
    renderGateLogDrawer();
    vscode.postMessage({ type: 'openGateLog', gateId });
  }

  function closeGateDrawer() {
    if (!openGateId) return;
    openGateId = null;
    logKindFilter = 'all';
    syncLogFilterChips();
    const drawer = document.getElementById('gate-drawer');
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
    markSelectedNode(null);
    vscode.postMessage({ type: 'closeGateLog' });
  }

  function logClock(ts) {
    if (!ts) return '--:--:--';
    const ms = Date.parse(ts);
    if (Number.isNaN(ms)) return ts;
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function kindBadgeLabel(kind) {
    if (kind === 'evidence') return 'GATE';
    if (kind === 'prompt') return 'PROMPT';
    if (kind === 'shell') return 'SHELL';
    if (kind === 'subagent_start' || kind === 'subagent_stop') return 'SUBAGENT';
    if (kind === 'review_start') return 'REVIEW';
    return String(kind || 'EVENT').toUpperCase();
  }

  function kindFilterMatch(ev, filter) {
    if (filter === 'all') return true;
    if (filter === 'subagent') {
      return ev.kind === 'subagent_start' || ev.kind === 'subagent_stop';
    }
    if (filter === 'evidence') return ev.kind === 'evidence';
    return ev.kind === filter;
  }

  function detailItemHtml(ev) {
    const status =
      ev.status === 'fail'
        ? 'fail'
        : ev.status === 'info'
          ? 'info'
          : ev.status === 'active' || ev.status === 'wait'
            ? ev.status
            : 'done';
    const kindCls = esc(ev.kind || 'event');
    const actor = ev.agentModel || ev.model || '';
    const step = ev.step ? `${ev.step} · ` : '';
    const detail = actor
      ? `<div class="log-detail">${esc(actor)}</div>`
      : '';
    return `
      <div class="log-item ${status}">
        <div class="log-item-head">
          <span class="log-time">${esc(logClock(ev.ts))}</span>
          <span class="log-kind ${kindCls}">${esc(kindBadgeLabel(ev.kind))}</span>
        </div>
        <div class="log-label">${esc(step + (ev.prompt || ''))}</div>
        ${detail}
      </div>`;
  }

  /** Drawer body from detailEvents (gate + kind filters). Coarse stream is not shown. */
  function renderGateLogDrawer() {
    const logEl = document.getElementById('drawer-log');
    if (!logEl || !openGateId) return;

    const nearBottom =
      logEl.scrollHeight - logEl.scrollTop - logEl.clientHeight < 40;
    const events = (lastDetailEvents || []).filter(
      (ev) => ev.gateId === openGateId && kindFilterMatch(ev, logKindFilter),
    );
    logEl.innerHTML = events.length
      ? events.map(detailItemHtml).join('')
      : '<div class="drawer-empty">このゲートの証跡・観測イベントはありません（未達の GATE はグレー、SHELL FAIL は赤、判定不能は橙）。</div>';
    if (nearBottom) logEl.scrollTop = logEl.scrollHeight;
  }

  function renderGateLog(log) {
    if (!log || log.gateId !== openGateId) return;

    document.getElementById('drawer-phase').textContent = log.phaseLabel || '—';
    document.getElementById('drawer-title').textContent = log.gateName || log.gateId;
    document.getElementById('drawer-type').textContent = log.gateType || '—';
    document.getElementById('drawer-skill').textContent = log.skill || '—';
    document.getElementById('drawer-live').hidden = !log.sessionId;

    const badge = executionBadge(log.execution);
    const badgeEl = document.getElementById('drawer-badge');
    badgeEl.className = 'exec-badge ' + badge.cls;
    badgeEl.textContent = badge.label;

    document.getElementById('drawer-actors').innerHTML = (log.actors || [])
      .map(actorRowHtml)
      .join('');

    renderGateLogDrawer();
  }

  function applyPayload(payload) {
    if (payload.catalogs) catalogs = payload.catalogs;
    gateActors = payload.gateActors || {};
    lastDetailEvents = payload.detailEvents || [];
    lastReviewGroupProgress = payload.reviewGroupProgress || null;
    renderCampaignSelect(payload.campaigns || [], payload.selectedCampaignSlug ?? null);

    const restoredBadge = document.getElementById('b-restored');
    if (restoredBadge) {
      restoredBadge.hidden = !payload.restoredFromLog;
    }

    const followMode = payload.followMode === 'pin' ? 'pin' : 'follow';
    const followBadge = document.getElementById('b-follow-mode');
    const followBtn = document.getElementById('btn-follow');
    if (followBadge) {
      followBadge.textContent = followMode === 'follow' ? 'Follow' : 'Pinned';
      followBadge.classList.toggle('badge-follow', followMode === 'follow');
      followBadge.classList.toggle('badge-pinned', followMode === 'pin');
    }
    if (followBtn) {
      followBtn.hidden = followMode === 'follow';
      followBtn.disabled = followMode === 'follow';
    }

    if (!payload.workflowId) {
      closeGateDrawer();
      applyEmpty(payload.meta || {});
      return;
    }
    if (payload.workflowId !== activeWfId) {
      activeWfId = payload.workflowId;
    }
    rebuildGateOrder();
    buildChain();
    document.getElementById('b-workflow').textContent = wf()?.label || payload.workflowId;
    renderFromStates(payload.gateStates || {}, payload.meta || {}, payload.gateExecution || {});
    // Node elements are rebuilt on every payload; restore the drawer selection.
    markSelectedNode(openGateId);
    if (openGateId) renderGateLogDrawer();
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || !msg.type) return;
    if (msg.type === 'init' || msg.type === 'state') {
      applyPayload(msg.payload || {});
    } else if (msg.type === 'gateLog') {
      renderGateLog(msg.payload);
    }
  });

  document.getElementById('btn-refresh')?.addEventListener('click', () => {
    vscode.postMessage({ type: 'refresh' });
  });

  document.getElementById('btn-follow')?.addEventListener('click', () => {
    vscode.postMessage({ type: 'followActive' });
  });

  document.getElementById('campaign-select')?.addEventListener('change', (e) => {
    if (campaignSelectBusy) return;
    const campaignSlug = e.target.value || null;
    if (campaignSlug === selectedCampaignSlug) return;
    selectedCampaignSlug = campaignSlug;
    vscode.postMessage({ type: 'selectCampaign', campaignSlug });
  });

  // Single document-level handler: a node toggles the drawer, a click anywhere
  // outside the drawer closes it. Splitting this across elements would let the
  // outside-click close race with the node-click open.
  document.addEventListener('click', (e) => {
    const target = e.target;
    const filterBtn = target?.closest?.('#gate-log-filters .log-filter');
    if (filterBtn) {
      setLogKindFilter(filterBtn.dataset.kind || 'all');
      return;
    }
    const gateId = target?.closest?.('.node')?.dataset?.gateId;
    if (gateId) {
      if (gateId === openGateId) closeGateDrawer();
      else openGateDrawer(gateId);
      return;
    }
    if (!openGateId) return;
    if (target?.closest?.('#gate-drawer')) return;
    closeGateDrawer();
  });

  document.getElementById('chain')?.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const gateId = e.target?.closest?.('.node')?.dataset?.gateId;
    if (!gateId) return;
    e.preventDefault();
    openGateDrawer(gateId);
  });

  document.getElementById('drawer-close')?.addEventListener('click', closeGateDrawer);

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeGateDrawer();
  });

  const chainWrap = document.getElementById('chain-wrap');
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      refreshFlowGraph();
    }).observe(chainWrap);
  }

  applyEmpty({});
  vscode.postMessage({ type: 'ready' });
})();
