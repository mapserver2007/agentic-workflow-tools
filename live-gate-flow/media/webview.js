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
    updateFlowArrow(null, null);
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
        el.innerHTML = `<div class="node-title">${esc(g.name)}</div><div class="node-type">${esc(g.type)}</div>${renderNodeModels(models)}`;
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

  function syncFlowSvgSize(wrap, svg) {
    const w = Math.max(1, wrap.clientWidth);
    const h = Math.max(1, wrap.clientHeight);
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(h));
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  }

  function updateFlowArrow(fromId, toId) {
    const wrap = document.getElementById('chain-wrap');
    const svg = document.getElementById('flow-svg');
    const base = document.getElementById('flow-path-base');
    const active = document.getElementById('flow-path-active');
    const head = document.getElementById('flow-head');
    if (!toId || !nodeEls[toId]) {
      base.setAttribute('d', '');
      active.setAttribute('d', '');
      head.style.opacity = '0';
      return;
    }
    syncFlowSvgSize(wrap, svg);
    const toEl = nodeEls[toId];
    const wr = wrap.getBoundingClientRect();
    const tr = toEl.getBoundingClientRect();
    let x1, y1, x2, y2;
    if (fromId && nodeEls[fromId]) {
      const fromEl = nodeEls[fromId];
      const fr = fromEl.getBoundingClientRect();
      const fromMeta = gateMeta(fromId);
      const toMeta = gateMeta(toId);
      const samePhase = fromMeta && toMeta && fromMeta.phaseId === toMeta.phaseId;
      if (samePhase) {
        x1 = fr.left + fr.width / 2 - wr.left;
        y1 = fr.bottom - wr.top;
        x2 = tr.left + tr.width / 2 - wr.left;
        y2 = tr.top - wr.top;
      } else {
        x1 = fr.right - wr.left;
        y1 = fr.top + fr.height / 2 - wr.top;
        x2 = tr.left - wr.left;
        y2 = tr.top + tr.height / 2 - wr.top;
      }
    } else {
      x1 = tr.left - wr.left - 20;
      y1 = tr.top + tr.height / 2 - wr.top;
      x2 = tr.left - wr.left;
      y2 = y1;
    }
    const d = `M ${x1} ${y1} L ${x2} ${y2}`;
    base.setAttribute('d', d);
    active.setAttribute('d', d);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const size = 7;
    const hx = x2;
    const hy = y2;
    const p1 = `${hx},${hy}`;
    const p2 = `${hx - size * Math.cos(angle - Math.PI / 6)},${hy - size * Math.sin(angle - Math.PI / 6)}`;
    const p3 = `${hx - size * Math.cos(angle + Math.PI / 6)},${hy - size * Math.sin(angle + Math.PI / 6)}`;
    head.setAttribute('points', `${p1} ${p2} ${p3}`);
    head.style.opacity = '1';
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
    if (prev && vertConnEls[gateId]) vertConnEls[gateId].classList.add('lit');
    if (prev) {
      const prevMeta = gateMeta(prev);
      const curMeta = gateMeta(gateId);
      if (prevMeta && curMeta && prevMeta.phaseId !== curMeta.phaseId && connEls[prevMeta.phaseId]) {
        connEls[prevMeta.phaseId].classList.add('lit');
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
      requestAnimationFrame(() => updateFlowArrow(prev, gateId));
    }
  }

  function resetChain() {
    Object.values(nodeEls).forEach((el) => { el.className = 'node'; });
    Object.values(connEls).forEach((el) => el.classList.remove('lit'));
    Object.values(vertConnEls).forEach((el) => el.classList.remove('lit'));
    document.querySelectorAll('.chain-phase-hdr').forEach((h) => h.classList.remove('active', 'done'));
    updateFlowArrow(null, null);
  }

  function globalSummary(states) {
    const gates = getCatalog().flatMap((s) => s.gates).filter((g) => !getSkip().has(g.id));
    return {
      done: gates.filter((g) => states[g.id] === 'done').length,
      total: gates.length,
    };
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

  function renderFromStates(states, streamEvents, meta) {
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

    const g = globalSummary(states);
    document.getElementById('stat-done').textContent = String(g.done);
    document.getElementById('stat-total').textContent = String(g.total);
    document.getElementById('b-gates').textContent = `${g.done}/${g.total}`;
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
  }

  function applyEmpty() {
    activeWfId = null;
    gateOrder = [];
    clearChainUI();
    document.getElementById('b-workflow').textContent = '—';
    document.getElementById('b-campaign').textContent = '—';
    document.getElementById('b-report').textContent = '—';
    document.getElementById('b-gates').textContent = '—';
    document.getElementById('stat-done').textContent = '0';
    document.getElementById('stat-total').textContent = '0';
    document.getElementById('stat-phase').textContent = '—';
    document.getElementById('stat-phase-sub').textContent = '—';
    document.getElementById('stat-gate').textContent = '—';
    document.getElementById('stat-skill').textContent = '—';
    document.getElementById('stat-model-role').textContent = '—';
    document.getElementById('stat-model-name').textContent = '—';
    setStatusBanner(false, 'ワークフローを検出待ち…');
    resetStream([]);
  }

  function applyPayload(payload) {
    if (payload.catalogs) catalogs = payload.catalogs;
    if (!payload.workflowId) {
      applyEmpty();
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
    renderFromStates(payload.gateStates || {}, payload.stream || [], payload.meta || {});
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

  const chainWrap = document.getElementById('chain-wrap');
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(() => {
      const cur = document.querySelector('.node.current');
      if (!cur) return;
      const id = cur.dataset.gateId;
      const idx = gateOrder.findIndex((g) => g.id === id);
      const prev = idx > 0 ? gateOrder[idx - 1].id : null;
      updateFlowArrow(prev, id);
    }).observe(chainWrap);
  }

  applyEmpty();
  vscode.postMessage({ type: 'ready' });
})();
