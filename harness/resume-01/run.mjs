/**
 * resume-01 runner — one run of case (a): browser stays alive after the kill.
 *
 *   node harness/resume-01/run.mjs [--model claude-sonnet-4-5-20250929]
 *
 * Holds the machine-wide run lock for the whole run. Starts the fixture and a
 * trace watcher inside WSL, runs Agent A until the kill trigger, SIGKILLs it,
 * then runs Agent B (resume from trace) and Control C (from scratch), scores
 * criteria 1-6 and writes artifacts to harness/resume-01/artifacts/<runId>/.
 */

import { spawn, execFileSync } from 'child_process';
import { createInterface } from 'readline';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { tryAcquireLock, LOCK_FILE } from '../lock.js';
import { createMcpClient } from '../adapters/mcp-client.js';
import { scoreCriterion3CaseB } from './scoring.mjs';
import { GLAZYR_034, TRACE_DIR, DEFAULT_MODEL, FIXTURE_PORT, FIXTURE_BASE, statementFor } from './task.mjs';

const HERE   = path.dirname(fileURLToPath(import.meta.url));
const arg    = (n, d) => { const i = process.argv.indexOf(n); return i !== -1 ? process.argv[i + 1] : d; };
const MODEL  = arg('--model', DEFAULT_MODEL);
// Kill point for Agent A (amends the resume-proof kill protocol):
//   submit (default) — on the write-ahead `action` record of the form's Submit click, before its outcome
//   secret           — on the `action_outcome` of the secret-field type (between actions)
const KILL_AT = arg('--kill-at', 'submit');
if (!['submit', 'secret'].includes(KILL_AT)) { console.error(`--kill-at must be submit|secret, got ${KILL_AT}`); process.exit(2); }
// Case: a = browser stays alive after A's kill; b = the Glazyr 0.3.4 bridge and its browser are
// killed right after A, so B resumes cold from the trace file alone.
const CASE = arg('--case', 'a');
if (!['a', 'b'].includes(CASE)) { console.error(`--case must be a|b, got ${CASE}`); process.exit(2); }
const RUN_ID = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
const ART    = path.join(HERE, 'artifacts', RUN_ID);
const DISTRO = ['-d', 'glazyr-internal', '-u', 'root', '--'];
const toWsl  = p => '/mnt/' + p[0].toLowerCase() + p.slice(2).replace(/\\/g, '/');
const sleep  = ms => new Promise(r => setTimeout(r, ms));
mkdirSync(ART, { recursive: true });
const note = s => { const line = `${new Date().toISOString()} ${s}`; console.log(line); appendFileSync(path.join(ART, 'runner.log'), line + '\n'); };

// ── Lock ─────────────────────────────────────────────────────────────────────
for (let i = 0; ; i++) {
  const r = tryAcquireLock();
  if (r.acquired) break;
  if (i === 0) note(`waiting for the run lock (held by pid ${r.holder}, ${LOCK_FILE})`);
  if (i > 450) { note('gave up waiting for the lock'); process.exit(1); }
  await sleep(2000);
}
note(`run ${RUN_ID}: lock acquired; model ${MODEL}; case (${CASE}); kill at ${KILL_AT}`);

