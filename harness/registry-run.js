/**
 * registry-run.js — one registry run (one stack, one scenario) in its own process.
 *
 *   node harness/registry-run.js --stack <id> --scenario s1|s4 [--model <m>] [--engine verbs|legacy]
 *        [--receipt <uuid>] [--out <file.json>] [--stacks-file <file>] [--timeout-ms N] [--wait-lock-ms N]
 *
 * Engines
 *   verbs   the registry engine: the stack's toolMap translates the six verbs (default for user stacks)
 *   legacy  the existing harness/index.js, untouched (default for built-in presets, so the
 *           existing benchmark does not move)
 *
 * A dead, slow or hostile endpoint fails THIS run only: the failure is recorded as a
 * receipt with success=false and the reason in the output file. A wall-clock watchdog
 * (MIERUKA_RUN_TIMEOUT_MS, default 300000) bounds every run; the dashboard server also
 * kills this process if it overruns.
 *
 * Output file: { ok, receiptId, runId, stackId, scenarioId, model, engine, startedAt,
 *                finishedAt, results[], receipt, error? }
 */

import { spawnSync } from 'child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { v4 as uuidv4 } from 'uuid';
import { createCounter, freeEncoder } from './counter.js';
import { verify } from './verifier.js';
import { tryAcquireLock, LOCK_FILE } from './lock.js';
import { loadConfig, loadResults } from './reporter.js';
import { connectStack } from './registry/connect.js';
import { createVerbSession } from './registry/verbs.js';
import { getStack, STACKS_FILE } from './registry/store.js';
import { VERB_SCENARIOS, scenarioProblem } from './registry/scenarios.js';
import { computeReceiptFor } from './registry/receipt.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RESULTS_DIR = path.join(ROOT, 'harness', 'results');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** A built-in adapter stamps its perception format on its result; carry it onto that stack's receipt entry. */
export function stampPerceptionFormat(receipt, result) {
  if (!result?.perceptionFormat) return receipt;
  for (const s of receipt.stacks ?? []) if (s.stack === result.stack) s.perceptionFormat = result.perceptionFormat;
  return receipt;
}

/** Which engine runs this stack: explicit request, else legacy for built-ins and verbs for user stacks. */
export function chooseEngine(stack, requested) {
  if (stack.engine === 'adapter') {
    return requested && requested !== 'adapter' ? { error: `stack "${stack.id}" runs through its own adapter (engine "adapter"); engine "${requested}" does not apply` } : { engine: 'adapter' };
  }
  if (requested && !['verbs', 'legacy'].includes(requested)) return { error: `unknown engine "${requested}" (verbs or legacy)` };
  const engine = requested ?? (stack.builtin ? 'legacy' : 'verbs');
  if (engine === 'legacy' && !stack.builtin) return { error: `stack "${stack.id}" is a user stack; the legacy engine only runs the built-in stacks` };
  if (engine === 'verbs' && (stack.engine === 'legacy' || stack.transport === 'builtin')) return { error: `stack "${stack.id}" is a built-in driver, not an MCP server; it can only run on the legacy engine` };
  return { engine };
}

