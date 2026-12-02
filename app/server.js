/**
 * app/server.js — Mieruka dashboard server.
 *
 * Five pages (all server-rendered HTML, no build step):
 *   GET /              → Run page       (scenario selector, start run)
 *   GET /receipt       → Receipt page   (itemised receipt for a run)
 *   GET /trace         → Trace page     (per-action token log + rerun)
 *   GET /history       → History page   (all past runs, sortable)
 *   GET /about         → About page     (disclosure, methodology)
 *
 * API endpoints:
 *   GET  /api/state             → { runs } from app/state/runs.json
 *   POST /api/run               → { scenarioId, model } → spawns harness, streams progress
 *   GET  /api/run/:runId        → receipt for one run
 *   GET  /api/trace/:runId/:stack → full actions array for one adapter result
 *
 * Start: node app/server.js  (default port 3000, or PORT env var)
 */

import express     from 'express';
import { spawn }   from 'child_process';
import path        from 'path';
import { fileURLToPath } from 'url';
import {
  readFileSync, writeFileSync, existsSync, readdirSync,
} from 'fs';

import { computeReceipt, loadConfig, loadResults } from '../harness/reporter.js';
import { mountStackApi } from './api-stacks.js';
import { loadStacks } from '../harness/registry/store.js';
import { getPresets } from '../harness/registry/presets.js';
import { SCENARIO_ORDER, parseRunId, latestRunPerScenario, hasGlazyrLoss } from './lib.js';

const __dirname   = path.dirname(fileURLToPath(import.meta.url));
const STATE_FILE  = path.join(__dirname, 'state', 'runs.json');
const RESULTS_DIR = path.join(__dirname, '..', 'harness', 'results');
const CONFIG_FILE = path.join(__dirname, '..', 'harness', 'config.json');
const PORT        = parseInt(process.env.PORT ?? '3000', 10);

const app    = express();
const config = loadConfig(CONFIG_FILE);

app.use(express.json());
app.use(express.static(path.join(__dirname, 'dashboard')));
const stackApi = mountStackApi(app, { config });   // bring-your-own-stack endpoints (stacks, registry runs, receipts)

/** A registry run shaped like a runs.json entry, so the receipt and trace views can render it. */
function registryRun(id) {
  if (!id) return null;
  const r = stackApi.readRuns().find(x => x.receiptId === id);
  if (!r?.receipt) return null;
  return { runId: r.receiptId, scenarioId: r.scenarioId, model: r.model, startedAt: r.startedAt, receipt: r.receipt, results: r.result ? [r.result] : [], registry: true };
}

// ── State helpers ─────────────────────────────────────────────────────────────

function readState() {
  if (!existsSync(STATE_FILE)) return { runs: [] };
  return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
}

function writeState(state) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

// ── API ───────────────────────────────────────────────────────────────────────

app.get('/api/state', (_req, res) => {
  res.json(readState());
});

app.get('/api/run/:runId', (req, res) => {
  const state = readState();
  const run   = state.runs.find(r => r.runId === req.params.runId);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  res.json(run);
});

app.get('/api/trace/:runId/:stack', (req, res) => {
  const state  = readState();
  const run    = state.runs.find(r => r.runId === req.params.runId);
  if (!run) return res.status(404).json({ error: 'Run not found' });
  const result = run.results.find(r => r.stack === req.params.stack);
  if (!result) return res.status(404).json({ error: 'Stack not found in run' });
  res.json({ runId: run.runId, stack: result.stack, scenarioId: run.scenarioId, actions: result.actions });
});