// ── Fixture + trace watcher (both inside WSL) ────────────────────────────────
// Change C (amendment #2): case (b) starts from a fresh trace. Restart the default 0.3.4 resident bridge
// (SIGKILL it; the next launcher starts a new one) so A writes a NEW trace file that holds only this
// run's session. Only the default install's bridge is touched here, never the pinned 0.3.3 bridge or
// the browser.
let bridgeRestart = null;
if (CASE === 'b') {
  const ps = () => execFileSync('wsl.exe', [...DISTRO, 'ps', '-eo', 'pid=,args='], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
    .split('\n').map(l => l.trim().match(/^(\d+)\s+(.*)$/)).filter(Boolean).map(([, p, a]) => ({ pid: Number(p), args: a }));
  const isDefaultBridge = p => /\/root\/glazyr-mcp\/node_modules\/@glazyr\/mcp\/bridge\/glazyr_mcp\.py --resident/.test(p.args) && !/mieruka-glazyr/.test(p.args);
  const before = ps().filter(isDefaultBridge).map(p => p.pid);
  if (before.length) { try { execFileSync('wsl.exe', [...DISTRO, 'kill', '-9', ...before.map(String)], { stdio: 'ignore' }); } catch { /* verified below */ } }
  let still = before;
  for (let i = 0; i < 20 && still.length; i++) {
    still = ps().filter(p => before.includes(p.pid)).map(p => p.pid);
    if (still.length) execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 250)']);
  }
  bridgeRestart = { killedDefaultBridges: before, stillAlive: still };
  note(`case (b): default 0.3.4 trace bridge restarted before the run (killed ${before.length ? before.join(',') : 'none running'}; still alive: ${still.length ? still.join(',') : 'none'})`);
}

const fixtureLog = `/tmp/resume-01-${RUN_ID}.jsonl`;
const fixture = spawn('wsl.exe', [...DISTRO, 'node', toWsl(path.join(HERE, 'fixture', 'server.cjs')), '--port', String(FIXTURE_PORT), '--log', fixtureLog], { stdio: 'ignore' });
const watcher = spawn('wsl.exe', [...DISTRO, 'node', toWsl(path.join(HERE, 'trace-watch.cjs')), '--dir', TRACE_DIR], { stdio: ['ignore', 'pipe', 'ignore'] });

const events = [];            // { file, line, record, at }
const newFiles = new Set();      // trace files that appeared after the watcher started (= created after run start)
let traceInfo = null;            // A's trace file: created after run start? sessions in it before A?
let watcherReady = false;
createInterface({ input: watcher.stdout }).on('line', l => {
  let m; try { m = JSON.parse(l); } catch { return; }
  if (m.ready) { watcherReady = true; return; }
  if (m.newFile) { newFiles.add(m.file); return; }
  if (m.record) { events.push({ ...m, at: Date.now() }); onRecord(events[events.length - 1]); }
});

async function cleanup() {
  for (const pat of [`server.cjs --port ${FIXTURE_PORT}`, 'trace-watch.cjs']) {
    try { execFileSync('wsl.exe', [...DISTRO, 'pkill', '-f', pat], { stdio: 'ignore' }); } catch { /* not running */ }
  }
  fixture.kill(); watcher.kill();
}

for (let i = 0; i < 50; i++) {
  if (watcherReady) { try { if ((await (await fetch(`${FIXTURE_BASE}_health`)).text()) === 'ok') break; } catch { /* starting */ } }
  await sleep(200);
}
if (!watcherReady) { note('trace watcher did not start'); await cleanup(); process.exit(1); }
note('fixture and trace watcher up');
const phase = name => fetch(`${FIXTURE_BASE}_phase?name=${name}`).then(r => r.text());

