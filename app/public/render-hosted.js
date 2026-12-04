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

/** Did this run fail (not completed, or completed without a PASS)? */
export function runFailed(rec) {
  if (rec.status !== 'done') return true;
  if (rec.verifier) return rec.verifier.verdict !== 'PASS';
  return !(rec.results ?? []).length || (rec.results ?? []).some(r => !r.success);
}

const clipText = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };

/**
 * The first screen of a failed receipt: what was expected, what was observed, and the one-line reason,
 * before the full detail. Every value comes from the record.
 */
export function failureSummary(rec) {
  if (!runFailed(rec)) return '';
  const v = rec.verifier, ev = v?.evidence ?? {};
  const exp = rec.task?.expected ?? {};
  const textCheck = (ev.checks ?? []).find(c => c.kind === 'text');
  const observedText = textCheck?.found && textCheck.excerpt ? `…${clipText(textCheck.excerpt, 240)}…`
    : ev.pageExcerpt ? clipText(ev.pageExcerpt, 240)
    : v && !v.methodId ? 'not recorded (receipt from before method page-state/v2)'
    : 'no page text was read';
  const observedUrl = ev.finalUrl ?? (rec.status === 'invalid' ? 'none (refused before launch)' : 'none');
  const scripted = !rec.task ? (rec.results ?? []).map(r => r._verifyReason ?? r._error).filter(Boolean)[0] : null;
  const reason = clipText([
    rec.status === 'invalid' ? (rec.error ?? rec.refusal ?? rec.receipt?.stacks?.[0]?.invalidReason ?? 'refused before launch') : null,
    rec.stoppedBy ? `stopped by the ${rec.stoppedBy} before the goal was reached` : null,
    rec.agent?.error ? `run error: ${rec.agent.error}` : rec.status === 'failed' && rec.error ? `run error: ${rec.error}` : null,
    v?.reason ?? scripted ?? null,
  ].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join('; ') || 'the run did not complete', 400);
  const row = (k, val) => `<tr><td><strong>${k}</strong></td><td>${val}</td></tr>`;
  const code = s => s ? `<code>${esc(s)}</code>` : '<span class="muted">none given</span>';
  return `<div class="failure-summary" role="note" style="border:1px solid #b3261e;border-radius:6px;padding:.5rem .8rem;margin:.5rem 0 1rem">
    <p style="margin:.2rem 0 .4rem"><span class="fail"><strong>Why this run failed:</strong></span> ${esc(reason)}</p>
    <div class="table-wrap"><table class="receipt-table"><tbody>
      ${rec.task ? `${row('Expected text', code(exp.text))}${row('Expected URL', code(exp.url))}` : row('Expected', 'the scenario\'s scripted checks')}
      ${row('Observed text', esc(observedText))}
      ${row('Observed URL', ev.finalUrl ? `<code>${esc(observedUrl)}</code>` : esc(observedUrl))}
    </tbody></table></div>
  </div>`;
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
    ${failureSummary(rec)}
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


export const IN_FLIGHT = ['queued', 'running', 'verifying'];
export const IN_FLIGHT_TEXT = {
  queued: 'Queued: waiting for a runner box.',
  running: 'Running: the agent is driving the stack on a runner box.',
  verifying: 'Verifying: the agent has stopped and the verifier is reading the final page.',
};
const when = s => esc(String(s ?? '').replace('T', ' ').replace(/\.\d+Z$/, 'Z'));

/**
 * /hosted: runs still in flight (with their status) above the recorded receipts. In-flight entries come
 * from the job status records; each links to its receipt address, which shows the live status until
 * the receipt lands.
 */
export function renderHostedIndex(list, active = []) {
  const rows = list.map(x => `<tr><td><a href="/receipts/${esc(x.id)}"><code>${esc(x.id)}</code></a></td><td>${when(x.lastModified)}</td></tr>`).join('');
  const live = active.map(j => `<tr><td><a href="/receipts/${esc(j.jobId)}"><code>${esc(j.jobId)}</code></a></td><td>${esc(j.stack ? stackLabel(j.stack) : j.kind ?? '')}${j.scenarioId && j.scenarioId !== 'task' ? ` (${esc(String(j.scenarioId).toUpperCase())})` : ''}</td><td><strong>${esc(j.status)}</strong></td><td>${when(j.updatedAt ?? j.startedAt ?? j.queuedAt)}</td></tr>`).join('');
  return layout('Hosted runs', `
    <h1>Hosted runs</h1>
    <p class="subtitle">Runs made on disposable runner boxes. ${esc(HOSTED_NOTE)} This is a separate dataset from the committed results.</p>
    <p><a class="btn-primary" href="/run">Run a task</a></p>
    <h2>In flight</h2>
    <div class="table-wrap"><table class="receipt-table" id="in-flight"><thead><tr><th>Run</th><th>Stack</th><th>Status</th><th>Since</th></tr></thead><tbody>${live || '<tr><td colspan="4" class="muted">No runs in flight.</td></tr>'}</tbody></table></div>
    <h2>Recorded</h2>
    <div class="table-wrap"><table class="receipt-table"><thead><tr><th>Receipt</th><th>Recorded</th></tr></thead><tbody>${rows || '<tr><td colspan="2" class="muted">No hosted runs yet.</td></tr>'}</tbody></table></div>
    ${active.length ? '<script>setTimeout(function () { location.reload(); }, 15000);</script><p class="note">This page refreshes every 15 seconds while runs are in flight.</p>' : ''}
  `, 'hosted', { sources: [] });
}

export const BOX_START_NOTE = 'A new runner box takes about 3 to 5 minutes to start before it takes a run.';

/** Why a queued run is still waiting, from the dispatcher's last decision (job.dispatch, added by the intake). */
export function queueExplanation(job) {
  const d = job.dispatch;
  const T = job.queueTimeoutMinutes ?? 45;
  const limit = `A run still queued ${T} minutes after queueing is failed with the reason and does not run late.`;
  if (!d) return `Waiting for the dispatcher, which checks the queue every minute. ${limit}`;
  const as = d.at ? ` (as of ${when(d.at)})` : '';
  const n = x => fmt(x ?? 0);
  if (d.launchError) return `Launching runner boxes is failing right now${as}: ${esc(d.launchError)}. ${limit}`;
  if (d.boxes >= d.max && !(d.booting > 0)) return `All ${n(d.max)} runner boxes are busy with other runs; ${n(d.waiting)} run(s) waiting${as}. This run starts when a box finishes. ${BOX_START_NOTE} ${limit}`;
  if (d.booting > 0) return `${n(d.booting)} runner box(es) starting${d.newestBoxAt ? `, the newest launched ${when(d.newestBoxAt)}` : ''}; ${n(d.waiting)} run(s) waiting${as}, ${n(d.boxes)} of ${n(d.max)} boxes in use. ${BOX_START_NOTE} ${limit}`;
  return `A box is launched at the dispatcher's next check (every minute)${as}. ${BOX_START_NOTE} ${limit}`;
}

/**
 * A receipt address whose job exists and has not finished: its live status, refreshing until the receipt lands.
 * Queued: "Queued — waiting for a runner box" with the reason it is waiting. Running or verifying: "Run in progress".
 */
export function renderHostedPending(job, id) {
  const status = IN_FLIGHT.includes(job.status) ? job.status : 'queued';
  const queued = status === 'queued';
  const waitedMin = job.queuedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(job.queuedAt)) / 60000)) : null;
  return layout(`Run ${String(id).slice(0, 8)}: ${status}`, `
    <p class="muted"><a href="/hosted">&larr; Hosted runs</a></p>
    <h1>${queued ? 'Queued \u2014 waiting for a runner box' : 'Run in progress'}</h1>
    <p class="subtitle" id="run-status" data-status="${esc(status)}" data-dispatch-at="${esc(job.dispatch?.at ?? '')}"><strong>${esc(IN_FLIGHT_TEXT[status])}</strong></p>
    ${queued ? `<p id="queue-why">${queueExplanation(job)}</p>` : ''}
    <div class="meta-row">
      <span><strong>Run:</strong> <code>${esc(id)}</code></span>
      ${job.stack ? `<span><strong>Stack:</strong> ${esc(stackLabel(job.stack))}</span>` : ''}
      ${job.queuedAt ? `<span><strong>Queued:</strong> ${when(job.queuedAt)}${waitedMin != null && queued ? ` (${fmt(waitedMin)} min ago)` : ''}</span>` : ''}
      ${job.startedAt ? `<span><strong>Box started:</strong> ${when(job.startedAt)}</span>` : ''}
    </div>
    <p class="note">The receipt replaces this page here, at the same address, when the run finishes. This page checks every 5 seconds; there is no need to reload.</p>
    <script>
    (function () {
      var id = ${JSON.stringify(String(id))}, el = document.getElementById('run-status');
      function tick() {
        fetch('/api/jobs/' + encodeURIComponent(id), { cache: 'no-store' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (j) {
            // any change of state (or a new dispatcher decision while queued) re-renders the page
            if (j && (j.status !== el.getAttribute('data-status') || (j.status === 'queued' && ((j.dispatch && j.dispatch.at) || '') !== el.getAttribute('data-dispatch-at')))) { location.reload(); return; }
            setTimeout(tick, 5000);
          })
          .catch(function () { setTimeout(tick, 5000); });
      }
      setTimeout(tick, 5000);
    })();
    </script>
  `, 'hosted', { sources: [] });
}

