/**
 * soak.mjs — unattended loop that runs S1 and S2 repeatedly to catch the
 * intermittent Glazyr failure with full diagnostics. Diagnostics only: it
 * never changes baselines or the dashboard fixture.
 *
 *   node harness/diagnostics/soak.mjs [--runs 300] [--scenarios s1,s2]
 *        [--stacks glazyr|all] [--gap-ms 15000] [--log-root <dir>]
 *
 * Normally started detached by harness/diagnostics/start-soak.ps1.
 *
 * Control (files in the log root, default %LOCALAPPDATA%\mieruka-soak):
 *   PAUSE  present -> finish the current run, then idle until it is removed.
 *          Create it before filming; wait for status "paused".
 *   STOP   present -> finish the current run, then exit.
 * It also waits whenever another run holds the machine-wide lock (harness/lock.js),
 * and a run refused by the lock is retried, not counted.
 *
 * Output, per session (<log root>\<timestamp>\):
 *   runs.jsonl    one line per run: scenario, runId, exit code, and per stack
 *                 success, tokens, verifier reason, every action (tool, tokens,
 *                 ms, isError, first 200 chars of the response) and, for
 *                 Glazyr, glazyr_status + browser page targets
 *   failures\     full result files of every run with a failing stack
 *   summary.json  pass/fail counts per scenario and stack (rewritten after each run)
 *   soak.log      harness stdout/stderr
 *   status.txt    current state (also mirrored to <log root>\current-status.txt)
 */

import { spawnSync } from 'child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { lockHolder } from '../lock.js';

const arg = (name, dflt) => { const i = process.argv.indexOf(name); return i !== -1 ? process.argv[i + 1] : dflt; };
const RUNS      = Number(arg('--runs', 300));
const SCENARIOS = arg('--scenarios', 's1,s2').split(',');
const STACKS    = arg('--stacks', 'glazyr');
const GAP_MS    = Number(arg('--gap-ms', 15000));
const ROOT      = path.resolve(arg('--log-root', path.join(process.env.LOCALAPPDATA ?? process.env.TEMP ?? '.', 'mieruka-soak')));
const stamp     = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
const DIR       = path.join(ROOT, stamp);
const FAILDIR   = path.join(DIR, 'failures');
const RESULTS   = path.resolve('harness/results');
mkdirSync(FAILDIR, { recursive: true });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const stopRequested = () => existsSync(path.join(ROOT, 'STOP'));
const pauseRequested = () => existsSync(path.join(ROOT, 'PAUSE'));
function status(text) {
  const line = `${new Date().toISOString()} ${text}\n`;
  writeFileSync(path.join(DIR, 'status.txt'), line);
  writeFileSync(path.join(ROOT, 'current-status.txt'), `${line}session: ${DIR}\npid: ${process.pid}\n`);
}

const summary = { session: DIR, started: new Date().toISOString(), cwd: process.cwd(), runsPlanned: RUNS, scenarios: SCENARIOS, stacks: STACKS, done: 0, byScenario: {} };
const stackNames = STACKS === 'all' ? ['glazyr', 'playwright', 'cdp'] : STACKS.split(',');

/** Wait until neither PAUSE nor another run's lock is in the way. Returns false if STOP. */
async function waitUntilClear() {
  for (;;) {
    if (stopRequested()) return false;
    if (pauseRequested()) { status('paused (PAUSE file present)'); await sleep(10_000); continue; }
    const holder = lockHolder();
    if (holder) { status(`waiting: another run holds the lock (pid ${holder})`); await sleep(10_000); continue; }
    return true;
  }
}

status(`started: ${RUNS} runs of ${SCENARIOS.join(',')} on ${STACKS}`);
let i = 0;
while (i < RUNS) {
  if (!(await waitUntilClear())) { status('stopped (STOP file present)'); break; }
  const scenario = SCENARIOS[i % SCENARIOS.length];
  status(`running ${i + 1}/${RUNS}: ${scenario}`);

  const t0 = Date.now();
  const args = ['harness/index.js', '--scenario', scenario, ...(STACKS === 'all' ? [] : ['--stacks', STACKS])];
  const r = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 10 * 60_000 });
  appendFileSync(path.join(DIR, 'soak.log'), `\n=== run ${i + 1} ${scenario} ${new Date().toISOString()} exit=${r.status}\n${r.stdout ?? ''}${r.stderr ?? ''}`);

  if (/Another benchmark run is in progress/.test(r.stderr ?? '')) {   // lost a race for the lock: retry, don't count
    status('lost a race for the lock; retrying');
    await sleep(10_000);
    continue;
  }
  i++;

  const runId = ((r.stdout ?? '').match(/RUN_ID=(\S+)/) || [])[1] ?? null;
  const rec = { run: i, scenario, runId, at: new Date(t0).toISOString(), wallMs: Date.now() - t0, exitCode: r.status, signal: r.signal ?? null, stacks: {} };
  let anyFail = !runId || r.status !== 0;
  for (const st of stackNames) {
    const f = runId && path.join(RESULTS, `${runId}-${st}.json`);
    if (!f || !existsSync(f)) { rec.stacks[st] = { missing: true }; anyFail = true; continue; }
    const j = JSON.parse(readFileSync(f, 'utf8'));
    rec.stacks[st] = {
      success: j.success, tokensTotal: j.tokensTotal, latencyMs: j.latencyMs, reason: j._verifyReason,
      actions: j.actions.map(a => ({ seq: a.seq, tool: a.tool, tokensOut: a.tokensOut, ms: a.durationMs, isError: a.isError, head: a.head })),
      ...(j._glazyrDiag ? { glazyrDiag: j._glazyrDiag } : {}),
    };
    if (!j.success) { anyFail = true; }
  }
  if (anyFail && runId) for (const st of stackNames) {
    const f = path.join(RESULTS, `${runId}-${st}.json`);
    if (existsSync(f)) copyFileSync(f, path.join(FAILDIR, path.basename(f)));
  }
  appendFileSync(path.join(DIR, 'runs.jsonl'), JSON.stringify(rec) + '\n');

  const s = (summary.byScenario[scenario] ??= {});
  for (const st of stackNames) {
    const c = (s[st] ??= { pass: 0, fail: 0 });
    rec.stacks[st]?.success ? c.pass++ : c.fail++;
  }
  summary.done = i;
  summary.updated = new Date().toISOString();
  writeFileSync(path.join(DIR, 'summary.json'), JSON.stringify(summary, null, 2));

  if (i < RUNS) { status(`idle ${GAP_MS} ms after run ${i}/${RUNS}`); await sleep(GAP_MS); }
}
if (i >= RUNS) status(`finished: ${i}/${RUNS} runs`);