async function main() {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i !== -1 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : d; };
  const config = loadConfig();
  const stackId = arg('--stack');
  const scenarioId = arg('--scenario');
  const model = arg('--model', config.defaultModel);
  const receiptId = arg('--receipt', uuidv4());
  const outFile = arg('--out');
  const timeoutMs = Number(arg('--timeout-ms', process.env.MIERUKA_RUN_TIMEOUT_MS ?? 300_000));
  const waitLockMs = Number(arg('--wait-lock-ms', 120_000));
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  let live = null;     // { stack, counter, ctx } so the watchdog can report a partial run

  const writeOut = rec => {
    const doc = { receiptId, stackId, scenarioId, model, startedAt, finishedAt: new Date().toISOString(), ...rec };
    if (outFile) { mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true }); writeFileSync(outFile, JSON.stringify(doc, null, 2)); }
    return doc;
  };
  const refuse = (message, code = 2) => { console.error(`registry-run: ${message}`); writeOut({ ok: false, error: message, results: [], receipt: null }); process.exit(code); };

  if (!stackId || !scenarioId) refuse('usage: node harness/registry-run.js --stack <id> --scenario <id> [--model m] [--engine verbs|legacy] [--out file]');
  const stack = getStack(stackId, { file: arg('--stacks-file', STACKS_FILE) });
  if (!stack) refuse(`unknown stack "${stackId}"`);
  const chosen = chooseEngine(stack, arg('--engine'));
  if (chosen.error) refuse(chosen.error);
  const { engine } = chosen;
  if (engine === 'verbs' || engine === 'adapter') { const why = scenarioProblem(scenarioId); if (why) refuse(why); }
  if (engine === 'legacy' && !['s1', 's2', 's3', 's4'].includes(scenarioId)) refuse(`unknown scenario "${scenarioId}"`);

  const finish = (result, extra = {}, { persist = true } = {}) => {
    const receipt = computeReceiptFor([result], config);
    stampPerceptionFormat(receipt, result);
    if (persist) {   // the legacy harness already wrote its own result file; do not touch it
      mkdirSync(RESULTS_DIR, { recursive: true });
      writeFileSync(path.join(RESULTS_DIR, `${result.runId}-${result.stack}.json`), JSON.stringify(result, null, 2));
    }
    console.log(`RUN_ID=${result.runId}`);
    console.log(`  [${result.stack}] done — tokens:${result.tokensTotal} success:${result.success} latency:${result.latencyMs}ms — ${result._verifyReason}`);
    writeOut({ ok: true, runId: result.runId, engine, results: [result], receipt, ...extra });
    freeEncoder();
    process.exit(0);
  };

  // ── legacy engine: the untouched harness, one stack ──────────────────────────
  if (engine === 'legacy') {
    const r = spawnSync(process.execPath, ['harness/index.js', '--scenario', scenarioId, '--stacks', stackId, '--model', model], { cwd: ROOT, encoding: 'utf8', timeout: timeoutMs });
    const id = (r.stdout?.match(/RUN_ID=(\S+)/) ?? [])[1];
    if (!id) refuse(`the built-in run did not start: ${(r.stderr || r.stdout || `exit ${r.status}${r.error ? ` (${r.error.message})` : ''}`).toString().trim().slice(0, 300)}`, 3);
    const result = loadResults(id).find(x => x.stack === stackId);
    if (!result) refuse(`the built-in run ${id} produced no result for "${stackId}"`, 3);
    return finish(result, {}, { persist: false });
  }

  // ── verbs engine ─────────────────────────────────────────────────────────────
  const watchdog = setTimeout(() => {
    const err = new Error(`timed out after ${timeoutMs} ms`);
    if (live) return finish(buildResult(live, err));
    refuse(err.message, 3);
  }, timeoutMs);
  watchdog.unref?.();

  for (let waited = 0; ; waited += 2000) {
    const lock = tryAcquireLock();
    if (lock.acquired) break;
    if (waited >= waitLockMs) refuse(`another benchmark run held the run lock (pid ${lock.holder}, ${LOCK_FILE}) for ${waitLockMs} ms`, 3);
    await sleep(2000);
  }

  const counter = createCounter();
  const ctx = {};
  live = { stack, counter, ctx };
  let client = null;
  let error = null;
  const clientStartMs = Date.now();
  live.startMs = clientStartMs;
  try {
    if (engine === 'adapter') {
      // Built-in adapter (AX tree): same six-verb scenario script, its own connection to the browser.
      if (stack.adapter !== 'axtree') throw new Error(`unknown adapter "${stack.adapter}"`);
      const { runAxtreeSession, FORMAT_VERSION } = await import('./adapters/axtree.js');
      live.perceptionFormat = `axtree/${FORMAT_VERSION}`;
      await runAxtreeSession({ counter, run: session => VERB_SCENARIOS[scenarioId].run(session, ctx) });
    } else {
      client = await connectStack(stack);
      const session = createVerbSession({ stack, client, counter });
      await VERB_SCENARIOS[scenarioId].run(session, ctx);
    }
  } catch (e) {
    error = e;
  } finally {
    await client?.close?.();
  }
  clearTimeout(watchdog);
  finish(buildResult(live, error));

  function buildResult(l, err) {
    const { tokensIn, tokensOut, tokensTotal } = l.counter.getTotals();
    const result = {
      runId: receiptId,
      stack: l.stack.id,
      tokensIn, tokensOut, tokensTotal,
      actions: l.counter.getActions(),
      success: false,
      latencyMs: Date.now() - l.startMs,
      scenarioId,
      startedAt,
      model,
      _scenarioContext: l.ctx,
      ...(l.perceptionFormat ? { perceptionFormat: l.perceptionFormat } : {}),
    };
    if (err) {
      result._verifyReason = `run failed: ${err.message}`;
      result._error = err.message;
    } else {
      result._verifyReason = verify(result, l.ctx).reason;
    }
    return result;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(e => { console.error('registry-run crashed:', e); process.exit(1); });
}