/** A finished job with no receipt and a stated reason (failed by the queue timeout, or its box died). */
export function renderHostedEnded(job, id) {
  return layout(`Run ${String(id).slice(0, 8)}: ${job.status}`, `
    <p class="muted"><a href="/hosted">&larr; Hosted runs</a></p>
    <h1>Run ended without a receipt</h1>
    <div class="failure-summary" role="note" style="border:1px solid #b3261e;border-radius:6px;padding:.5rem .8rem;margin:.5rem 0 1rem">
      <p><span class="fail"><strong>${esc(job.expired ? 'Not started:' : 'Failed:')}</strong></span> ${esc(job.error)}</p>
    </div>
    <div class="meta-row">
      <span><strong>Run:</strong> <code>${esc(id)}</code></span>
      ${job.stack ? `<span><strong>Stack:</strong> ${esc(stackLabel(job.stack))}</span>` : ''}
      ${job.queuedAt ? `<span><strong>Queued:</strong> ${when(job.queuedAt)}</span>` : ''}
      ${job.finishedAt ?? job.recordedAt ? `<span><strong>Ended:</strong> ${when(job.finishedAt ?? job.recordedAt)}</span>` : ''}
    </div>
    <p class="note">This run has no receipt, so no token counts are recorded for it.</p>
  `, 'hosted', { sources: [] });
}