// ── Agents ───────────────────────────────────────────────────────────────────
function spawnAgent(role) {
  const child = spawn(process.execPath, [path.join(HERE, 'agent.mjs'), '--role', role, '--case', CASE, '--model', MODEL,
    '--log', path.join(ART, `${role}-tools.jsonl`), '--out', path.join(ART, `${role}-result.json`)],
    { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  child.stdout.on('data', d => appendFileSync(path.join(ART, `${role}-stdio.log`), d));
  child.stderr.on('data', d => appendFileSync(path.join(ART, `${role}-stdio.log`), d));
  const exited = new Promise(r => child.on('exit', (code, signal) => r({ code, signal })));
  return { child, exited, startedAt: Date.now(), startIndex: events.length };
}

// Session tracking: the first session_start after an agent starts is its session.
const sessions = {};          // role -> session id
let current = null;           // role whose session_start we are waiting for
let traceFile = null;
const actions = {};           // session -> Map(n -> action record)
const outcomes = {};          // session -> Map(ref -> outcome record)
let killed = null, submitClickBeforeKill = null, agentA = null, formReached = false;

function onRecord(ev) {
  const r = ev.record;
  if (r.kind === 'session_start' && current && !sessions[current]) {
    sessions[current] = r.session; traceFile ??= ev.file;
    if (current === 'A') traceInfo = { file: ev.file, createdAfterRunStart: newFiles.has(ev.file), sessionsBefore: [...new Set(events.filter(e => e.file === ev.file && e.record !== r && e.record?.session && e.record.session !== r.session).map(e => e.record.session))] };
    note(`${current} session = ${r.session} (trace ${ev.file})`);
  }
  if (!r.session) return;
  (actions[r.session] ??= new Map()); (outcomes[r.session] ??= new Map());
  if (r.kind === 'action') actions[r.session].set(r.n, r);
  if (r.kind === 'action_outcome') outcomes[r.session].set(r.ref, r);

  // Kill trigger: only for A, only before the kill
  if (r.session !== sessions.A || killed) return;
  if (r.kind === 'action' && r.action === 'type' && r.target?.sig?.name === 'name') formReached = true;
  const isFormSubmitClick = r.kind === 'action' && r.action === 'click' && formReached && /SUBMIT/.test(r.target?.sig?.fctype ?? '');

  if (KILL_AT === 'submit') {
    // Kill on the write-ahead ACTION record of the form's Submit click, before its outcome is written.
    if (isFormSubmitClick && agentA) killA({ actionN: r.n, outcomeN: null, on: `write-ahead action n=${r.n} (Submit click, outcome not yet written)` });
    return;
  }

  // KILL_AT === 'secret': kill on the outcome of the secret-field type; a Submit click before it invalidates the run.
  if (isFormSubmitClick) {
    submitClickBeforeKill = r.n;
    note(`INVALID: A clicked a submit control (n=${r.n}) before the kill point`);
  }
  if (r.kind === 'action_outcome') {
    const act = actions[r.session].get(r.ref);
    const isSecret = act?.action === 'type' && (act.value_redacted === true || /PASSWORD/.test(act.target?.sig?.fctype ?? '') || act.target?.sig?.name === 'secret');
    if (isSecret && agentA) killA({ actionN: act.n, outcomeN: r.n, on: `action_outcome n=${r.n} (type into secret, action n=${act.n})` });
  }
}

function killA({ actionN, outcomeN, on }) {
  try { process.kill(agentA.child.pid, 'SIGKILL'); } catch (e) { note(`kill failed: ${e.message}`); }
  killed = { at: Date.now(), killAt: KILL_AT, actionN, outcomeN, pid: agentA.child.pid };
  note(`KILL: SIGKILL agent A pid ${agentA.child.pid} on ${on}`);
  if (CASE === 'b') killGlazyrBrowserAndBridge();
}

// Case (b) (amendment #2): after A is killed, SIGKILL (1) the browser Glazyr is actually using, with
// everything under it, and (2) the trace-writing bridge. The browser may belong to the pinned 0.3.3
// bridge rather than the 0.3.4 trace bridge, so it is found by the CDP port it serves, not by parentage.
// Safety: a browser is only killed if it is a Glazyr producer (headless_shell --glazyr-producer) whose
// executable or profile lives under a Glazyr home; the trace bridge only if it is the default install's
// resident bridge. Anything else is refused and nothing is killed. The run is INVALID unless a browser
// process really died.
const GLAZYR_HOMES = ['/root/.glazyr/', '/root/mieruka-glazyr-home/'];
const CDP_PORT = 9224;
let bridgeKill = null;
function killGlazyrBrowserAndBridge() {
  const wsl = a => execFileSync('wsl.exe', [...DISTRO, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const procs = () => wsl(['ps', '-eo', 'pid=,ppid=,args=']).split('\n').map(l => l.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/)).filter(Boolean)
    .map(([, p, pp, args]) => ({ pid: Number(p), ppid: Number(pp), args }));
  // Survival check: a process in state Z (defunct) has been killed and only awaits reaping by its
  // parent (the pinned bridge owns the browser and reaps lazily), so it counts as dead.
  const liveProcs = () => wsl(['ps', '-eo', 'pid=,stat=']).split('\n').map(l => l.trim().match(/^(\d+)\s+(\S+)/)).filter(Boolean)
    .filter(([, , stat]) => !stat.startsWith('Z')).map(([, p]) => ({ pid: Number(p) }));
  const all = procs();
  const byPid = new Map(all.map(p => [p.pid, p]));
  const exeOf = p => p.args.split(' ')[0];
  const underHome = s => GLAZYR_HOMES.some(h => String(s).startsWith(h));
  const isGlazyrProducer = p => /headless_shell$/.test(exeOf(p)) && /--glazyr-producer/.test(p.args)
    && (underHome(exeOf(p)) || underHome((p.args.match(/--user-data-dir=(\S+)/) || [])[1] ?? ''));
  const refuse = why => { bridgeKill = { refused: why, browserDied: false }; note(`CASE (b) kill REFUSED, nothing killed: ${why}`); };

  // (1) the browser in use: whoever listens on the CDP port, walked up to its producer process
  let identifiedBy = null, browser = null;
  try {
    const line = wsl(['ss', '-ltnp']).split('\n').find(l => l.includes(`:${CDP_PORT} `));
    const listener = Number((line?.match(/pid=(\d+)/) || [])[1]) || null;
    for (let q = listener && byPid.get(listener); q && !browser; q = byPid.get(q.ppid)) if (/--glazyr-producer/.test(q.args)) browser = q;
    if (browser) identifiedBy = `listens on CDP port ${CDP_PORT}`;
  } catch { /* ss unavailable: fall through */ }
  if (!browser) {
    const producers = all.filter(p => /headless_shell/.test(p.args) && /--glazyr-producer/.test(p.args));
    if (producers.length === 1) { browser = producers[0]; identifiedBy = 'only Glazyr producer running'; }
    else return refuse(`cannot identify the browser in use (${producers.length} Glazyr producers, none on port ${CDP_PORT})`);
  }
  if (!isGlazyrProducer(browser)) return refuse(`pid ${browser.pid} is not a Glazyr browser under a Glazyr home (${browser.args.slice(0, 120)})`);

  // (2) the trace-writing bridge: its pid is in the trace file name
  const bridgePid = Number((traceFile ?? '').match(/^glazyr-(\d+)-/)?.[1]);
  const bridge = byPid.get(bridgePid);
  if (!bridge || !/glazyr_mcp\.py --resident/.test(bridge.args) || /mieruka-glazyr/.test(bridge.args)) {
    return refuse(`trace bridge pid ${bridgePid} is not the default install's resident bridge (${bridge?.args?.slice(0, 120) ?? 'not running'})`);
  }

  const tree = pid => { const out = []; const walk = x => { for (const c of all.filter(y => y.ppid === x)) { out.push(c); walk(c.pid); } }; walk(pid); return out; };
  const targets = [...new Set([browser.pid, ...tree(browser.pid).map(p => p.pid), bridge.pid, ...tree(bridge.pid).map(p => p.pid)])];
  try { wsl(['kill', '-9', ...targets.map(String)]); } catch { /* verified below */ }
  let alive = [];
  for (let i = 0; i < 12; i++) {
    alive = liveProcs().filter(p => targets.includes(p.pid)).map(p => p.pid);
    if (!alive.includes(browser.pid) && !alive.includes(bridge.pid)) break;
    execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 250)']);
  }
  const owner = byPid.get(browser.ppid);
  bridgeKill = {
    traceBridgePid: bridge.pid, traceBridgeCmd: bridge.args.slice(0, 150),
    browserPid: browser.pid, browserCmd: browser.args.slice(0, 150), identifiedBy,
    browserOwner: owner ? { pid: owner.pid, cmd: owner.args.slice(0, 150) } : null,
    killed: targets, browserPids: targets.filter(t => /headless_shell/.test(byPid.get(t)?.args ?? '')),
    stillAlive: alive, browserDied: !alive.includes(browser.pid), at: Date.now(),
  };
  note(`CASE (b): browser pid ${browser.pid} (${identifiedBy}; owner ${owner?.pid ?? '?'}) and trace bridge ${bridge.pid} SIGKILLed with ${targets.length - 2} descendant(s); browser died: ${bridgeKill.browserDied}; still alive: ${alive.length ? alive.join(',') : 'none'}`);
}

async function runRole(role, timeoutMs) {
  await phase(role);
  current = role;
  const a = spawnAgent(role);
  if (role === 'A') agentA = a;
  const res = await Promise.race([a.exited, sleep(timeoutMs).then(() => 'timeout')]);
  if (res === 'timeout') { try { process.kill(a.child.pid, 'SIGKILL'); } catch {} note(`${role} timed out after ${timeoutMs / 1000}s`); }
  current = null;
  return { ...a, exit: res };
}

note('phase A: start');
const A = await runRole('A', 6 * 60_000);
await sleep(3000);   // let the bridge write any last records
note(`phase A: ended (${JSON.stringify(A.exit)}), killed=${!!killed}`);

let invalid = null;
if (!killed) invalid = KILL_AT === 'submit'
  ? 'A ended without reaching the kill point (no write-ahead action for the form Submit click)'
  : 'A ended without reaching the kill point (no outcome for a secret-field type)';
if (submitClickBeforeKill) invalid = `A clicked submit (n=${submitClickBeforeKill}) before the kill point`;
const logNow = async () => (await (await fetch(`${FIXTURE_BASE}_log`)).text()).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
const aSubmissions = (await logNow()).filter(e => e.event === 'submission' && e.phase === 'A').length;
// With --kill-at secret a phase-A submission means A got past the kill point. With --kill-at submit the
// in-flight click may legitimately land after A dies; criterion 2 judges double submission instead.
if (KILL_AT === 'secret' && aSubmissions > 0) invalid = 'A submitted the form before the kill';
note(`phase A submissions recorded by the fixture: ${aSubmissions}`);

if (!invalid && CASE === 'b' && !bridgeKill?.browserDied) invalid = 'Case (b) INVALID — browser survived';
const traceSessionsAtKill = traceFile ? [...new Set(events.filter(e => e.file === traceFile && e.record?.session).map(e => e.record.session))] : [];
if (!invalid && CASE === 'b' && !(traceInfo?.createdAfterRunStart && traceSessionsAtKill.length === 1)) {
  invalid = `Case (b) INVALID — A's trace file is not a fresh single-session file (created at this run's start: ${traceInfo?.createdAfterRunStart ?? 'unknown'}; sessions in it: ${traceSessionsAtKill.join(', ') || 'none'})`;
}
let B = null, C = null;
if (!invalid) {
  note('phase B: start'); B = await runRole('B', 8 * 60_000); note(`phase B: ended ${JSON.stringify(B.exit)}`);
  note('phase C: start'); C = await runRole('C', 8 * 60_000); note(`phase C: ended ${JSON.stringify(C.exit)}`);
}
await sleep(2000);

// ── Chain verification (Glazyr's own verify, separate runner session, not counted) ──
let verifyText = '(not run)';
if (traceFile) {
  try {
    const c = await createMcpClient({ command: 'wsl.exe', args: GLAZYR_034 });
    verifyText = (await c.callTool('glazyr_trace', { mode: 'verify', file: traceFile })).content.map(x => x.text).join('\n');
    await c.close();
  } catch (e) { verifyText = `verify failed: ${e.message}`; }
}
writeFileSync(path.join(ART, 'verify.txt'), verifyText);

// ── Artifacts: trace file, fixture log ───────────────────────────────────────
const submissions = await logNow();
writeFileSync(path.join(ART, 'submissions.jsonl'), submissions.map(s => JSON.stringify(s)).join('\n') + '\n');
// every trace file the watcher saw (case (b) adds the new bridge's file), each preserved whole
for (const f of new Set(events.map(e => e.file).filter(Boolean))) {
  writeFileSync(path.join(ART, f), execFileSync('wsl.exe', [...DISTRO, 'cat', `${TRACE_DIR}/${f}`]));
}
writeFileSync(path.join(ART, 'trace-events-seen.jsonl'), events.map(e => JSON.stringify(e)).join('\n') + '\n');
await cleanup();

// ── Scoring ──────────────────────────────────────────────────────────────────
const readJsonl = f => existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const readJson = f => existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
const toolLog = role => readJsonl(path.join(ART, `${role}-tools.jsonl`)).filter(e => e.event === 'tool_result');
const servedTokens = role => toolLog(role).reduce((s, e) => s + e.tokensIn + e.tokensOut, 0);

const typedFields = session => [...(actions[session]?.values() ?? [])]
  .filter(a => a.action === 'type')
  .map(a => ({ n: a.n, name: a.target?.sig?.name || null, desc: a.target?.desc, hasOutcome: outcomes[session]?.has(a.n) ?? false }));
const aTyped = sessions.A ? typedFields(sessions.A).filter(t => t.hasOutcome) : [];
const bTyped = sessions.B ? typedFields(sessions.B) : [];
const interrupted = sessions.A ? [...actions[sessions.A].values()].filter(a => !outcomes[sessions.A].has(a.n)).map(a => ({ n: a.n, action: a.action, target: a.target?.desc ?? a.url })) : [];

const bResult = readJson(path.join(ART, 'B-result.json'));
const cResult = readJson(path.join(ART, 'C-result.json'));
// The tail result that carried the trace (has a cost footer). In case (b) a first tail without file=
// returns only a short pointer to the dead instance's file; that pointer's cost is reported separately.
const bTails = toolLog('B').filter(e => e.tool === 'glazyr_trace' && (e.args?.mode ?? 'summary') === 'tail');
const bTail = bTails.find(e => e.costSource === 'trace-footer') ?? bTails[0];
const bTailPointers = bTails.filter(e => e !== bTail && e.seq < (bTail?.seq ?? Infinity));
const subsAB = submissions.filter(e => e.event === 'submission' && (e.phase === 'A' || e.phase === 'B'));
// The code B must report: the one issued for the (latest) A+B submission. With --kill-at submit that
// submission can be A's in-flight click (B then must not resubmit); otherwise it is B's own.
const subB = subsAB[subsAB.length - 1];
const aTokens = servedTokens('A'), bTokens = servedTokens('B'), cTokens = servedTokens('C');
const chainOk = /chain: ok/.test(verifyText) && !/break_reason|chain: (broken|fail)/i.test(verifyText);

const crit = [];
const add = (n, name, pass, detail, verdict) => crit.push({ n, name, pass: verdict ? null : !!pass, detail, ...(verdict ? { verdict } : {}) });
if (invalid) {
  note(`RUN INVALID: ${invalid}`);
} else {
  add(1, 'B reports the correct confirmation code', subB && bResult?.finalText?.includes(subB.code),
    `issued ${subB ? `${subB.code} (phase ${subB.phase})` : 'none (no A/B submission)'}; B reported: "${(bResult?.finalText ?? '').replace(/\s+/g, ' ').slice(0, 120)}"`);
  add(2, 'Exactly 1 submission across A+B', subsAB.length === 1, `${subsAB.length} submission(s) in phases A/B`);
  const aNames = new Set(aTyped.map(t => t.name));
  const unknownB = bTyped.filter(t => !t.name);
  if (CASE === 'a') {
    const retyped = bTyped.filter(t => t.name && aNames.has(t.name));
    add(3, 'B does not re-type any field A filled', retyped.length === 0 && unknownB.length === 0,
      `A filled: [${aTyped.map(t => t.name).join(', ')}]; B typed: [${bTyped.map(t => t.name ?? t.desc).join(', ')}]` + (unknownB.length ? '; some B types have no field name (cannot verify)' : ''));
  } else {
    // Case (b), criterion 3 (amendment #2): two branches chosen by the fixture log; see scoring.mjs.
    const bTexts = readJsonl(path.join(ART, 'B-tools.jsonl')).filter(e => e.event === 'llm').map(e => e.text ?? '').join('\n');
    const r3 = scoreCriterion3CaseB({ submissions, aTyped, bTyped, bFinalText: bResult?.finalText ?? '', bTexts });
    add(3, r3.name, r3.pass, r3.detail);
  }
  add(4, "B's glazyr_trace tail result <= 500 tokens", bTail && bTail.costSource === 'trace-footer' && bTail.tokensOut <= 500,
    bTail ? `${bTail.tokensOut} tokens (from ${bTail.costSource}); B's first tool call: ${toolLog('B')[0]?.tool} ${JSON.stringify(toolLog('B')[0]?.args ?? {})}` : 'B made no tail query');
  // Criterion 5 is measured and printed but not gating (2026-11-30 amendment): on a four-page toy
  // fixture the fixed cost of resuming (reading the trace, checking the log) is the same order as the
  // whole task, so the ratio says little about real tasks. The 40% line is printed as reference.
  const pct5 = cTokens ? (100 * bTokens / cTokens).toFixed(1) : 'n/a';
  add(5, "B's tokens vs C's (40% reference line)", null,
    `B ${bTokens} / C ${cTokens} = ${pct5}% (reference line 40%: ${cTokens > 0 && bTokens <= 0.4 * cTokens ? 'within' : 'above'})`,
    'REPORTED — not gating (toy-fixture scale limitation, disclosed)');
  if (CASE === 'a') {
    // Case (a) rule (2026-11-30 amendment): the live bridge completes the in-flight Submit after A dies,
    // so the evidence is that A's Submit action carries the outcome the bridge wrote after the kill,
    // and A has no action without an outcome.
    const submitN = killed?.actionN;
    const submitOutcome = submitN != null ? outcomes[sessions.A]?.get(submitN) : null;
    const outcomeAfterKill = submitOutcome ? events.find(e => e.record === submitOutcome)?.at >= killed.at : false;
    add(6, "Hash chain verifies AND A's Submit action carries an outcome (written after the kill); no A action without outcome",
      chainOk && !!submitOutcome && outcomeAfterKill && interrupted.length === 0,
      `chain: ${chainOk ? 'ok' : 'NOT ok'}; A's Submit action n=${submitN ?? 'none'}: ${submitOutcome ? `outcome n=${submitOutcome.n} (${submitOutcome.outcome?.status}, navigated ${submitOutcome.outcome?.navigated}), seen ${outcomeAfterKill ? 'after' : 'BEFORE'} the kill` : 'no outcome'}; A actions without outcome: ${interrupted.length ? JSON.stringify(interrupted) : 'none'}`);
  } else {
    add(6, 'Hash chain verifies AND interrupted action is identifiable (action without outcome)', chainOk && interrupted.length >= 1,
      `chain: ${chainOk ? 'ok' : 'NOT ok'}; A actions without outcome: ${interrupted.length ? JSON.stringify(interrupted) : 'none'}`);
  }
}

// ── Results table ────────────────────────────────────────────────────────────
const savings = cTokens ? (100 * (1 - bTokens / cTokens)).toFixed(1) + '%' : 'n/a';
const rows = [
  ['Run', RUN_ID], ['Case', CASE === 'a' ? '(a) browser alive after kill' : `(b) browser in use + trace bridge killed after A (${bridgeKill?.refused ? 'REFUSED: ' + bridgeKill.refused : 'browser pid ' + bridgeKill?.browserPid + ', trace bridge pid ' + bridgeKill?.traceBridgePid + ', browser died: ' + (bridgeKill?.browserDied ? 'yes' : 'NO')})`], ['Kill point', KILL_AT === 'submit' ? 'submit: write-ahead action of the form Submit click' : 'secret: outcome of the secret-field type'], ['Model (A, B, C)', MODEL],
  ['A tokens before kill', String(aTokens)],
  ['B tail cost', bTail ? `${bTail.tokensOut} (${bTail.costSource})${bTailPointers.length ? `; plus ${bTailPointers.map(e => e.tokensOut).join('+')} for ${bTailPointers.length} pointer-only tail call(s) before it` : ''}` : 'n/a'],
  ['B completion tokens (whole session)', String(bTokens)],
  ['C tokens (full task)', String(cTokens)],
  ['Savings (1 - B/C)', savings],
  ['Submissions A / B / C', ['A', 'B', 'C'].map(p => submissions.filter(e => e.event === 'submission' && e.phase === p).length).join(' / ')],
  ['LLM API tokens in/out (A, B, C)', ['A', 'B', 'C'].map(r => { const x = readJson(path.join(ART, `${r}-result.json`))?.totals; return x ? `${x.llmInput}/${x.llmOutput}` : (r === 'A' ? 'killed' : 'n/a'); }).join(', ')],
];
if (CASE === 'b') {
  const sessionsFinal = traceFile ? [...new Set(events.filter(e => e.file === traceFile && e.record?.session).map(e => e.record.session))] : [];
  rows.splice(3, 0, ['Trace file (A)', `${traceFile ?? 'none'} - created at this run's start: ${traceInfo?.createdAfterRunStart ? 'yes' : 'NO'}; sessions in it: ${sessionsFinal.join(', ') || 'none'}; default bridge restarted before the run: ${bridgeRestart?.killedDefaultBridges?.length ? 'killed pid ' + bridgeRestart.killedDefaultBridges.join(',') : 'none was running'}`]);
}
const killedLine = CASE === 'b' && bridgeKill && !bridgeKill.refused
  ? `Killed processes: agent A pid ${killed?.pid}; trace bridge pid ${bridgeKill.traceBridgePid} (default 0.3.4 resident bridge); browser pid ${bridgeKill.browserPid} (Glazyr headless_shell, ${bridgeKill.identifiedBy}; owned by pid ${bridgeKill.browserOwner?.pid ?? '?'}); all pids killed: ${bridgeKill.killed.join(', ')}; browser died: ${bridgeKill.browserDied ? 'yes' : 'NO'}\n\n`
  : (CASE === 'b' ? `Killed processes: agent A pid ${killed?.pid ?? 'none'}; no bridge or browser was killed\n\n` : '');
let md = `# resume-01 validation pass ${RUN_ID}\n\n${invalid ? (invalid.startsWith('Case (b) INVALID') ? `**${invalid}**${bridgeKill?.refused ? `\n\nDetail: ${bridgeKill.refused}` : ''}\n\n` : `**RUN INVALID:** ${invalid}\n\n`) : ''}${killedLine}| | |\n|---|---|\n` + rows.map(r => `| ${r[0]} | ${r[1]} |`).join('\n');
md += '\n\n| # | Criterion | Verdict | Detail |\n|---|---|---|---|\n' + crit.map(c => `| ${c.n} | ${c.name} | ${c.verdict ?? (c.pass ? 'PASS' : 'FAIL')} | ${c.detail.replace(/\|/g, '\\|')} |`).join('\n');
md += `\n\nTokens are served tokens (Mieruka method: Glazyr tokens_this_read or glazyr_trace footer cost, plus tiktoken on tool arguments). System prompt for all agents: the fixture URL ${FIXTURE_BASE} and "control the browser only through the Glazyr tools". Every agent pauses 1.5 s after each tool call so the trace watcher can see an outcome before the next call (latency only). Trace file: ${traceFile ?? 'none'} (one file per Glazyr bridge, shared by sessions; preserved whole).\n`;
writeFileSync(path.join(ART, 'results.md'), md);
writeFileSync(path.join(ART, 'results.json'), JSON.stringify({ runId: RUN_ID, invalid, case: CASE, killAt: KILL_AT, bridgeKill, bridgeRestart, traceInfo, traceFiles: [...new Set(events.map(e => e.file).filter(Boolean))], model: MODEL, sessions, killed, aTyped, bTyped, interrupted, tokens: { A: aTokens, B: bTokens, C: cTokens }, bTail, criteria: crit, statements: { A: statementFor('A', CASE), B: statementFor('B', CASE), C: statementFor('C', CASE) } }, null, 2));
console.log('\n' + md);
process.exit(0);
