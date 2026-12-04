/**
 * run-status.test.js — run page state and run status on the public site:
 *   1. /run remembers its form and the visitor's receipt links (never the key); links open in a new tab
 *   2. a receipt address for an unfinished job shows its live status and refreshes; "not found" only
 *      when there is no receipt and no unfinished job
 *   3. /hosted lists in-flight runs with their status (intake GET /jobs)
 *   4. the queue confirmation names exactly the stacks submitted
 *   5. a failed receipt opens with expected vs observed and the one-line reason
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import os from 'os';
import { createIntake } from '../infra/api/intake.mjs';
import { renderRunPage, renderHostedReceipt, renderHostedPending, renderHostedIndex, failureSummary, RUN_STORE_KEY } from '../app/public/render-hosted.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// the hosted function as deployed: hosted.mjs beside render-hosted.js, render.js and data.js (build.js copies them so)
let createHostedHandler;
beforeAll(async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mieruka-hosted-func-'));
  fs.copyFileSync(path.join(ROOT, 'app', 'public', 'functions', 'hosted.mjs'), path.join(d, 'index.mjs'));
  for (const f of ['render-hosted.js', 'render.js', 'data.js']) fs.copyFileSync(path.join(ROOT, 'app', 'public', f), path.join(d, f));
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ type: 'module' }));
  ({ createHostedHandler } = await import(path.join(d, 'index.mjs')));
});

// ── a tiny DOM, enough to run the /run page script ───────────────────────────
function fakeDom(html) {
  const byId = {}, listeners = {}, winListeners = {};
  const mk = (tag, attrs = {}) => {
    const el = { tagName: tag, children: [], attrs: { ...attrs }, value: attrs.value ?? '', checked: false, textContent: '', className: '', listeners: {},
      appendChild(c) { this._text = undefined; this.children.push(c); c.parentNode = this; return c; },
      setAttribute(k, v) { this.attrs[k] = String(v); }, getAttribute(k) { return this.attrs[k] ?? null; },
      addEventListener(t, fn) { (this.listeners[t] ||= []).push(fn); },
      querySelector(sel) { const m = sel.match(/data-id="([^"]+)"/); const walk = n => { for (const c of n.children) { if (m && c.attrs['data-id'] === m[1]) return c; const r = walk(c); if (r) return r; } return null; }; return walk(this); } };
    Object.defineProperty(el, 'textContent', { get() { return el._text ?? el.children.map(c => c.textContent).join(''); }, set(v) { el._text = String(v); el.children = []; } });
    return el;
  };
  for (const m of html.matchAll(/<(input|textarea|select|div|span|form)\b([^>]*)>/g)) {
    const attrs = Object.fromEntries([...m[2].matchAll(/(\w[\w-]*)="([^"]*)"/g)].map(a => [a[1], a[2]]));
    const el = mk(m[1], attrs);
    if (/\bchecked\b/.test(m[2])) el.checked = true;
    if (attrs.id) byId[attrs.id] = el;
    if (attrs.name === 'stack') { el.parentNode = { textContent: { glazyr: 'Glazyr MCP', playwright: 'Playwright MCP', axtree: 'AX Tree (raw CDP)' }[attrs.value] }; (byId.__stacks ||= []).push(el); }
  }
  byId.provider.value = 'anthropic';
  const document = {
    getElementById: id => byId[id] ?? null,
    querySelectorAll: sel => (sel === 'input[name=stack]' ? byId.__stacks : []),
    createElement: tag => mk(tag), createTextNode: t => ({ textContent: t, children: [] }),
    title: '',
  };
  return { document, byId, listeners, winListeners, mk };
}

function runPageScript({ storage, fetchImpl }) {
  const html = renderRunPage();
  const script = html.slice(html.indexOf('<script>') + 8, html.indexOf('</script>'));
  const dom = fakeDom(html);
  const window = { addEventListener: (t, fn) => { (dom.winListeners[t] ||= []).push(fn); } };
  const localStorage = { getItem: k => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)) };
  const timers = [];
  new Function('document', 'window', 'localStorage', 'fetch', 'setTimeout', script)(dom.document, window, localStorage, fetchImpl, fn => timers.push(fn));
  // events bubble to the form, where the page listens
  const fire = (el, type, extra = {}) => [el, dom.byId.task].filter((x, i, a) => a.indexOf(x) === i).forEach(n => (n.listeners[type] ?? []).forEach(fn => fn({ target: el, preventDefault() {}, ...extra })));
  return { dom, fire, timers };
}
const flush = () => new Promise(r => setTimeout(r, 0));
const allText = el => (el.textContent ?? '');
const links = el => { const out = []; const walk = n => { for (const c of n.children ?? []) { if (c.tagName === 'a') out.push(c); walk(c); } }; walk(el); return out; };

describe('1 + 4. /run remembers, links open in a new tab, the confirmation names the stacks', () => {
  const KEY = 'sk-ant-api03-' + 'Q'.repeat(60);
  const queuedReply = stacks => async (url, init) => {
    if (url === '/api/jobs' && init?.method === 'POST') {
      const b = JSON.parse(init.body);
      return { status: 202, json: async () => ({ queued: b.stacks.map((s, i) => ({ jobId: `00000000-0000-4000-8000-00000000000${i + 1}`, stack: s, receiptUrl: `/receipts/00000000-0000-4000-8000-00000000000${i + 1}` })) }) };
    }
    return { ok: true, status: 200, json: async () => ({ status: 'running' }) };
  };

  test('queue a task, leave, come back: form and list are restored; the key is never stored', async () => {
    const storage = new Map();
    const a = runPageScript({ storage, fetchImpl: queuedReply() });
    const { byId } = a.dom;
    byId.url.value = 'https://books.toscrape.com/'; byId.goal.value = 'Open the first book'; byId.etext.value = 'Price'; byId.eurl.value = '';
    byId.key.value = KEY;
    a.fire(byId.task, 'submit');
    await flush(); await flush();
    expect(byId.key.value).toBe('');
    const shown = allText(byId.queued);
    expect(shown).toContain('You selected: Glazyr MCP, Playwright MCP \u2014 2 runs queued');
    const ls = links(byId.queued);
    expect(ls.map(l => l.href)).toEqual(['/receipts/00000000-0000-4000-8000-000000000001', '/receipts/00000000-0000-4000-8000-000000000002']);
    expect(ls.every(l => l.target === '_blank' && l.rel === 'noopener')).toBe(true);
    const stored = storage.get(RUN_STORE_KEY);
    expect(stored).not.toContain(KEY);
    expect(stored).not.toContain(KEY.slice(14, 30));
    expect(JSON.parse(stored).form).toMatchObject({ url: 'https://books.toscrape.com/', goal: 'Open the first book', etext: 'Price', stacks: ['glazyr', 'playwright'] });

    // a fresh load of /run (navigating away and back) restores everything from storage
    const b = runPageScript({ storage, fetchImpl: queuedReply() });
    expect(b.dom.byId.url.value).toBe('https://books.toscrape.com/');
    expect(b.dom.byId.goal.value).toBe('Open the first book');
    expect(b.dom.byId.etext.value).toBe('Price');
    expect(b.dom.byId.key.value).toBe('');
    expect(allText(b.dom.byId.queued)).toContain('You selected: Glazyr MCP, Playwright MCP \u2014 2 runs queued');
    expect(links(b.dom.byId.queued)).toHaveLength(2);
    // and a back-button return from the page cache restores too
    expect(b.dom.winListeners.pageshow).toHaveLength(1);
  });

  test('the confirmation names exactly the boxes checked', async () => {
    const storage = new Map();
    const a = runPageScript({ storage, fetchImpl: queuedReply() });
    const { byId } = a.dom;
    byId.__stacks.forEach(b => { b.checked = b.value === 'axtree'; });
    byId.url.value = 'https://httpbin.org/forms/post'; byId.goal.value = 'g'; byId.etext.value = 't'; byId.key.value = KEY;
    a.fire(byId.task, 'submit');
    await flush(); await flush();
    expect(allText(byId.queued)).toContain('You selected: AX Tree (raw CDP) \u2014 1 run queued');
    expect(allText(byId.queued)).not.toContain('Glazyr');
  });

  test('typing in the form is remembered, except the key field', () => {
    const storage = new Map();
    const a = runPageScript({ storage, fetchImpl: queuedReply() });
    a.dom.byId.goal.value = 'half-typed goal';
    a.fire(a.dom.byId.goal, 'input');
    a.dom.byId.key.value = KEY;
    a.fire(a.dom.byId.key, 'input');
    expect(JSON.parse(storage.get(RUN_STORE_KEY)).form.goal).toBe('half-typed goal');
    expect(storage.get(RUN_STORE_KEY)).not.toContain(KEY);
  });
});

describe('2. receipt addresses for unfinished jobs show live status; not found only for unknown IDs', () => {
  const ID = '11111111-2222-4333-8444-555555555555';
  const api = routes => async url => { const p = new URL(url, 'http://api').pathname; const r = routes[p]; return r ? { ok: true, status: 200, json: async () => r } : { ok: false, status: 404, json: async () => ({ error: 'not found' }) }; };
  const call = async (handler, id) => { const res = { headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { this.body = b ?? ''; } }; await handler({ method: 'GET', url: `/hosted?id=${id}` }, res); return res; };

  test.each(['queued', 'running', 'verifying'])('a %s job shows its status and refreshes itself', async status => {
    const res = await call(createHostedHandler({ fetchImpl: api({ [`/jobs/${ID}`]: { jobId: ID, status, stack: 'glazyr', startedAt: '2026-12-04T00:00:00Z' } }) }), ID);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(`data-status="${status}"`);
    expect(res.body).toContain('Glazyr MCP');
    expect(res.body).toMatch(/fetch\('\/api\/jobs\/' \+ encodeURIComponent\(id\)/);
    expect(res.body).toMatch(/location\.reload\(\)/);
    expect(res.body).not.toContain('Not found');
  });
  test('a finished job shows its receipt', async () => {
    const rec = { kind: 'task', status: 'done', stack: 'glazyr', verifier: { verdict: 'PASS', reason: 'ok', methodId: 'page-state/v2', evidence: { checks: [] } }, receipt: { stacks: [{ stack: 'glazyr', tokensTotal: 10, latencyMs: 1, success: true }] }, results: [] };
    const res = await call(createHostedHandler({ fetchImpl: api({ [`/receipts/${ID}`]: rec, [`/jobs/${ID}`]: { status: 'done' } }) }), ID);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('<h1>Hosted receipt</h1>');
  });
  test('an ID that was never a job is not found', async () => {
    const res = await call(createHostedHandler({ fetchImpl: api({}) }), ID);
    expect(res.statusCode).toBe(404);
    expect(res.body).toContain('Not found');
  });
  test('a finished job whose receipt was removed is not found (it does not spin forever)', async () => {
    const res = await call(createHostedHandler({ fetchImpl: api({ [`/jobs/${ID}`]: { jobId: ID, status: 'stopped' } }) }), ID);
    expect(res.statusCode).toBe(404);
  });
  test('a finished edition job redirects to its receipt filed under the harness run id', async () => {
    const RUN = '99999999-2222-4333-8444-555555555555';
    const res = await call(createHostedHandler({ fetchImpl: api({ [`/jobs/${ID}`]: { jobId: ID, status: 'done', receiptId: RUN } }) }), ID);
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`/receipts/${RUN}`);
  });
  test('the supervisor marks a task "verifying" when the task runner says so, and never lets it land after the final status', () => {
    const sup = fs.readFileSync(path.join(ROOT, 'infra', 'box', 'supervisor.mjs'), 'utf8');
    const task = sup.slice(sup.indexOf('async function jobTask'), sup.indexOf('// ── main'));
    expect(task).toMatch(/all\.includes\('MIERUKA-PHASE verifying'\)/);
    expect(task).toMatch(/setJobStatus\('verifying'\)/);
    const main = sup.slice(sup.indexOf('async function main'));
    expect(main.indexOf('await pendingStatus')).toBeGreaterThan(0);
    expect(main.indexOf('await pendingStatus')).toBeLessThan(main.indexOf("status: outcome.status"));
    const run = fs.readFileSync(path.join(ROOT, 'harness', 'hosted', 'run-task.js'), 'utf8');
    expect(run).toMatch(/PHASE_VERIFYING = 'MIERUKA-PHASE verifying'/);
    expect(run.indexOf("onPhase?.('verifying')")).toBeLessThan(run.indexOf('pageState = await readPageState()'));
  });
});

describe('3. /hosted lists in-flight runs', () => {
  function intake(store, modified) {
    return createIntake({
      env: {}, put: async (k, b) => { store.set(k, b); }, get: async k => store.get(k) ?? null, list: async () => [],
      listJobs: async since => [...store.keys()].filter(k => k.startsWith('jobs/') && modified.get(k) >= since).map(k => ({ id: k.slice(5, -5), lastModified: new Date(modified.get(k)).toISOString() })),
      send: async () => {}, encrypt: async () => '', bumpQuota: async () => true, dispatch: async () => {},
      now: () => new Date('2026-12-04T01:00:00Z'), log: () => {},
    });
  }
  test('GET /jobs returns queued, running and verifying jobs with public fields only', async () => {
    const store = new Map(), modified = new Map(), t = Date.parse('2026-12-04T00:59:00Z');
    const put = (id, doc, at = t) => { store.set(`jobs/${id}.json`, JSON.stringify(doc)); modified.set(`jobs/${id}.json`, at); };
    put('aaaaaaaa-0000-4000-8000-000000000001', { jobId: 'aaaaaaaa-0000-4000-8000-000000000001', kind: 'task', status: 'queued', stack: 'glazyr', queuedAt: '2026-12-04T00:59:00Z', task: { url: 'https://x.test/', goal: 'secret-ish goal' } });
    put('aaaaaaaa-0000-4000-8000-000000000002', { jobId: 'aaaaaaaa-0000-4000-8000-000000000002', kind: 'task', status: 'running', stack: 'playwright', startedAt: '2026-12-04T00:59:30Z', box: { instanceId: 'i-1' } });
    put('aaaaaaaa-0000-4000-8000-000000000003', { jobId: 'aaaaaaaa-0000-4000-8000-000000000003', kind: 'task', status: 'verifying', stack: 'axtree' });
    put('aaaaaaaa-0000-4000-8000-000000000004', { jobId: 'aaaaaaaa-0000-4000-8000-000000000004', kind: 'task', status: 'done', stack: 'glazyr' });
    put('aaaaaaaa-0000-4000-8000-000000000005', { jobId: 'aaaaaaaa-0000-4000-8000-000000000005', kind: 'task', status: 'running' }, Date.parse('2026-12-03T20:00:00Z'));   // outside the window
    const r = await intake(store, modified)({ requestContext: { http: { method: 'GET' } }, rawPath: '/jobs', headers: {} });
    expect(r.statusCode).toBe(200);
    const jobs = JSON.parse(r.body).jobs;
    expect(jobs.map(j => [j.status, j.stack]).sort()).toEqual([['queued', 'glazyr'], ['running', 'playwright'], ['verifying', 'axtree']]);
    expect(r.body).not.toContain('secret-ish goal');
    expect(r.body).not.toContain('i-1');
  });
  test('the /hosted page shows them with their status, above the recorded receipts', () => {
    const html = renderHostedIndex([{ id: 'bbbbbbbb-0000-4000-8000-000000000009', lastModified: '2026-12-04T00:00:00Z' }], [{ jobId: 'aaaaaaaa-0000-4000-8000-000000000002', status: 'running', stack: 'playwright', startedAt: '2026-12-04T00:59:30Z' }]);
    expect(html.indexOf('In flight')).toBeLessThan(html.indexOf('Recorded'));
    expect(html).toContain('href="/receipts/aaaaaaaa-0000-4000-8000-000000000002"');
    expect(html).toContain('<strong>running</strong>');
    expect(html).toContain('Playwright MCP');
    expect(html).toMatch(/location\.reload\(\)/);
  });
  test('the hosted function asks the intake for both lists', async () => {
    const seen = [];
    const fetchImpl = async url => { seen.push(new URL(url, 'http://api').pathname); return { ok: true, status: 200, json: async () => (url.endsWith('/jobs') ? { jobs: [{ jobId: 'aaaaaaaa-0000-4000-8000-000000000002', status: 'queued', stack: 'glazyr' }] } : { receipts: [] }) }; };
    const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { this.body = b; } };
    await createHostedHandler({ fetchImpl })({ method: 'GET', url: '/hosted' }, res);
    expect(seen.sort()).toEqual(['/jobs', '/receipts']);
    expect(res.body).toContain('<strong>queued</strong>');
  });
  test('the API may list job records (and only receipts and jobs)', () => {
    const yaml = fs.readFileSync(path.join(ROOT, 'infra', 'api.yaml'), 'utf8');
    expect(yaml).toMatch(/'s3:prefix': \['receipts\/\*', 'jobs\/\*'\]/);
  });
});

describe('5. a failed receipt opens with expected vs observed and the reason', () => {
  const base = { kind: 'task', task: { url: 'https://books.toscrape.com/', goal: 'g', expected: { text: 'Slow States of Collapse', url: 'https://books.toscrape.com/catalogue/slow-states-of-collapse-poems_960/index.html' } }, receipt: { stacks: [{ stack: 'glazyr', tokensTotal: 100, latencyMs: 1, success: false }] }, results: [] };
  test('verifier mismatch: expected text and URL, observed text and URL, the one-line reason, before the detail', () => {
    const rec = { ...base, status: 'done', verifier: { verdict: 'FAIL', methodId: 'page-state/v2', reason: 'the final URL is https://books.toscrape.com/catalogue/olio_984/index.html, expected https://books.toscrape.com/catalogue/slow-states-of-collapse-poems_960/index.html',
      evidence: { finalUrl: 'https://books.toscrape.com/catalogue/olio_984/index.html', pageExcerpt: 'Olio £23.88 In stock', checks: [{ kind: 'text', expected: 'Slow States of Collapse', found: false }, { kind: 'url', found: false }] } } };
    const html = renderHostedReceipt(rec, 'x1234567');
    const top = html.slice(0, html.indexOf('class="meta-row"'));
    expect(top).toContain('Why this run failed:');
    expect(top).toContain('the final URL is https://books.toscrape.com/catalogue/olio_984/index.html');
    expect(top).toContain('<code>Slow States of Collapse</code>');
    expect(top).toContain('<code>https://books.toscrape.com/catalogue/slow-states-of-collapse-poems_960/index.html</code>');
    expect(top).toContain('Olio £23.88 In stock');
    expect(top).toContain('<code>https://books.toscrape.com/catalogue/olio_984/index.html</code>');
    for (const k of ['Expected text', 'Expected URL', 'Observed text', 'Observed URL']) expect(top).toContain(k);
  });
  test('stopped by a cap: the cap is the first words of the reason', () => {
    const rec = { ...base, status: 'stopped', stoppedBy: 'token cap (200,000 tokens)', verifier: { verdict: 'FAIL', methodId: 'page-state/v2', reason: 'the final page does not contain "x"', evidence: { finalUrl: 'https://a.test/', pageExcerpt: 'abc', checks: [] } } };
    expect(failureSummary(rec)).toMatch(/Why this run failed:<\/strong><\/span> stopped by the token cap \(200,000 tokens\) before the goal was reached; the final page does not contain/);
  });
  test('a passing receipt has no failure summary', () => {
    const rec = { ...base, status: 'done', receipt: { stacks: [{ stack: 'glazyr', tokensTotal: 1, latencyMs: 1, success: true }] }, verifier: { verdict: 'PASS', methodId: 'page-state/v2', reason: 'ok', evidence: { checks: [] } } };
    expect(failureSummary(rec)).toBe('');
    expect(renderHostedReceipt(rec, 'x1234567')).not.toContain('Why this run failed');
  });
  test('a run that never read a page says so', () => {
    const rec = { ...base, status: 'failed', error: 'could not connect', verifier: { verdict: 'FAIL', methodId: 'page-state/v2', reason: 'the run did not complete: could not connect', evidence: { finalUrl: null, checks: [] } } };
    const s = failureSummary(rec);
    expect(s).toContain('no page text was read');
    expect(s).toMatch(/Observed URL<\/strong><\/td><td>none/);
  });
});

test('the pending page and receipt pages carry no write path other than the status poll', () => {
  const html = renderHostedPending({ status: 'running', stack: 'glazyr' }, '11111111-2222-4333-8444-555555555555');
  expect((html.match(/fetch\(/g) || []).length).toBe(1);
  expect(html).toContain("fetch('/api/jobs/' + encodeURIComponent(id), { cache: 'no-store' })");
  expect(html).not.toMatch(/method: 'POST'/);
});
