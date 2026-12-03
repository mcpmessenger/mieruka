/**
 * render-hosted.js — pages for hosted runs (records in the AWS run store), rendered on request by the
 * site's hosted function. Same layout and wording rules as the committed pages: a measuring instrument,
 * every number from the record.
 */
import { layout, esc, fmt } from './render.js';
import { stackLabel } from './data.js';

const HOSTED_NOTE = 'Hosted runs load first-party resources only; cross-host subresources are blocked by egress policy.';
export const SCRIPTED_NOTE = 'Scripted scenarios make no model calls: each stack is driven by the harness\'s fixed script. The model named in a run record is the harness configuration default, not a model that ran.';
export const CAP_NOTE = 'The token cap is checked after each tool call, so a run can finish up to one read past it.';
const STATUS = { done: 'completed', stopped: 'stopped by a cap', invalid: 'refused before launch', failed: 'failed', running: 'running', queued: 'queued' };

function versionsTable(v) {
  if (!v) return '';
  const rows = [
    ['Glazyr MCP', v.glazyr && `${v.glazyr.package}@${v.glazyr.version} (browser bundle ${v.glazyr.browserBundle})`],
    ['Playwright MCP', v.playwrightMcp && `${v.playwrightMcp.package}@${String(v.playwrightMcp.version).replace(/^Version\s+/, '')} (Playwright ${v.playwrightMcp.playwright}, ${v.playwrightMcp.browser})`],
    ['raw CDP', v.rawCdp && `${v.rawCdp.driver}, ${v.rawCdp.browser}`],
    ['AX Tree (raw CDP)', v.axtree && `${v.axtree.perceptionFormat}, ${v.axtree.browser}`],
    ['Node / OS', `${v.node ?? ''} / Ubuntu ${v.ubuntu ?? ''}`],
  ].filter(r => r[1]);
  return `<h2>Versions on the runner box</h2><div class="table-wrap"><table class="receipt-table"><tbody>${rows.map(([k, val]) => `<tr><td>${esc(k)}</td><td><code>${esc(val)}</code></td></tr>`).join('')}</tbody></table></div>`;
}

function callsTable(result) {
  const actions = result?.actions ?? [];
  if (!actions.length) return '<p class="muted">No calls were made.</p>';
  return `<div class="table-wrap"><table class="trace-table"><thead><tr><th>#</th><th>Call</th><th class="num">Tokens in</th><th class="num">Tokens out</th><th class="num">Total</th><th class="num">Duration</th></tr></thead><tbody>${
    actions.map(a => `<tr><td class="num">${fmt(a.seq)}</td><td class="tool-name">${esc(a.tool)}${a.isError ? ' <span class="fail">error</span>' : ''}</td><td class="num">${fmt(a.tokensIn)}</td><td class="num">${fmt(a.tokensOut)}</td><td class="num">${fmt((a.tokensIn ?? 0) + (a.tokensOut ?? 0))}</td><td class="num">${fmt(a.durationMs)} ms</td></tr>`).join('')
  }</tbody><tfoot><tr class="totals-row"><td colspan="2"><strong>Served tokens</strong></td><td class="num">${fmt(result.tokensIn)}</td><td class="num">${fmt(result.tokensOut)}</td><td class="num"><strong>${fmt(result.tokensTotal)}</strong></td><td></td></tr></tfoot></table></div>`;
}

/** The verification method, named. Receipts from before page-state/v2 carry no methodId: they are v1. */
export function verifierMethod(v) {
  if (v.methodId) return `<p class="note"><strong>Method:</strong> <code>${esc(v.methodId)}</code> — ${esc(v.method ?? '')}</p>`;
  return `<p class="note"><strong>Method:</strong> <code>v1: the stack's own read</code> — ${esc(v.method ?? '')}. This verdict is not comparable with verdicts by method page-state/v2, which read the final page from the browser itself.</p>`;
}