// POST /api/run — spawn the harness, stream progress via SSE, then record the run.
// The run is identified by the RUN_ID= line the harness prints (never by guessing
// from file names), and its three result files are loaded by that id.
app.post('/api/run', (req, res) => {
  const { scenarioId, model } = req.body ?? {};
  if (!SCENARIO_ORDER.includes(scenarioId)) {
    return res.status(400).json({ error: `Invalid scenarioId: ${scenarioId}` });
  }
  if (model && !(model in config.modelRate)) {
    return res.status(400).json({ error: `Unknown model: ${model}` });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  const send = obj => res.write(`data: ${JSON.stringify(obj)}\n\n`);

  const args = ['harness/index.js', '--scenario', scenarioId];
  if (model) args.push('--model', model);

  const child = spawn(process.execPath, args, {
    cwd: path.join(__dirname, '..'),
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let runId = null;
  let buffer = '';
  child.stdout.on('data', chunk => {
    buffer += chunk.toString();
    const lines = buffer.split('\n');
    buffer = lines.pop();                       // keep any partial line
    for (const line of lines) {
      if (!line.trim()) continue;
      runId = parseRunId(line) ?? runId;
      send({ type: 'progress', line });
    }
  });
  child.stderr.on('data', chunk => send({ type: 'error', line: chunk.toString() }));

  child.on('close', code => {
    try {
      if (code !== 0 || !runId) {
        send({ type: 'done', runId: null, error: `Harness exited with code ${code}` });
        return res.end();
      }
      const results = loadResults(runId, RESULTS_DIR);
      const receipt = computeReceipt(results, config);
      const run = {
        runId,
        startedAt:  results[0].startedAt ?? new Date().toISOString(),
        scenarioId,
        model:      results[0].model ?? config.defaultModel,
        results,
        receipt,
      };
      const state = readState();
      state.runs.push(run);
      writeState(state);
      send({ type: 'done', runId, receipt });
    } catch (e) {
      send({ type: 'done', runId: null, error: e.message });
    }
    res.end();
  });

  // Kill the harness only if the client disconnects before the stream finishes.
  // (req 'close' fires when the request body ends, so it must not be used here.)
  res.on('close', () => { if (!res.writableEnded && child.exitCode === null) child.kill(); });
});
// ── Page routes (server-rendered HTML) ───────────────────────────────────────

app.get('/',          (_req, res) => res.send(renderRun()));
app.get('/receipt',   (req, res)  => res.send(renderReceipt(req.query.runId)));
app.get('/trace',     (req, res)  => res.send(renderTrace(req.query.runId, req.query.stack)));
app.get('/stacks',    (_req, res) => res.send(renderStacks()));
app.get('/history',   (_req, res) => res.send(renderHistory()));
app.get('/about',     (_req, res) => res.send(renderAbout()));

// ── HTML helpers ──────────────────────────────────────────────────────────────

const NAV = `
<nav>
  <a href="/">Run</a>
  <a href="/receipt">Receipt</a>
  <a href="/trace">Trace</a>
  <a href="/stacks">Stacks</a>
  <a href="/history">History</a>
  <a href="/about">About</a>
</nav>`;

function page(title, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title} — Mieruka</title>
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <div class="kanji-strip" aria-hidden="true">見える化</div>
  <header>
    <a class="brand" href="/" aria-label="Mieruka (見える化, making visible)">
      <span class="kanji-hero" lang="ja">見える<span class="kanji-mark">化</span></span>
      <span class="wordmark">MIERUKA</span>
    </a>
    ${NAV}
  </header>
  <main>${body}</main>
  <script src="/app.js"></script>
</body>
</html>`;
}

// ── Run page ──────────────────────────────────────────────────────────────────

function renderRun() {
  const state   = readState();
  const latest  = latestRunPerScenario(state.runs);
  const models  = Object.keys(config.modelRate);

  const latestCards = latest.map(run => {
    const winner = run.receipt?.winner ?? '—';
    const winnerTokens = run.receipt?.stacks?.find(s => s.stack === winner)?.tokensTotal ?? '—';
    return `
    <div class="card latest-run" data-scenario="${run.scenarioId}">
      <div class="card-label">${run.scenarioId.toUpperCase()}</div>
      <div class="card-winner">Winner: <strong>${winner}</strong> ${winnerTokens.toLocaleString()} tokens</div>
      <a href="/receipt?runId=${run.runId}" class="btn-secondary">View receipt</a>
    </div>`;
  }).join('');

  const scenarioOpts = ['s1','s2','s3','s4'].map(id =>
    `<option value="${id}">${id.toUpperCase()} — ${SCENARIO_LABELS[id]}</option>`
  ).join('');

  const modelOpts = models.map(m =>
    `<option value="${m}"${m === config.defaultModel ? ' selected' : ''}>${m}</option>`
  ).join('');

  let stackList = getPresets();
  try { stackList = loadStacks(); } catch { /* fall back to presets */ }
  const stackOpts = '<option value="">All built-in stacks (three-way benchmark)</option>' +
    stackList.map(st => `<option value="${escHtml(st.id)}">${escHtml(st.name)}${st.expansion ? ' (expansion baseline)' : st.builtin ? '' : ' (registered)'}</option>`).join('');
  return page('Run', `
    <h1>Benchmark Run</h1>
    <p class="subtitle">Run the same task through Glazyr, Playwright MCP, and raw CDP — count every token.</p>

    <div class="run-controls">
      <div class="field">
        <label for="scenario">Scenario</label>
        <select id="scenario">${scenarioOpts}</select>
      </div>
      <div class="field">
        <label for="stack">Stack</label>
        <select id="stack">${stackOpts}</select>
      </div>
      <div class="field">
        <label for="model">Model</label>
        <select id="model">${modelOpts}</select>
      </div>
      <button id="start-run" class="btn-primary">Start run</button>
    </div>

    <div id="run-progress" class="run-progress hidden">
      <h2>Running…</h2>
      <div class="token-counters">
        <div class="token-counter" id="counter-glazyr"><span class="stack-label">Glazyr</span><span class="token-value" id="tokens-glazyr">—</span></div>
        <div class="token-counter" id="counter-playwright"><span class="stack-label">Playwright</span><span class="token-value" id="tokens-playwright">—</span></div>
        <div class="token-counter" id="counter-cdp"><span class="stack-label">CDP</span><span class="token-value" id="tokens-cdp">—</span></div>
      </div>
      <pre id="run-log" class="run-log"></pre>
    </div>

    <div id="run-done" class="hidden">
      <p>Run complete. <a id="view-receipt" href="/receipt" class="btn-primary">View receipt →</a></p>
    </div>

    <section class="latest-runs">
      <h2>Latest run per scenario</h2>
      <div class="card-grid">${latestCards || '<p class="muted">No runs yet — start one above.</p>'}</div>
    </section>
  `);
}

// ── Receipt page ──────────────────────────────────────────────────────────────

const SCENARIO_LABELS = {
  s1: 'JS-heavy find-a-fact + form submit',
  s2: 'Multi-page research with citations',
  s3: 'Session Stitch — kill + resume',
  s4: 'Plain-text extraction',
};

function renderReceipt(runId) {
  const state = readState();
  let run;

  if (runId) {
    run = state.runs.find(r => r.runId === runId) ?? registryRun(runId);
  } else {
    // Show latest run overall
    run = state.runs.slice().sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  }

  if (!run?.receipt) {
    return page('Receipt', `
      <h1>Receipt</h1>
      <p class="muted">No run data found. <a href="/">Start a run</a> first.</p>
    `);
  }

  const r  = run.receipt;
  const single = r.stacks.length === 1;   // a one-stack receipt has nothing to be compared with
  const sc = run.scenarioId;

  const stackRows = r.stacks.map(s => {
    const isWinner  = s.stack === r.winner;
    const tpct      = s.success ? s.tokensTotal.toLocaleString() : '∞';
    const cost      = s.success ? `$${s.estimatedCostUSD.toFixed(6)}` : 'n/a';
    const invalid   = s.status === 'INVALID';
    const savings   = s.savingsSummary
      ? `<div class="savings">↳ ${s.savingsSummary} vs ${r.winner}</div>`
      : '';
    return `
    <tr class="${isWinner ? 'winner-row' : ''}">
      <td><strong>${s.stack}</strong>${isWinner && !single ? ' <span class="badge">winner</span>' : ''}</td>
      <td class="num">${invalid ? '—' : s.tokensTotal.toLocaleString()}</td>
      <td class="num">${tpct}</td>
      <td class="num">${cost}</td>
      <td class="num">${s.latencyMs.toLocaleString()}ms</td>
      <td class="${s.success ? 'pass' : 'fail'}">${invalid ? 'INVALID' : s.success ? 'PASS' : 'FAIL'}</td>
      <td><a href="/trace?runId=${run.runId}&stack=${s.stack}" class="btn-secondary sm">Trace</a></td>
    </tr>
    ${invalid ? `<tr><td colspan="7"><div class="savings">↳ not scored: ${escHtml(s.invalidReason ?? 'invalid run')}</div></td></tr>` : ''}
    ${savings ? `<tr><td colspan="7">${savings}</td></tr>` : ''}`;
  }).join('');

  return page('Receipt', `
    <h1>Receipt</h1>
    <div class="meta-row">
      <span><strong>Scenario:</strong> ${sc.toUpperCase()} — ${SCENARIO_LABELS[sc] ?? sc}</span>
      <span><strong>Model:</strong> ${run.model}</span>
      <span><strong>Run:</strong> <code>${run.runId.slice(0, 8)}</code></span>
      ${single ? '' : `<span><strong>Winner:</strong> <strong class="winner">${r.winner}</strong></span>`}
    </div>

    <div class="savings-headline">
      ${buildSavingsHeadline(r)}
    </div>

    <table class="receipt-table">
      <thead>
        <tr>
          <th>Stack</th>
          <th>Tokens</th>
          <th>Tokens/task</th>
          <th>Est. cost</th>
          <th>Latency</th>
          <th>Result</th>
          <th>Trace</th>
        </tr>
      </thead>
      <tbody>${stackRows}</tbody>
    </table>

    <p class="note">Token counting: Glazyr uses inline <code>tokens_this_read</code>; Playwright and CDP use tiktoken cl100k_base.
    See <a href="/about">About</a> for methodology.</p>

    <div class="run-selector">
      <h2>Other runs for this scenario</h2>
      ${buildRunSelector(run.registry ? [] : state.runs, sc, run.runId)}
    </div>
  `);
}

function buildSavingsHeadline(receipt) {
  const loser = receipt.stacks
    .filter(s => s.additionalTasks !== null && s.additionalTasks > 0)
    .sort((a, b) => b.additionalTasks - a.additionalTasks)[0];
  if (!loser) return '';
  return `
  <div class="savings-box">
    <span class="savings-label">What the savings bought</span>
    <span class="savings-value">${loser.additionalTasks} more task${loser.additionalTasks !== 1 ? 's' : ''} at the same budget</span>
    <span class="savings-detail">${receipt.winner} vs ${loser.stack}</span>
  </div>`;
}

function buildRunSelector(runs, scenarioId, currentRunId) {
  const matching = runs
    .filter(r => r.scenarioId === scenarioId)
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
    .slice(0, 10);
  if (matching.length <= 1) return '<p class="muted">No other runs for this scenario.</p>';
  return matching.map(r => {
    const isCurrent = r.runId === currentRunId;
    const winner    = r.receipt?.winner ?? '—';
    const when      = new Date(r.startedAt).toLocaleString();
    return `<a href="/receipt?runId=${r.runId}" class="run-link${isCurrent ? ' current' : ''}">${when} · winner: ${winner}</a>`;
  }).join('');
}

// ── Trace page ────────────────────────────────────────────────────────────────

function renderTrace(runId, stack) {
  const state = readState();
  let run = runId ? state.runs.find(r => r.runId === runId) ?? registryRun(runId) : null;
  if (!run) run = state.runs.slice().sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];

  const availableStacks = run ? (run.results ?? []).map(r => r.stack) : [];
  const selectedStack   = stack && availableStacks.includes(stack) ? stack : (availableStacks[0] ?? 'glazyr');

  if (!run) {
    return page('Trace', `<h1>Trace</h1><p class="muted">No run data. <a href="/">Start a run</a> first.</p>`);
  }

  const result  = run.results.find(r => r.stack === selectedStack);
  const actions = result?.actions ?? [];

  const stackTabs = availableStacks.map(s =>
    `<a href="/trace?runId=${run.runId}&stack=${s}" class="tab${s === selectedStack ? ' active' : ''}">${s}</a>`
  ).join('');

  const actionRows = actions.map(a => `
    <tr>
      <td class="num">${a.seq}</td>
      <td class="tool-name">${escHtml(a.tool)}</td>
      <td class="num">${a.tokensIn.toLocaleString()}</td>
      <td class="num">${a.tokensOut.toLocaleString()}</td>
      <td class="num">${(a.tokensIn + a.tokensOut).toLocaleString()}</td>
      <td class="num">${a.durationMs}ms</td>
    </tr>`).join('');

  const totals = actions.reduce((acc, a) => ({
    in: acc.in + a.tokensIn,
    out: acc.out + a.tokensOut,
    ms: acc.ms + a.durationMs,
  }), { in: 0, out: 0, ms: 0 });

  return page('Trace', `
    <h1>Trace</h1>
    <div class="meta-row">
      <span><strong>Run:</strong> <code>${run.runId.slice(0, 8)}</code></span>
      <span><strong>Scenario:</strong> ${run.scenarioId.toUpperCase()}</span>
      <span><strong>Model:</strong> ${run.model}</span>
    </div>

    <div class="tab-bar">${stackTabs}</div>

    <div class="trace-summary">
      <span>Total tokens: <strong>${(totals.in + totals.out).toLocaleString()}</strong></span>
      <span>In: ${totals.in.toLocaleString()} / Out: ${totals.out.toLocaleString()}</span>
      <span>Actions: ${actions.length}</span>
      <span>Success: <span class="${result?.success ? 'pass' : 'fail'}">${result?.success ? 'PASS' : 'FAIL'}</span></span>
    </div>

    <table class="trace-table">
      <thead>
        <tr><th>#</th><th>Tool</th><th>Tokens in</th><th>Tokens out</th><th>Total</th><th>Duration</th></tr>
      </thead>
      <tbody>${actionRows}</tbody>
      <tfoot>
        <tr class="totals-row">
          <td colspan="2"><strong>Total</strong></td>
          <td class="num"><strong>${totals.in.toLocaleString()}</strong></td>
          <td class="num"><strong>${totals.out.toLocaleString()}</strong></td>
          <td class="num"><strong>${(totals.in + totals.out).toLocaleString()}</strong></td>
          <td class="num">${totals.ms}ms</td>
        </tr>
      </tfoot>
    </table>

    ${run.registry ? '' : `<div class="rerun">
      <button class="btn-primary rerun-btn" data-scenario="${run.scenarioId}" data-model="${escHtml(run.model)}">↺ Rerun same task, same model</button>
      <span id="rerun-status" class="muted"></span>
    </div>`}
  `);
}

// ── Stacks page (bring your own stack) ─────────────────────────────────────────
function renderStacks() {
  let stacks = getPresets();
  let loadError = '';
  try { stacks = loadStacks(); } catch (e) { loadError = e.message; }
  const where = st => st.transport === 'http' ? st.url : st.transport === 'stdio' ? [st.command, ...(st.args ?? [])].join(' ') : 'built-in driver';
  const rows = stacks.map(st => {
    const status = st.builtin
      ? '<td>built-in</td>'
      : `<td class="pass">${st.validation?.status === 'valid' ? 'VALID' : 'UNCHECKED'}</td>`;
    const toolCount = st.validation?.toolCount;
    const action = st.builtin
      ? '<span class="muted">preset</span>'
      : `<button class="btn-secondary sm stack-delete" data-id="${escHtml(st.id)}">Delete</button>`;
    return `
    <tr>
      <td><strong>${escHtml(st.name)}</strong>${st.expansion ? ' <span class="badge">expansion baseline</span>' : st.builtin ? ' <span class="badge">preset</span>' : ''}<div class="muted"><code>${escHtml(st.id)}</code></div></td>
      <td>${escHtml(st.transport)}</td>
      <td class="break"><code>${escHtml(where(st))}</code></td>
      ${status}
      <td class="num">${toolCount ?? '—'}</td>
      <td>${action}</td>
    </tr>`;
  }).join('');
  let recent = [];
  try { recent = stackApi.readRuns().slice().reverse().slice(0, 10); } catch { /* none */ }
  const recentRows = recent.map(r => {
    const sr = r.receipt?.stacks?.[0];
    const result = r.status === 'done' ? `<td class="${sr?.success ? 'pass' : 'fail'}">${sr?.status === 'INVALID' ? 'INVALID' : sr?.success ? 'PASS' : 'FAIL'}</td>` : `<td class="${r.status === 'failed' ? 'fail' : 'muted'}">${escHtml(r.status.toUpperCase())}</td>`;
    const link = r.receipt ? `<a href="/receipt?runId=${escHtml(r.receiptId)}" class="btn-secondary sm">Receipt</a>` : '';
    return `
    <tr>
      <td>${escHtml(r.stackId)}</td>
      <td>${escHtml(String(r.scenarioId ?? '').toUpperCase())}</td>
      ${result}
      <td class="num">${sr ? sr.tokensTotal.toLocaleString() : '—'}</td>
      <td class="break muted">${r.error ? escHtml(r.error) : sr?.invalidReason ? escHtml(sr.invalidReason) : ''}</td>
      <td>${link}</td>
    </tr>`;
  }).join('');
  const template = JSON.stringify(getPresets().find(p => p.id === 'playwright').toolMap, null, 2);
  return page('Stacks', `
    <h1>Stacks</h1>
    <p class="subtitle">Run Mieruka's scenarios against your own MCP server. A stack is configuration: an endpoint and a map from the six verbs (navigate, read, click, type, submit, extract) to that server's tools.</p>
    ${loadError ? `<p class="fail">Could not read the stack registry: ${escHtml(loadError)}</p>` : ''}
    <table class="receipt-table stacks-table">
      <thead><tr><th>Stack</th><th>Transport</th><th>Endpoint</th><th>Validation</th><th>Tools</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    <h2>Register a stack</h2>
    <form id="stack-form" class="stack-form" autocomplete="off">
      <div class="run-controls">
        <div class="field"><label for="sf-name">Name</label><input id="sf-name" name="name" type="text" maxlength="60" required></div>
        <div class="field"><label for="sf-transport">Transport</label>
          <select id="sf-transport" name="transport"><option value="http">http</option><option value="stdio">stdio (local only)</option></select></div>
        <div class="field wide"><label for="sf-url">URL (http) or command (stdio)</label><input id="sf-url" name="url" type="text" placeholder="http://localhost:8931/mcp" required></div>
        <div class="field wide"><label for="sf-args">Args (stdio, space separated)</label><input id="sf-args" name="args" type="text"></div>
      </div>
      <div class="field"><label for="sf-headers">Headers (one per line: <code>Header-Name=ENV_VAR_NAME</code>, optional <code>|Bearer </code> prefix). Names of environment variables only, never the secret.</label>
        <textarea id="sf-headers" name="headers" rows="2" spellcheck="false"></textarea></div>
      <div class="field"><label for="sf-toolmap">Tool map (JSON)</label>
        <textarea id="sf-toolmap" name="toolMap" rows="16" spellcheck="false">${escHtml(template)}</textarea></div>
      <div class="form-actions">
        <button type="submit" class="btn-primary" id="sf-submit">Validate and register</button>
        <span id="sf-status" class="muted" role="status"></span>
      </div>
    </form>
    <h2>Recent registry runs</h2>
    <table class="receipt-table stacks-table">
      <thead><tr><th>Stack</th><th>Scenario</th><th>Result</th><th>Tokens</th><th>Reason</th><th></th></tr></thead>
      <tbody>${recentRows || '<tr><td colspan="6" class="muted">No registry runs yet. Pick a stack on the <a href="/">Run</a> page.</td></tr>'}</tbody>
    </table>
    <p class="note">Registry runs speak the six verbs only, so scenarios S1 and S4 are available. Built-in three-way runs on the Run page are unchanged. An expansion baseline is measured on its own: its runs are stored separately and are not part of the three-way totals.</p>
  `);
}
// ── History page ──────────────────────────────────────────────────────────────

function renderHistory() {
  const state = readState();
  const runs  = state.runs.slice().sort((a, b) => b.startedAt.localeCompare(a.startedAt));

  if (runs.length === 0) {
    return page('History', `<h1>History</h1><p class="muted">No runs yet. <a href="/">Start one.</a></p>`);
  }

  const rows = runs.map(run => {
    const winner       = run.receipt?.winner ?? '—';
    const winnerTokens = run.receipt?.stacks?.find(s => s.stack === winner)?.tokensTotal;
    const allPass      = run.results?.every(r => r.success);
    const when         = new Date(run.startedAt).toLocaleString();
    return `
    <tr>
      <td>${when}</td>
      <td>${run.scenarioId.toUpperCase()}</td>
      <td>${run.model}</td>
      <td><strong>${winner}</strong></td>
      <td class="num">${winnerTokens?.toLocaleString() ?? '—'}</td>
      <td class="${allPass ? 'pass' : 'fail'}">${allPass ? 'PASS' : 'FAIL'}</td>
      <td><a href="/receipt?runId=${run.runId}" class="btn-secondary sm">Receipt</a></td>
      <td><a href="/trace?runId=${run.runId}" class="btn-secondary sm">Trace</a></td>
    </tr>`;
  }).join('');

  return page('History', `
    <h1>History</h1>
    <p class="muted">${runs.length} run${runs.length !== 1 ? 's' : ''} recorded. Sorted newest first.</p>
    <table class="history-table sortable">
      <thead>
        <tr>
          <th data-col="date">Date</th>
          <th data-col="scenario">Scenario</th>
          <th data-col="model">Model</th>
          <th data-col="winner">Winner</th>
          <th data-col="tokens">Winner tokens</th>
          <th data-col="result">Result</th>
          <th colspan="2">Actions</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
  `);
}

// ── About page ────────────────────────────────────────────────────────────────

function renderAbout() {
  const state   = readState();
  const liveLoss = hasGlazyrLoss(latestRunPerScenario(state.runs));

  // If Glazyr wins S4, show the published text-extraction comparison as the documented losing case
  const losingCase = !liveLoss ? `
    <div class="note-box">
      <strong>Published plain-text extraction comparison (Wikipedia):</strong><br>
      In a text-extraction benchmark on a Wikipedia article, Glazyr served
      <strong>7,108 tokens</strong> vs plain-text extraction at <strong>6,804 tokens</strong>
      — Glazyr does not win on plain prose. This is the documented losing case per REQ-06.
      No live scenario in this dashboard shows a Glazyr loss, so this published result is shown as the documented losing case.
    </div>` : '';

  return page('About', `
    <h1>About Mieruka</h1>
    <p>Mieruka (見える化, "making visible") is a live benchmark lab for browser-agent token efficiency.
    It runs the same real browser task through three stacks and scores <strong>tokens per correctly completed task</strong>.</p>

    <h2>Stacks</h2>
    <table class="about-table">
      <thead><tr><th>Stack</th><th>Role</th><th>Token counting</th></tr></thead>
      <tbody>
        <tr><td><strong>Glazyr</strong></td><td>Semantic browser MCP server — structured page representation</td><td>Parses <code>tokens_this_read=N</code> from inline response text</td></tr>
        <tr><td><strong>Playwright MCP</strong></td><td>Headline baseline — standard browser server a Kiro user would install</td><td>tiktoken cl100k_base on tool args + response text</td></tr>
        <tr><td><strong>Raw CDP</strong></td><td>No-tooling floor — full DOM dump on every step</td><td>tiktoken cl100k_base on serialised CDP request + response</td></tr>
      </tbody>
    </table>

    <h2>Glazyr dependency</h2>
    <table class="about-table">
      <tbody>
        <tr><th>Package</th><td><code>@glazyr/mcp</code></td></tr>
        <tr><th>Version</th><td><code>0.3.3</code></td></tr>
        <tr><th>License</th><td>MIT</td></tr>
        <tr><th>Source</th><td><a href="https://glazyr.com/" target="_blank" rel="noopener">glazyr.com</a></td></tr>
        <tr><th>Role</th><td>Browser-agent MCP server. Consumed as-is — no new Glazyr features are part of this project.</td></tr>
      </tbody>
    </table>

    ${losingCase}

    <h2>Honesty rules</h2>
    <ul>
      <li>Scenario order is fixed (S1, S2, S3, S4). Never reordered by outcome.</li>
      <li>All three stacks are always shown. No partial display.</li>
      <li>Task, model, and site are shown on every receipt.</li>
      <li>S4 (plain-text extraction) is always included and displayed as measured.</li>
      <li>Results are measured, not hardcoded. Baselines are committed in <code>harness/baselines.json</code>.</li>
    </ul>

    <h2>Page settling (S2)</h2>
    <p>Every stack must read a fully loaded page, or the token counts measure page-load timing instead of the stack.</p>
    <ul>
      <li><strong>Playwright MCP:</strong> <code>browser_navigate</code> waits for the load event. Measured S2 spread across runs: under 0.2%.</li>
      <li><strong>Raw CDP:</strong> <code>page.goto</code> waits for network idle.</li>
      <li><strong>Glazyr:</strong> <code>glazyr_navigate</code> returns once the URL is confirmed, which can be before the page loads. Unwaited reads of the same article ranged from 1,114 to 6,498 nodes.
        Before the agent reads the page, the harness waits for <code>document.readyState === 'complete'</code> and then for the DOM element count to stay unchanged for 750&nbsp;ms.
        It checks this over a read-only CDP connection to Glazyr's browser. Nothing goes through Glazyr's MCP server and nothing is served to the agent, so the wait costs <strong>zero tokens</strong>. The wait time <strong>is</strong> included in Glazyr's latency.</li>
      <li>Glazyr's standard read level shortens long paragraphs in the middle. S2's fact checks are anchored on the words next to each answer, so they don't depend on where the cut falls. If the cut removes the answer, the task fails.</li>
    </ul>

    <h2>Methodology</h2>
    <p>The harness (<code>harness/index.js</code>) runs all three adapters against the same task definition,
    model, and target site. The Verifier applies a deterministic correctness check per scenario.
    The Reporter computes the receipt using the formula:</p>
    <pre class="formula">additionalTasks = floor((loserTokens − winnerTokens) / winnerTokens)</pre>
    <p>expressed as "N more tasks at the same budget".</p>

    <h2>Links</h2>
    <ul>
      <li><a href="https://glazyr.com/" target="_blank" rel="noopener">Glazyr</a></li>
      <li><a href="https://kiro.dev/" target="_blank" rel="noopener">Kiro</a></li>
      <li>Harness source: <code>harness/</code> in this repo</li>
      <li>Spec: <code>.kiro/specs/mieruka/</code></li>
    </ul>

    <p class="license">MIT License — Copyright © 2026 Magnetar Sentient L.L.C.</p>
  `);
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ── Start ─────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`Mieruka dashboard: http://localhost:${PORT}`);
  console.log(`Pages: Run / Receipt / Trace / History / About`);
});
