/**
 * s1-glazyr-probe.mjs — instrumented runs of the S1 Glazyr path, for diagnosing
 * the intermittent "Form submission failed" result. Diagnostics only: nothing is
 * written to harness/results and nothing here is a benchmark measurement.
 *
 *   node harness/diagnostics/s1-glazyr-probe.mjs [runs=10] [--before s4] [--out file.jsonl]
 *
 * Per run it records:
 *   - every Glazyr call (args, response header, length, isError)
 *   - the submit click target (node id and the peek line for that node)
 *   - page state over read-only CDP (token-free): URL, readyState and form
 *     field values just before the click, and 0 / 500 / 2000 ms after it
 *   - WSL process state (launcher / resident bridge / browser pids and uptimes)
 *     before the run and right after the click
 *   - glazyr_status at the end (bridge/browser health, last_error)
 *   - the scenario's own verdict (ctx.formSubmitStatus)
 */

import { appendFileSync, writeFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { runGlazyr } from '../adapters/glazyr.js';
import { runScenario } from '../scenarios/s1.js';
import { freeEncoder } from '../counter.js';

const args = process.argv.slice(2);
const runs = Number(args.find(a => /^\d+$/.test(a)) ?? 10);
const before = args.includes('--before') ? args[args.indexOf('--before') + 1] : null;
const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : 's1-glazyr-probe.jsonl';
const CDP = process.env.GLAZYR_CDP_URL ?? 'http://localhost:9224';
const text = r => (r?.content ?? []).filter(c => c?.type === 'text').map(c => c.text).join('\n');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function wslProcs() {
  try {
    return execFileSync('wsl.exe', ['-d', 'glazyr-internal', '-u', 'root', '--', 'ps', '-eo', 'pid,ppid,etimes,args'], { encoding: 'utf8' })
      .split('\n')
      .filter(l => /launcher\.js|glazyr_mcp\.py|headless_shell --no-sandbox --glazyr-producer/.test(l))
      .map(l => l.trim().replace(/\s+/g, ' ').slice(0, 140));
  } catch (e) { return [`ps failed: ${e.message}`]; }
}

async function cdpPage() {
  try {
    const t = (await (await fetch(`${CDP}/json`)).json()).find(x => x.type === 'page');
    if (!t) return { error: 'no page target' };
    const value = await new Promise((res, rej) => {
      const ws = new WebSocket(t.webSocketDebuggerUrl);
      const timer = setTimeout(() => { ws.close(); rej(new Error('timeout')); }, 3000);
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { returnByValue: true,
        expression: `({ url: location.href, readyState: document.readyState,
          fields: Object.fromEntries([...document.querySelectorAll('form [name]')].filter(e => e.name).map(e => [e.name, e.value ?? null])) })` } }));
      ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id === 1) { clearTimeout(timer); ws.close(); res(m.result?.result?.value); } };
      ws.onerror = () => { clearTimeout(timer); rej(new Error('ws error')); };
    });
    return { targetUrl: t.url, ...value };
  } catch (e) { return { error: e.message }; }
}

async function precede(kind) {
  if (kind !== 's4') return;
  const { runScenario: s4 } = await import('../scenarios/s4.js');
  await runGlazyr({ scenarioId: 's4', runScenario: t => s4(t, {}) });
}

writeFileSync(out, '');
let failures = 0;
for (let i = 1; i <= runs; i++) {
  if (before) await precede(before);
  const rec = { run: i, before, at: new Date().toISOString(), cwd: process.cwd(), procsBefore: wslProcs(), calls: [] };
  const ctx = {};
  try {
    await runGlazyr({
      scenarioId: 's1',
      runScenario: callTool => runScenario(async (name, a) => {
        if (name === 'glazyr_click') {
          rec.click = { nodeId: a.node_id, targetLine: (rec.lastFullPeek ?? '').split('\n').find(l => l.includes(`[${a.node_id}]`))?.trim() ?? '(node id not in last full peek)' };
          rec.click.pageBefore = await cdpPage();
        }
        const t0 = Date.now();
        const r = await callTool(name, a);
        const body = text(r);
        rec.calls.push({ name, args: a, ms: Date.now() - t0, isError: r?.isError === true, len: body.length,
          head: body.split('\n').filter(l => l.startsWith('#') || l.startsWith('Glazyr')).slice(0, 3).join(' | ').slice(0, 300) });
        if (name === 'glazyr_peek' && /total=\d+/.test(body)) rec.lastFullPeek = body;
        if (name === 'glazyr_click') {
          rec.click.response = body.slice(0, 600);
          rec.click.after0 = await cdpPage();
          rec.procsAfterClick = wslProcs();
          await sleep(500);  rec.click.after500 = await cdpPage();
          await sleep(1500); rec.click.after2000 = await cdpPage();
          rec.status = text(await callTool('glazyr_status', {})).slice(0, 900);
        }
        return r;
      }, ctx),
    });
  } catch (e) { rec.error = e.message; }
  delete rec.lastFullPeek;
  rec.formSubmitStatus = ctx.formSubmitStatus ?? null;
  rec.passed = ctx.formSubmitStatus === 'ok';
  if (!rec.passed) failures++;
  appendFileSync(out, JSON.stringify(rec) + '\n');
  console.log(`run ${i}: ${rec.passed ? 'PASS' : 'FAIL'}  click=${rec.click?.nodeId}  after2000=${rec.click?.after2000?.url ?? rec.click?.after2000?.error}`);
}
console.log(`\n${failures}/${runs} failed. Details: ${out}`);
freeEncoder();
