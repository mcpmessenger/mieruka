/**
 * app/dashboard/app.js — client-side JS for the Mieruka dashboard.
 *
 * Handles:
 *  - Run page: start-run button, SSE progress stream, live token counters
 *  - History page: client-side column sorting
 *  - Nav: highlight the current page link
 */

(function () {
  'use strict';

  // ── Nav: highlight current page ─────────────────────────────────────────────
  const currentPath = window.location.pathname.replace(/\/$/, '') || '/';
  document.querySelectorAll('nav a').forEach(a => {
    const href = a.getAttribute('href').replace(/\/$/, '') || '/';
    if (href === currentPath) a.classList.add('active');
  });

  // ── Shared: POST /api/run and consume the SSE stream ─────────────────────────
  function streamRun(scenarioId, model, onMessage) {
    return fetch('/api/run', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scenarioId, model }),
    }).then(response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      function read() {
        return reader.read().then(({ done, value }) => {
          if (done) return;
          buf += decoder.decode(value, { stream: true });
          const parts = buf.split('\n\n');
          buf = parts.pop();
          for (const part of parts) {
            if (!part.startsWith('data: ')) continue;
            try { onMessage(JSON.parse(part.slice(6))); } catch { /* skip malformed */ }
          }
          return read();
        });
      }
      return read();
    });
  }

  // ── Trace page: one-click rerun (same scenario, same model) ───────────────────
  const rerunBtn = document.querySelector('.rerun-btn');
  if (rerunBtn) {
    const status = document.getElementById('rerun-status');
    rerunBtn.addEventListener('click', () => {
      rerunBtn.disabled = true;
      status.textContent = 'Running…';
      streamRun(rerunBtn.dataset.scenario, rerunBtn.dataset.model, msg => {
        if (msg.type === 'progress') status.textContent = msg.line.trim().slice(0, 100);
        if (msg.type === 'done') {
          if (msg.runId) {
            window.location.href = `/receipt?runId=${msg.runId}`;
          } else {
            status.textContent = `Rerun failed: ${msg.error ?? 'unknown error'}`;
            rerunBtn.disabled = false;
          }
        }
      }).catch(err => {
        status.textContent = `Rerun failed: ${err.message}`;
        rerunBtn.disabled = false;
      });
    });
  }

  // ── Run page ─────────────────────────────────────────────────────────────────
  const startBtn = document.getElementById('start-run');
  if (startBtn) {
    const progressEl = document.getElementById('run-progress');
    const doneEl     = document.getElementById('run-done');
    const logEl      = document.getElementById('run-log');
    const viewLink   = document.getElementById('view-receipt');

    // Pre-select scenario/model from URL params (set by Trace page rerun link)
    const params = new URLSearchParams(window.location.search);
    if (params.get('scenario')) {
      const sel = document.getElementById('scenario');
      if (sel) sel.value = params.get('scenario');
    }
    if (params.get('model')) {
      const sel = document.getElementById('model');
      if (sel) sel.value = params.get('model');
    }

    const tokenEls = {
      glazyr:     document.getElementById('tokens-glazyr'),
      playwright: document.getElementById('tokens-playwright'),
      cdp:        document.getElementById('tokens-cdp'),
    };

    startBtn.addEventListener('click', () => {
      const scenarioId = document.getElementById('scenario').value;
      const model      = document.getElementById('model').value;
      const stackId    = document.getElementById('stack')?.value ?? '';
      if (stackId) return runRegistryStack(stackId, scenarioId, model);

      progressEl.classList.remove('hidden');
      doneEl.classList.add('hidden');
      startBtn.disabled = true;
      logEl.textContent = '';

      // Reset token counters
      Object.values(tokenEls).forEach(el => { if (el) el.textContent = '—'; });

      streamRun(scenarioId, model, handleMessage).catch(err => {
        logEl.textContent += `\nError: ${err.message}`;
        startBtn.disabled = false;
      });
    });
    // One stack through the registry: POST /api/runs, poll the receipt.
    async function runRegistryStack(stackId, scenarioId, model) {
      progressEl.classList.remove('hidden');
      doneEl.classList.add('hidden');
      startBtn.disabled = true;
      logEl.textContent = 'Starting ' + stackId + ' on ' + scenarioId.toUpperCase() + '...\n';
      Object.values(tokenEls).forEach(el => { if (el) el.textContent = '\u2014'; });
      try {
        const res = await fetch('/api/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stackId, scenarioId, model }) });
        const body = await res.json();
        if (res.status !== 202) throw new Error(body.error?.message ?? 'HTTP ' + res.status);
        const id = body.receiptId;
        for (let i = 0; i < 400; i++) {
          await new Promise(r => setTimeout(r, 1500));
          const st = await (await fetch('/api/runs/' + id)).json();
          if (st.status === 'running') continue;
          if (st.status === 'failed') logEl.textContent += 'Run failed: ' + (st.error ?? 'unknown error') + '\n';
          const rcRes = await fetch('/api/receipts/' + id);
          const rc = await rcRes.json();
          const sr = rc.stacks && rc.stacks[0];
          if (sr) {
            logEl.textContent += '[' + sr.stack + '] tokens:' + sr.tokensTotal + ' ' + (sr.success ? 'PASS' : 'FAIL') + ' latency:' + sr.latencyMs + 'ms\n';
            viewLink.href = '/receipt?runId=' + id;
            doneEl.classList.remove('hidden');
          }
          break;
        }
      } catch (err) {
        logEl.textContent += 'Error: ' + err.message + '\n';
      }
      startBtn.disabled = false;
    }
    function handleMessage(msg) {
      if (msg.type === 'progress') {
        logEl.textContent += msg.line + '\n';
        logEl.scrollTop = logEl.scrollHeight;

        // Parse token counts from harness summary lines:
        // "  [glazyr] done — tokens:947 success:true ..."
        const m = msg.line.match(/\[(\w+)\]\s+done\s+—\s+tokens:(\d+)/);
        if (m) {
          const stack = m[1];
          const toks  = parseInt(m[2], 10);
          if (tokenEls[stack]) {
            tokenEls[stack].textContent = toks.toLocaleString();
            tokenEls[stack].closest('.token-counter').classList.add('done');
          }
        }

        // Also parse running updates (not currently emitted but future-proof)
        const r2 = msg.line.match(/\[(\w+)\]\s+starting/);
        if (r2 && tokenEls[r2[1]]) {
          tokenEls[r2[1]].textContent = '…';
        }
      }

      if (msg.type === 'done') {
        progressEl.classList.add('hidden');
        doneEl.classList.remove('hidden');
        startBtn.disabled = false;
        if (msg.runId) {
          viewLink.href = `/receipt?runId=${msg.runId}`;
        } else {
          progressEl.classList.remove('hidden');
          doneEl.classList.add('hidden');
          logEl.textContent += `\n[run failed] ${msg.error ?? 'unknown error'}`;
        }
      }

      if (msg.type === 'error') {
        logEl.textContent += `\n[error] ${msg.line}`;
      }
    }
  }

  // ── Stacks page: register and delete ──────────────────────────────────────────
  const stackForm = document.getElementById('stack-form');
  if (stackForm) {
    const status = document.getElementById('sf-status');
    const submit = document.getElementById('sf-submit');
    const transportSel = document.getElementById('sf-transport');
    transportSel.addEventListener('change', () => {
      document.getElementById('sf-url').placeholder = transportSel.value === 'http' ? 'http://localhost:8931/mcp' : 'npx';
    });
    stackForm.addEventListener('submit', async ev => {
      ev.preventDefault();
      status.className = 'muted';
      status.textContent = 'Connecting and checking the tool map...';
      submit.disabled = true;
      try {
        const v = n => document.getElementById(n).value.trim();
        const body = { name: v('sf-name'), transport: transportSel.value };
        if (body.transport === 'http') body.url = v('sf-url');
        else { body.command = v('sf-url'); body.args = v('sf-args') ? v('sf-args').split(/\s+/) : []; }
        body.headers = v('sf-headers').split('\n').map(l => l.trim()).filter(Boolean).map(l => {
          const [left, prefix] = l.split('|');
          const [name, env] = left.split('=');
          return { name: (name || '').trim(), env: (env || '').trim(), ...(prefix ? { prefix } : {}) };
        });
        try { body.toolMap = JSON.parse(document.getElementById('sf-toolmap').value); }
        catch (e) { throw new Error('The tool map is not valid JSON: ' + e.message); }
        const res = await fetch('/api/stacks', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        const out = await res.json();
        if (!res.ok) { status.className = 'fail'; status.textContent = (out.error?.code ? out.error.code + ': ' : '') + (out.error?.message ?? 'HTTP ' + res.status); }
        else { status.textContent = 'Registered ' + out.stack.id + '.'; window.location.reload(); }
      } catch (err) {
        status.className = 'fail';
        status.textContent = err.message;
      }
      submit.disabled = false;
    });
    document.querySelectorAll('.stack-delete').forEach(btn => btn.addEventListener('click', async () => {
      if (!window.confirm('Delete stack ' + btn.dataset.id + '?')) return;
      const res = await fetch('/api/stacks/' + encodeURIComponent(btn.dataset.id), { method: 'DELETE' });
      if (res.ok) window.location.reload();
      else { const out = await res.json().catch(() => ({})); status.className = 'fail'; status.textContent = out.error?.message ?? 'Delete failed'; }
    }));
  }
  // ── History page: client-side column sorting ─────────────────────────────────
  const histTable = document.querySelector('.history-table.sortable');
  if (histTable) {
    let sortCol = null, sortDir = 1;

    histTable.querySelectorAll('th[data-col]').forEach((th, thIdx) => {
      th.addEventListener('click', () => {
        const tbody = histTable.querySelector('tbody');
        const rows  = [...tbody.querySelectorAll('tr')];
        const col   = th.dataset.col;

        if (sortCol === col) {
          sortDir *= -1;
        } else {
          sortCol = col;
          sortDir = 1;
        }

        // Update header indicators
        histTable.querySelectorAll('th[data-col]').forEach(h => {
          h.textContent = h.textContent.replace(/ [▲▼]$/, '');
        });
        th.textContent += sortDir === 1 ? ' ▲' : ' ▼';

        rows.sort((a, b) => {
          const aCell = a.cells[thIdx]?.textContent.trim() ?? '';
          const bCell = b.cells[thIdx]?.textContent.trim() ?? '';
          // Numeric columns
          const aNum = parseFloat(aCell.replace(/[^0-9.]/g, ''));
          const bNum = parseFloat(bCell.replace(/[^0-9.]/g, ''));
          if (!isNaN(aNum) && !isNaN(bNum)) return (aNum - bNum) * sortDir;
          return aCell.localeCompare(bCell) * sortDir;
        });

        rows.forEach(r => tbody.appendChild(r));
      });
    });
  }
})();
