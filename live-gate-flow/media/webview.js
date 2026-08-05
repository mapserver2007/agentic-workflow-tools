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
  let selectedSessionId = null;
  let sessionSelectBusy = false;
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

  function resolveGateModels(g) {
    if (g.skill === 'session-handover') {
      return [{ role: 'script', model: 'workflow-gate.sh', hint: '自動スクリプト' }];
    }
    if (g.skill === 'quality-gate') {
      return [{ role: 'script', model: 'quality-gate', hint: '自動スクリプト' }];
    }
    return [{ role: 'main', model: 'main', hint: '統括AI' }];
  }

  function renderNodeModels(models) {
    if (!models?.length) return '';
    return `<div class="node-models">${models.map((m) => {
      if (m.role === 'sub') {
        return `<div class="node-model-row sub">
          <span class="model-connector">└</span>
          <span class="model-role">SUB</span>
          <span class="model-name">${esc(m.model)}</span>
          ${m.hint ? `<span class="model-hint">${esc(m.hint)}</span>` : ''}
        </div>`;
      }
      const roleLabel = m.role === 'script' ? 'SCRIPT' : 'MAIN';
      return `<div class="node-model-row ${m.role}">
        <span class="model-role">${roleLabel}</span>
        <span class="model-name">${esc(m.model)}</span>
        ${m.hint ? `<span class="model-hint">${esc(m.hint)}</span>` : ''}
      </div>`;
    }).join('')}</div>`;
  }

  const EXEC_LABEL = {
    done: 'DONE',
    skip: 'SKIP',
    infer: 'INFER',
    active: 'ACTIVE',
    wait: 'WAIT',
    fail: 'FAIL',
    pending: 'PENDING',
  };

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
    catalog.forEach((phase, pi) => {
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
        const models = resolveGateModels(g);
        el.innerHTML = `<div class="node-head"><div class="node-title">${esc(g.name)}</div><span class="exec-badge exec-pending" id="exec-${g.id}">PENDING</span></div><div class="node-type">${esc(g.type)}</div>${renderNodeModels(models)}`;
        nodesWrap.appendChild(el);
        nodeEls[g.id] = el;
      });
      col.appendChild(nodesWrap);
      if (pi < catalog.length - 1) {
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

  function wrapRect() {
    const wrap = document.getElementById('chain-wrap');
    return { wrap, wr: wrap.getBoundingClientRect() };
  }

  /** Gap between node box edge and SVG path endpoint (px). */
  const EDGE_INSET = 8;
  /** Min vertical stroke length so marker-end direction stays downward. */
  const MIN_VERTICAL_PX = 12;
  /** Extra endpoint offset for cross-phase marker-end (horizontal entry). */
  const CROSS_MARKER_CLEARANCE = 8;

  function nodePoint(gateId, point, opts = {}) {
    const el = nodeEls[gateId];
    if (!el) return null;
    const { wr } = wrapRect();
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2 - wr.left;
    const cy = r.top + r.height / 2 - wr.top;
    const markerExtra = opts.withMarkerEnd ? (opts.crossPhase ? CROSS_MARKER_CLEARANCE : 0) : 0;
    const inset = EDGE_INSET + markerExtra;
    switch (point) {
      case 'bottom': return { x: cx, y: r.bottom - wr.top + EDGE_INSET };
      case 'top': return { x: cx, y: r.top - wr.top - EDGE_INSET };
      case 'right': return { x: r.right - wr.left + EDGE_INSET, y: cy };
      case 'left': return { x: r.left - wr.left - inset, y: cy };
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

  function syncFlowSvgSize(wrap, svg) {
    const w = Math.max(1, wrap.clientWidth);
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
      const spec = segmentSpec(fromId, toId);
      if (!spec) continue;
      const { d, crossPhase } = spec;
      appendPath('flow-edges-base', d, 'flow-edge flow-edge-base');

      if (!isGateReached(fromId, states, execution)) continue;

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
    Object.values(nodeEls).forEach((el) => { el.className = 'node'; });
    Object.values(connEls).forEach((el) => el.classList.remove('lit', 'lit-infer', 'lit-active'));
    Object.values(vertConnEls).forEach((el) => el.classList.remove('lit', 'lit-infer', 'lit-active'));
    document.querySelectorAll('.chain-phase-hdr').forEach((h) => h.classList.remove('active', 'done'));
    lastFlowContext = null;
  }

  function applyExecutionBadges(execution) {
    const skip = getSkip();
    gateOrder.forEach((g) => {
      const slot = document.getElementById('exec-' + g.id);
      if (!slot) return;
      const st = skip.has(g.id) ? 'skip' : (execution?.[g.id] || 'pending');
      slot.className = 'exec-badge exec-' + st;
      slot.textContent = EXEC_LABEL[st] || String(st).toUpperCase();
    });
  }

  function executionSummary(execution) {
    const visible = gateOrder;
    let done = 0;
    let skip = 0;
    let infer = 0;
    visible.forEach((g) => {
      const st = execution?.[g.id] || 'pending';
      if (st === 'done') done += 1;
      else if (st === 'skip') skip += 1;
      else if (st === 'infer') infer += 1;
    });
    return { done, skip, infer, total: visible.length };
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

  function parseStreamTs(ts) {
    if (/^\d{2}:\d{2}:\d{2}$/.test(ts || '')) {
      const [h, m, s] = ts.split(':').map(Number);
      return h * 3600 + m * 60 + s;
    }
    const iso = Date.parse(ts || '');
    if (!Number.isNaN(iso)) return iso;
    const m = /^T\+(\d+):(\d+)$/.exec(ts || '');
    if (!m) return 0;
    return parseInt(m[1], 10) * 60 + parseInt(m[2], 10);
  }

  function sortStreamDesc(events) {
    return events.slice().sort((a, b) => parseStreamTs(b.ts) - parseStreamTs(a.ts));
  }

  function renderStreamRow(ev) {
    const gateCls = ev.status === 'fail' ? 'fail' : ev.status === 'wait' ? 'wait' : '';
    const modelCls = ev.modelRole || 'main';
    return `<tr>
      <td class="c-time">${esc(ev.ts)}</td>
      <td class="c-step">${esc(ev.step)}</td>
      <td class="c-gate ${gateCls}">${esc(ev.gate)}</td>
      <td class="c-skill">${esc(ev.skill)}</td>
      <td class="c-model ${modelCls}"><span class="model-tag">${esc(ev.modelRole || '—')}</span>${esc(ev.model || '—')}</td>
      <td class="c-prompt">${esc(ev.prompt)}</td>
    </tr>`;
  }

  function resetStream(events) {
    document.getElementById('stream-body').innerHTML =
      sortStreamDesc(events || []).map(renderStreamRow).join('');
  }

  function renderFromStates(states, streamEvents, meta, execution) {
    resetChain();
    let prevDone = null;
    gateOrder.forEach((g) => {
      const st = states[g.id];
      if (st === 'skipped') { nodeEls[g.id]?.classList.add('skipped'); return; }
      if (st === 'done') { applyGateVisual(g.id, 'done', prevDone); prevDone = g.id; }
    });
    gateOrder.forEach((g) => {
      const st = states[g.id];
      if (st === 'active' || st === 'wait' || st === 'fail') applyGateVisual(g.id, st, prevDone);
    });

    applyExecutionBadges(execution || {});

    const ex = executionSummary(execution || {});
    document.getElementById('stat-done').textContent = String(ex.done);
    document.getElementById('stat-infer').textContent = String(ex.infer);
    document.getElementById('stat-total').textContent = String(ex.total);
    document.getElementById('b-gates').textContent = `DONE ${ex.done} / INFER ${ex.infer} / ${ex.total}`;
    document.getElementById('b-campaign').textContent = meta.campaign || '—';
    document.getElementById('b-report').textContent = meta.report || '—';
    document.getElementById('stat-phase').textContent = meta.phase || '—';
    document.getElementById('stat-phase-sub').textContent = meta.phaseSub || '—';
    document.getElementById('stat-gate').textContent = meta.gate || '—';
    document.getElementById('stat-skill').textContent = meta.skill || '—';
    document.getElementById('stat-model-role').textContent = meta.modelRole || '—';
    document.getElementById('stat-model-name').textContent = meta.model || '—';
    setStatusBanner(
      meta.waitForUser,
      meta.waitForUser ? meta.nextAction : meta.aiProcessing,
    );
    resetStream(streamEvents);
    requestAnimationFrame(() => updateFlowGraph(states, execution || {}, meta));
  }

  function renderSessionSelect(sessions, selectedId) {
    const sel = document.getElementById('session-select');
    if (!sel) return;

    sessionSelectBusy = true;
    sel.innerHTML = '';

    if (!sessions?.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = '— セッション未検出 —';
      sel.appendChild(opt);
      sel.disabled = true;
      selectedSessionId = null;
      sessionSelectBusy = false;
      return;
    }

    sel.disabled = false;

    // Placeholder: host selectedSessionId === null means initial/empty state.
    // Do NOT auto-pick sessions[0] — that re-creates the old "always progressing" UX.
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '— セッションを選択 —';
    sel.appendChild(placeholder);

    for (const s of sessions) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = s.label;
      sel.appendChild(opt);
    }

    const next = selectedId && sessions.some((s) => s.id === selectedId)
      ? selectedId
      : '';
    sel.value = next;
    selectedSessionId = next || null;
    sessionSelectBusy = false;
  }

  function applyEmpty(meta) {
    activeWfId = null;
    gateOrder = [];
    clearChainUI();
    document.getElementById('b-workflow').textContent = '—';
    document.getElementById('b-campaign').textContent = '—';
    document.getElementById('b-report').textContent = '—';
    document.getElementById('b-gates').textContent = '—';
    document.getElementById('stat-done').textContent = '0';
    document.getElementById('stat-infer').textContent = '0';
    document.getElementById('stat-total').textContent = '0';
    document.getElementById('stat-phase').textContent = '—';
    document.getElementById('stat-phase-sub').textContent = '—';
    document.getElementById('stat-gate').textContent = '—';
    document.getElementById('stat-skill').textContent = '—';
    document.getElementById('stat-model-role').textContent = '—';
    document.getElementById('stat-model-name').textContent = '—';
    const body = meta?.aiProcessing || 'ワークフローを検出待ち…';
    setStatusBanner(false, body);
    resetStream([]);
  }

  function applyPayload(payload) {
    if (payload.catalogs) catalogs = payload.catalogs;
    renderSessionSelect(payload.sessions || [], payload.selectedSessionId ?? null);

    const restoredBadge = document.getElementById('b-restored');
    if (restoredBadge) {
      restoredBadge.hidden = !payload.restoredFromLog;
    }

    if (!payload.workflowId) {
      applyEmpty(payload.meta || {});
      return;
    }
    if (payload.workflowId !== activeWfId) {
      activeWfId = payload.workflowId;
      rebuildGateOrder();
      buildChain();
    } else if (!document.getElementById('chain').children.length) {
      rebuildGateOrder();
      buildChain();
    }
    document.getElementById('b-workflow').textContent = wf()?.label || payload.workflowId;
    renderFromStates(payload.gateStates || {}, payload.stream || [], payload.meta || {}, payload.gateExecution || {});
  }

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (!msg || !msg.type) return;
    if (msg.type === 'init' || msg.type === 'state') {
      applyPayload(msg.payload || {});
    }
  });

  document.getElementById('btn-refresh')?.addEventListener('click', () => {
    vscode.postMessage({ type: 'refresh' });
  });

  document.getElementById('session-select')?.addEventListener('change', (e) => {
    if (sessionSelectBusy) return;
    const sessionId = e.target.value || null;
    if (sessionId === selectedSessionId) return;
    selectedSessionId = sessionId;
    vscode.postMessage({ type: 'selectSession', sessionId });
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