export function renderHostedNotFound(id) {
  return layout('Not found', `<h1>Not found</h1><p>No run or receipt <code>${esc(id)}</code> exists.</p><p><a href="/hosted">Hosted runs</a></p>`, 'hosted', { sources: [] });
}

export const RUN_STORE_KEY = 'mieruka-run-v1';

export function renderRunPage() {
  return layout('Run a task', `
    <h1>Run a task</h1>
    <p class="subtitle">Give a start page, a goal and the end-state the finished page must show. An agent drives each chosen stack toward the goal with your model key; an independent check of the final page decides the verdict. Each stack is one run on its own disposable box, with its own receipt.</p>
    <p class="note">${esc(HOSTED_NOTE)} Your key is encrypted for the run, used only in the runner's memory, and never stored, logged or shown. This page remembers your form and your receipt links in this browser only; it never stores the key. Caps per run: 200,000 tokens, 10 minutes. ${esc(CAP_NOTE)} Five runs per visitor per day.</p>
    <form id="task" class="stack-form" autocomplete="off">
      <div class="field"><label for="url">Start URL</label><input id="url" type="text" required placeholder="Example: https://httpbin.org/forms/post" aria-describedby="url-hint"><span id="url-hint" class="cell-sub">The grey address is an example, not a value. Type your own start page.</span></div>
      <div class="field"><label for="goal">Goal</label><textarea id="goal" rows="2" required></textarea></div>
      <p class="note" id="expected-hint">Expected end-state: give the text the finished page shows, the URL it ends on, or both. If you give both text and URL, both must match.</p>
      <div class="field"><label for="etext">Expected end-state: text the finished page shows</label><input id="etext" type="text" aria-describedby="expected-hint"></div>
      <div class="field"><label for="eurl">and/or the URL it ends on</label><input id="eurl" type="text" aria-describedby="expected-hint"></div>
      <div class="field"><label>Stacks</label>
        <label><input type="checkbox" name="stack" value="glazyr" checked> Glazyr MCP</label>
        <label><input type="checkbox" name="stack" value="playwright" checked> Playwright MCP</label>
        <label><input type="checkbox" name="stack" value="axtree"> AX Tree (raw CDP)</label></div>
      <div class="field"><label for="provider">Model provider</label><select id="provider"><option value="anthropic">Anthropic</option><option value="openai">OpenAI</option></select></div>
      <div class="field"><label for="key">API key</label><input id="key" type="password" required autocomplete="off" aria-describedby="key-note"><span id="key-note" class="cell-sub">Used in memory for this run only — never saved. See the <a href="/privacy">privacy policy</a>.</span></div>
      <div class="form-actions"><button type="submit" class="btn-primary">Queue the runs</button><span id="status" class="muted" role="status"></span></div>
    </form>
    <div id="queued" aria-live="polite"></div>
    <script>
    (function () {
      var STORE = ${JSON.stringify(RUN_STORE_KEY)}, FIELDS = ['url', 'goal', 'etext', 'eurl', 'provider'];
      var LIVE = ${JSON.stringify(IN_FLIGHT)};
      var f = document.getElementById('task'), st = document.getElementById('status'), out = document.getElementById('queued');
      var $ = function (id) { return document.getElementById(id); };
      var boxes = function () { return Array.prototype.slice.call(document.querySelectorAll('input[name=stack]')); };
      var labelOf = function (v) { var b = boxes().filter(function (x) { return x.value === v; })[0]; return b ? b.parentNode.textContent.trim() : v; };
      var state = { form: null, submissions: [] };
      // the stored state: form fields, chosen stacks and this visitor's own receipt links. Never the key.
      function load() { try { var s = JSON.parse(localStorage.getItem(STORE) || 'null'); if (s && typeof s === 'object') state = { form: s.form || null, submissions: Array.isArray(s.submissions) ? s.submissions : [] }; } catch (e) {} }
      function save() { try { localStorage.setItem(STORE, JSON.stringify({ form: state.form, submissions: state.submissions.slice(0, 10) })); } catch (e) {} }
      function readForm() { var o = {}; FIELDS.forEach(function (k) { o[k] = $(k).value; }); o.stacks = boxes().filter(function (b) { return b.checked; }).map(function (b) { return b.value; }); return o; }
      function writeForm(o) { if (!o) return; FIELDS.forEach(function (k) { if (typeof o[k] === 'string') $(k).value = o[k]; }); if (Array.isArray(o.stacks)) boxes().forEach(function (b) { b.checked = o.stacks.indexOf(b.value) !== -1; }); }
      function render() {
        out.textContent = '';
        state.submissions.forEach(function (sub) {
          var p = document.createElement('p'); p.className = 'queue-confirm';
          var strong = document.createElement('strong'); strong.textContent = 'You selected: '; p.appendChild(strong);
          var n = sub.runs.length;
          p.appendChild(document.createTextNode(sub.selected.map(labelOf).join(', ') + ' \\u2014 ' + (sub.outcome === 'queued' ? n + (n === 1 ? ' run' : ' runs') + ' queued' : sub.message)));
          if (sub.at) { p.appendChild(document.createTextNode(' ')); var t = document.createElement('span'); t.className = 'cell-sub'; t.textContent = sub.at.replace('T', ' ').replace(/\\.\\d+Z$/, 'Z'); p.appendChild(t); }
          out.appendChild(p);
          var ul = document.createElement('ul');
          sub.runs.forEach(function (run) {
            var li = document.createElement('li');
            li.appendChild(document.createTextNode(labelOf(run.stack) + ': '));
            var a = document.createElement('a'); a.href = run.receiptUrl; a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'receipt ' + run.id.slice(0, 8); li.appendChild(a);
            var s = document.createElement('span'); s.className = 'run-status muted'; s.setAttribute('data-id', run.id); s.textContent = run.status ? ' (' + run.status + ')' : ''; li.appendChild(s);
            ul.appendChild(li);
          });
          if (n) out.appendChild(ul);
        });
      }
      function poll() {
        var pending = 0;
        state.submissions.forEach(function (sub) { if (sub.outcome !== 'queued') return; sub.runs.forEach(function (run) {
          if (run.status && LIVE.indexOf(run.status) === -1) return;
          pending++;
          fetch('/api/jobs/' + encodeURIComponent(run.id), { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
            if (!j || !j.status || j.status === run.status) return;
            run.status = j.status; save();
            var el = out.querySelector('.run-status[data-id="' + run.id + '"]'); if (el) el.textContent = ' (' + run.status + ')';
          }).catch(function () {});
        }); });
        if (pending) setTimeout(poll, 10000);
      }
      function restore() { load(); writeForm(state.form); render(); poll(); }
      restore();
      window.addEventListener('pageshow', function (e) { if (e.persisted) restore(); });
      f.addEventListener('input', function (e) { if (e.target && e.target.id === 'key') return; state.form = readForm(); save(); });
      f.addEventListener('change', function (e) { if (e.target && e.target.id === 'key') return; state.form = readForm(); save(); });
      f.addEventListener('submit', function (e) {
        e.preventDefault();
        var form = readForm(), v = function (k) { return form[k].trim(); };
        var body = { url: v('url'), goal: v('goal'), expected: {}, stacks: form.stacks, provider: v('provider'), apiKey: $('key').value };
        if (v('etext')) body.expected.text = v('etext');
        if (v('eurl')) body.expected.url = v('eurl');
        state.form = form; save();
        st.textContent = 'Sending\\u2026';
        fetch('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
          .then(function (r) { return r.json().then(function (j) { return [r.status, j]; }); })
          .then(function (x) {
            $('key').value = ''; body.apiKey = '';
            var s = x[0], j = x[1], items = j.queued || j.receipts || [];
            if (!items.length) { st.textContent = j.error || ('HTTP ' + s); return; }
            var sub = { at: new Date().toISOString(), selected: form.stacks.slice(), outcome: s === 202 ? 'queued' : 'not queued',
              message: s === 202 ? '' : (s === 422 ? 'refused before launch: ' : 'not started: ') + (j.error || ('HTTP ' + s)),
              runs: items.map(function (q, i) { return { stack: q.stack || form.stacks[i] || '', id: q.jobId || q.id, receiptUrl: q.receiptUrl, status: s === 202 ? 'queued' : '' }; }) };
            state.submissions.unshift(sub); save(); render(); poll();
            st.textContent = s === 202 ? 'Queued. Each receipt link shows the run\\u2019s live status until the receipt lands.' : (j.error || ('HTTP ' + s));
          })
          .catch(function (err) { st.textContent = 'Error: ' + err.message; });
      });
    })();
    </script>
  `, 'run', { sources: [] });
}