export function renderHostedReceipt(rec, id) {
  const r = rec.receipt;
  const s = r?.stacks?.[0];
  const result = rec.results?.[0];
  const v = rec.verifier;
  const statusLine = `${esc(STATUS[rec.status] ?? rec.status)}${rec.stoppedBy ? ` (${esc(rec.stoppedBy)})` : ''}`;
  const verdict = rec.status === 'invalid' ? '<span class="fail">INVALID</span>' : v ? `<span class="${v.verdict === 'PASS' ? 'pass' : 'fail'}">${esc(v.verdict)}</span>` : '<span class="muted">none</span>';
  const evidence = v?.evidence?.checks?.length ? `<ul>${v.evidence.checks.map(c => `<li>${esc(c.kind === 'text' ? `text "${c.expected}"` : `URL ${c.expected}`)}: ${c.found ? '<span class="pass">found</span>' : '<span class="fail">not found</span>'}${c.kind === 'url' ? ` (final URL ${esc(c.actual ?? 'unknown')})` : ''}${c.excerpt ? `<span class="cell-sub">…${esc(c.excerpt)}…</span>` : ''}</li>`).join('')}</ul>` : '';
  const task = rec.task ? `<h2>Task</h2><div class="table-wrap"><table class="receipt-table"><tbody>
      <tr><td>Start URL</td><td><code>${esc(rec.task.url)}</code></td></tr>
      <tr><td>Goal</td><td>${esc(rec.task.goal)}</td></tr>
      <tr><td>Expected end-state</td><td>${rec.task.expected?.text ? `text: <code>${esc(rec.task.expected.text)}</code> ` : ''}${rec.task.expected?.url ? `URL: <code>${esc(rec.task.expected.url)}</code>` : ''}</td></tr>
    </tbody></table></div>` : '';
  const agent = rec.agent ? `<h2>Agent</h2><p>${esc(rec.agent.provider ?? '')} model <code>${esc(rec.agent.model ?? '')}</code> (the fixed default for the provider unless an operator launch), ${fmt(rec.agent.turns)} model calls, model tokens ${fmt(rec.agent.modelUsage?.input)} in / ${fmt(rec.agent.modelUsage?.output)} out.</p>
    ${rec.agent.claim ? `<p class="note">The agent's own claim, recorded and not used for the verdict: “${esc(String(rec.agent.claim).slice(0, 400))}”</p>` : ''}
    ${rec.agent.error ? `<p class="note">Run error: ${esc(rec.agent.error)}</p>` : ''}` : '';
  const body = `
    <p class="muted"><a href="/hosted">&larr; Hosted runs</a></p>
    <h1>Hosted receipt</h1>
    <p class="note">${esc(rec.disclosure ?? HOSTED_NOTE)} Hosted numbers are a separate dataset from the committed results and are not compared with them.</p>
    <div class="meta-row">
      <span><strong>Receipt:</strong> <code>${esc(id)}</code></span>
      <span><strong>Kind:</strong> ${esc(rec.kind)}${rec.edition ? ` (edition ${esc(rec.edition)})` : ''}</span>
      <span><strong>Stack:</strong> ${esc(stackLabel(s?.stack ?? rec.stack ?? ''))}</span>
      <span><strong>Status:</strong> ${statusLine}</span>
      ${rec.caps?.tokens ? `<span><strong>Caps:</strong> ${fmt(rec.caps.tokens)} tokens${rec.caps.wallClockMs ? `, ${fmt(Math.round(rec.caps.wallClockMs / 60000))} min` : ''}${rec.caps.maxTurns ? `, ${fmt(rec.caps.maxTurns)} model calls` : ''} <span class="cell-sub">${esc(CAP_NOTE)}</span></span>` : ''}
      <span><strong>Verdict:</strong> ${verdict}</span>
    </div>
    ${s ? `<div class="table-wrap"><table class="receipt-table"><thead><tr><th>Stack</th><th class="num">Served tokens</th><th class="num">Latency</th><th>Result</th></tr></thead><tbody><tr>
      <td><strong>${esc(stackLabel(s.stack))}</strong></td><td class="num">${s.status === 'INVALID' ? 'not scored' : fmt(s.tokensTotal)}</td><td class="num">${fmt(s.latencyMs)} ms</td>
      <td>${s.status === 'INVALID' ? '<span class="fail">INVALID</span>' : s.success ? '<span class="pass">PASS</span>' : '<span class="fail">FAIL</span>'}</td></tr>
      ${s.invalidReason ? `<tr><td colspan="4"><span class="cell-sub">Not scored: ${esc(s.invalidReason)}</span></td></tr>` : ''}</tbody></table></div>` : ''}
    ${task}
    ${v ? `<h2>Verifier</h2><p>${verdict} — ${esc(v.reason)}</p>${verifierMethod(v)}${evidence}${v.evidence?.pageExcerpt ? `<p class="note">Final page text (start, from the browser): <span class="cell-sub">${esc(v.evidence.pageExcerpt)}</span></p>` : ''}` : ''}
    ${agent}
    <h2>Calls</h2>
    ${callsTable(result)}
    ${versionsTable(rec.versions)}
    ${rec.egress ? `<h2>Egress</h2><p class="note">${esc(rec.egress.policy)}. Allowed hosts: ${(rec.egress.allowedHosts ?? []).map(h => `<code>${esc(h)}</code>`).join(', ')}.</p>` : ''}
    ${rec.box ? `<p class="note">Runner box <code>${esc(rec.box.instanceId)}</code> (${esc(rec.box.instanceType)}, image <code>${esc(rec.box.imageId)}</code>), one run per box, destroyed after the run. ${esc(rec.startedAt ?? '')} – ${esc(rec.finishedAt ?? '')}</p>` : ''}
    <h2>Full record</h2>
    <pre class="json">${esc(JSON.stringify(rec, null, 2))}</pre>`;
  return layout(`Hosted receipt ${String(id).slice(0, 8)}`, body, 'hosted', { sources: [] });
}

/**
 * A hosted edition: one dated set of operator runs on runner boxes (app/state/hosted-editions/<id>.json).
 * A separate dataset from the committed fixture (app/state/runs.json), never merged with it or compared with it.
 */
export function renderEditionPage(ed) {
  const rows = ed.runs.map(r => `<tr><td>${esc(String(r.scenarioId).toUpperCase())}</td><td>${esc(stackLabel(r.stack))}</td><td>${esc(r.engine)}</td>
    <td class="num">${r.status === 'done' || r.tokensTotal != null ? fmt(r.tokensTotal) : '—'}</td><td class="num">${r.latencyMs != null ? `${fmt(r.latencyMs)} ms` : '—'}</td>
    <td>${r.success ? '<span class="pass">PASS</span>' : `<span class="fail">${r.status === 'done' ? 'FAIL' : esc(STATUS[r.status] ?? r.status)}</span>`}${r.note ? `<span class="cell-sub">${r.success ? '' : 'Reason: '}${esc(r.note)}</span>` : ''}</td>
    <td><a href="/receipts/${esc(r.receiptId)}"><code>${esc(String(r.receiptId).slice(0, 8))}</code></a></td></tr>`).join('');
  const body = `
    <p class="muted"><a href="/hosted">&larr; Hosted runs</a></p>
    <h1>Hosted edition ${esc(ed.date)}</h1>
    <p class="subtitle">Edition <code>${esc(ed.editionId)}</code>, run ${esc(ed.date)} on disposable runner boxes (image <code>${esc(ed.image?.imageId ?? '')}</code>, harness commit <code>${esc(String(ed.image?.gitCommit ?? '').slice(0, 7))}</code>). Operator launches, scripted scenarios, ceiling ${fmt(ed.caps?.tokens)} tokens per run. ${esc(CAP_NOTE)}</p>
    <p class="note">${esc(SCRIPTED_NOTE)}</p>
    <p class="note">${esc(ed.disclosure ?? HOSTED_NOTE)} This edition is a separate dataset from the committed results (local runs, Glazyr 0.3.3) and is not compared with them.</p>
    <div class="table-wrap"><table class="receipt-table"><thead><tr><th>Scenario</th><th>Stack</th><th>Engine</th><th class="num">Served tokens</th><th class="num">Latency</th><th>Result</th><th>Receipt</th></tr></thead><tbody>${rows}</tbody></table></div>
    ${versionsTable(ed.versions)}
    ${ed.notes?.length ? `<h2>Notes</h2><ul>${ed.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}`;
  return layout(`Hosted edition ${ed.date}`, body, 'hosted', { sources: [] });
}

export function renderHostedIndex(list) {
  const rows = list.map(x => `<tr><td><a href="/receipts/${esc(x.id)}"><code>${esc(x.id)}</code></a></td><td>${esc(String(x.lastModified ?? '').replace('T', ' ').replace(/\.\d+Z$/, 'Z'))}</td></tr>`).join('');
  return layout('Hosted runs', `
    <h1>Hosted runs</h1>
    <p class="subtitle">Runs made on disposable runner boxes. ${esc(HOSTED_NOTE)} This is a separate dataset from the committed results.</p>
    <p><a class="btn-primary" href="/run">Run a task</a></p>
    <div class="table-wrap"><table class="receipt-table"><thead><tr><th>Receipt</th><th>Recorded</th></tr></thead><tbody>${rows || '<tr><td colspan="2" class="muted">No hosted runs yet.</td></tr>'}</tbody></table></div>
  `, 'hosted', { sources: [] });
}

export function renderRunPage() {
  return layout('Run a task', `
    <h1>Run a task</h1>
    <p class="subtitle">Give a start page, a goal and the end-state the finished page must show. An agent drives each chosen stack toward the goal with your model key; an independent check of the final page decides the verdict. Each stack is one run on its own disposable box, with its own receipt.</p>
    <p class="note">${esc(HOSTED_NOTE)} Your key is encrypted for the run, used only in the runner's memory, and never stored, logged or shown. Caps per run: 200,000 tokens, 10 minutes. ${esc(CAP_NOTE)} Five runs per visitor per day.</p>
    <form id="task" class="stack-form" autocomplete="off">
      <div class="field"><label for="url">Start URL</label><input id="url" type="text" required placeholder="https://httpbin.org/forms/post"></div>
      <div class="field"><label for="goal">Goal</label><textarea id="goal" rows="2" required></textarea></div>
      <div class="field"><label for="etext">Expected end-state: text the finished page shows</label><input id="etext" type="text"></div>
      <div class="field"><label for="eurl">and/or the URL it ends on</label><input id="eurl" type="text"></div>
      <div class="field"><label>Stacks</label>
        <label><input type="checkbox" name="stack" value="glazyr" checked> Glazyr MCP</label>
        <label><input type="checkbox" name="stack" value="playwright" checked> Playwright MCP</label>
        <label><input type="checkbox" name="stack" value="axtree"> AX Tree (raw CDP)</label></div>
      <div class="field"><label for="provider">Model provider</label><select id="provider"><option value="anthropic">Anthropic</option><option value="openai">OpenAI</option></select></div>
      <div class="field"><label for="key">API key</label><input id="key" type="password" required autocomplete="off"></div>
      <div class="form-actions"><button type="submit" class="btn-primary">Queue the runs</button><span id="status" class="muted" role="status"></span></div>
    </form>
    <div id="queued"></div>
    <script>
    (function () {
      var f = document.getElementById('task'), st = document.getElementById('status'), out = document.getElementById('queued');
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var v = function (id) { return document.getElementById(id).value.trim(); };
        var stacks = Array.prototype.slice.call(document.querySelectorAll('input[name=stack]:checked')).map(function (x) { return x.value; });
        var body = { url: v('url'), goal: v('goal'), expected: {}, stacks: stacks, provider: v('provider'), apiKey: document.getElementById('key').value };
        if (v('etext')) body.expected.text = v('etext');
        if (v('eurl')) body.expected.url = v('eurl');
        st.textContent = 'Sending…';
        fetch('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
          .then(function (r) { return r.json().then(function (j) { return [r.status, j]; }); })
          .then(function (x) {
            document.getElementById('key').value = '';
            var s = x[0], j = x[1];
            var list = (j.queued || j.receipts || []).map(function (q) { return '<li><a href="' + (q.receiptUrl) + '">' + (q.stack || q.id) + '</a></li>'; }).join('');
            st.textContent = s === 202 ? 'Queued. Each receipt appears at its link when the run is done (a few minutes).' : (j.error || ('HTTP ' + s));
            out.innerHTML = list ? '<ul>' + list + '</ul>' : '';
          })
          .catch(function (err) { st.textContent = 'Error: ' + err.message; });
      });
    })();
    </script>
  `, 'run', { sources: [] });
}

export function renderHostedNotFound(id) {
  return layout('Not found', `<h1>Not found</h1><p>No receipt <code>${esc(id)}</code> is recorded${/^[0-9a-f-]{36}$/.test(id) ? ' yet. A queued or running task gets its receipt here when the run finishes; reload in a minute' : ''}.</p><p><a href="/hosted">Hosted runs</a></p>`, 'hosted', { sources: [] });
}
