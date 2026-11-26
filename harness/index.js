/**
 * harness/index.js — Mieruka benchmark orchestrator.
 *
 * Runs one scenario through all three adapters, records AdapterResult files,
 * and optionally runs a regression check against stored baselines.
 *
 * Usage:
 *   node harness/index.js --scenario <id> [--model <model>] [--parallel]
 *   node harness/index.js --scenario s1 --regression-check
 *   node harness/index.js --scenario s1 --update-baseline
 *
 * Flags:
 *   --scenario <id>       Scenario to run: s1 | s2 | s3 | s4
 *   --model <name>        Model key from harness/config.json (default: config.defaultModel)
 *   --parallel            Run all three adapters concurrently (default: sequential)
 *   --regression-check    Compare results to baselines.json; exit 1 on regression
 *   --update-baseline     Write current results to baselines.json
 *   --stacks <list>       Comma-separated subset, e.g. glazyr,playwright (default: all three)
 *
 * Output files: harness/results/<runId>-<stack>.json
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { v4 as uuidv4 } from 'uuid';

import { runGlazyr }     from './adapters/glazyr.js';
import { runPlaywright } from './adapters/playwright.js';
import { runCdp }        from './adapters/cdp.js';
import { verify }        from './verifier.js';
import { freeEncoder }   from './counter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR  = path.join(__dirname, 'results');
const BASELINES_FILE = path.join(__dirname, 'baselines.json');
const CONFIG_FILE  = path.join(__dirname, 'config.json');

// ── Parse CLI flags ───────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--scenario')        args.scenario        = argv[++i];
    else if (argv[i] === '--model')      args.model           = argv[++i];
    else if (argv[i] === '--stacks')     args.stacks          = argv[++i].split(',');
    else if (argv[i] === '--parallel')   args.parallel        = true;
    else if (argv[i] === '--regression-check') args.regressionCheck = true;
    else if (argv[i] === '--update-baseline')  args.updateBaseline  = true;
  }
  return args;
}

// ── Load scenario module ──────────────────────────────────────────────────────

async function loadScenario(scenarioId) {
  const scenarioPath = path.join(__dirname, 'scenarios', `${scenarioId}.js`);
  if (!existsSync(scenarioPath)) {
    throw new Error(`Scenario file not found: ${scenarioPath}`);
  }
  // On Windows, dynamic import() requires a file:// URL for absolute paths.
  const scenarioUrl = new URL(`file:///${scenarioPath.replace(/\\/g, '/')}`);
  const mod = await import(scenarioUrl.href);
  if (typeof mod.runScenario !== 'function') {
    throw new Error(`Scenario ${scenarioId} must export runScenario(callTool|cdpCtx, ctx)`);
  }
  return mod;
}

// ── Run one adapter ───────────────────────────────────────────────────────────

async function runAdapter(stackName, scenarioId, scenarioMod, model, extraCtx = {}) {
  console.log(`  [${stackName}] starting...`);
  const ctx = { ...extraCtx };  // scenario populates this during the run
  let result;

  const runScenario = async (toolCtx) => scenarioMod.runScenario(toolCtx, ctx);

  if (stackName === 'glazyr') {
    result = await runGlazyr({ scenarioId, runScenario });
  } else if (stackName === 'playwright') {
    result = await runPlaywright({ scenarioId, runScenario });
  } else if (stackName === 'cdp') {
    result = await runCdp({ scenarioId, runScenario });
  } else {
    throw new Error(`Unknown stack: ${stackName}`);
  }

  // Verifier sets result.success in-place
  const vr = verify(result, ctx);
  result._scenarioContext = ctx;
  result._verifyReason   = vr.reason;
  result.model           = model;
  // runId is injected by the caller after this function returns — see main()

  console.log(`  [${stackName}] done — tokens:${result.tokensTotal} success:${result.success} latency:${result.latencyMs}ms — ${vr.reason}`);
  return result;
}

// ── S3 two-phase runner ───────────────────────────────────────────────────────

/**
 * S3 (Session Stitch) runs in two phases per adapter.
 * Phase 1: fill the form and write s3-snapshot.json, then stop.
 * Phase 2: load the snapshot, verify/resume state, complete the submission.
 * The result returned covers phase 2 (tokens-to-resume); phase 1 tokens are
 * stored in result._phase1Tokens for the receipt comparison.
 */
async function runAdapterS3(stackName, scenarioMod, model) {
  console.log(`  [${stackName}] S3 phase 1 (fill + snapshot)...`);
  const phase1Result = await runAdapter(stackName, 's3', scenarioMod, model, { s3Phase: 1 });
  const phase1Tokens = phase1Result.tokensTotal;

  console.log(`  [${stackName}] S3 phase 2 (resume + submit)...`);
  const phase2Result = await runAdapter(stackName, 's3', scenarioMod, model, { s3Phase: 2 });
  phase2Result._phase1Tokens      = phase1Tokens;
  phase2Result._tokensToResume    = phase2Result.tokensTotal;
  phase2Result._totalBothPhases   = phase1Tokens + phase2Result.tokensTotal;
  return phase2Result;
}

// ── Write result file ─────────────────────────────────────────────────────────

function writeResult(runId, result) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const filename = `${runId}-${result.stack}.json`;
  const filepath = path.join(RESULTS_DIR, filename);
  writeFileSync(filepath, JSON.stringify(result, null, 2));
  return filepath;
}

// ── Regression check ──────────────────────────────────────────────────────────

const REGRESSION_THRESHOLD = 0.10;  // 10% — matches design.md §8

function regressionCheck(scenarioId, results) {
  if (!existsSync(BASELINES_FILE)) {
    console.error('No baselines.json found. Run with --update-baseline first.');
    process.exit(1);
  }
  const baselines = JSON.parse(readFileSync(BASELINES_FILE, 'utf8'));
  const base = baselines[scenarioId];
  if (!base) {
    console.error(`No baseline for scenarioId "${scenarioId}". Run with --update-baseline first.`);
    process.exit(1);
  }

  let failed = false;
  for (const result of results) {
    const baseline = base[result.stack];
    if (baseline == null) {
      console.warn(`  [regression] No baseline for ${result.stack}/${scenarioId} — skipping`);
      continue;
    }
    const pct = (result.tokensTotal - baseline) / baseline;
    const label = pct >= 0 ? `+${(pct * 100).toFixed(1)}%` : `${(pct * 100).toFixed(1)}%`;
    if (pct > REGRESSION_THRESHOLD) {
      console.error(`  [regression] FAIL ${result.stack}/${scenarioId}: ${result.tokensTotal} tokens vs baseline ${baseline} (${label} > +${REGRESSION_THRESHOLD * 100}%)`);
      failed = true;
    } else {
      console.log(`  [regression] OK   ${result.stack}/${scenarioId}: ${result.tokensTotal} tokens vs baseline ${baseline} (${label})`);
    }
  }
  return !failed;
}

// ── Update baseline ───────────────────────────────────────────────────────────

function updateBaseline(scenarioId, results) {
  const baselines = existsSync(BASELINES_FILE)
    ? JSON.parse(readFileSync(BASELINES_FILE, 'utf8'))
    : {};
  baselines[scenarioId] = baselines[scenarioId] ?? {};
  for (const result of results) {
    baselines[scenarioId][result.stack] = result.tokensTotal;
  }
  writeFileSync(BASELINES_FILE, JSON.stringify(baselines, null, 2));
  console.log(`Baselines updated for ${scenarioId}:`, baselines[scenarioId]);
}

// ── Main ──────────────────────────────────────────────────────────────────────

async function main() {
  const args = parseArgs(process.argv);

  if (!args.scenario) {
    console.error('Usage: node harness/index.js --scenario <id> [options]');
    process.exit(1);
  }

  const config    = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'));
  const model     = args.model ?? config.defaultModel;
  const stacks    = args.stacks ?? ['glazyr', 'playwright', 'cdp'];
  const scenarioId = args.scenario;

  console.log(`\nMieruka run — scenario:${scenarioId} model:${model} stacks:${stacks.join(',')}\n`);

  const scenarioMod = await loadScenario(scenarioId);
  const runId       = uuidv4();
  const startedAt   = new Date().toISOString();
  console.log(`RUN_ID=${runId}`);   // machine-readable: the dashboard parses this line

  // S3 uses a special two-phase runner
  const adapterRunner = scenarioId === 's3'
    ? (stack) => runAdapterS3(stack, scenarioMod, model)
    : (stack) => runAdapter(stack, scenarioId, scenarioMod, model);

  // Run adapters sequentially (default) or in parallel
  let results;
  if (args.parallel) {
    results = await Promise.all(stacks.map(adapterRunner));
  } else {
    results = [];
    for (const stack of stacks) {
      results.push(await adapterRunner(stack));
    }
  }

  // Write result files — inject runId into each result before writing
  const paths = results.map(r => {
    r.runId = runId;
    r.startedAt = startedAt;
    return writeResult(runId, r);
  });
  console.log('\nResults written:');
  paths.forEach(p => console.log(' ', p));

  // Regression check or baseline update
  if (args.regressionCheck) {
    const passed = regressionCheck(scenarioId, results);
    freeEncoder();
    process.exit(passed ? 0 : 1);
  } else if (args.updateBaseline) {
    updateBaseline(scenarioId, results);
  }

  // Summary
  console.log('\nSummary:');
  for (const r of results) {
    const tpct = r.success ? r.tokensTotal : '∞';
    console.log(`  ${r.stack.padEnd(12)} tokens:${String(r.tokensTotal).padStart(7)}  success:${String(r.success).padEnd(5)}  latency:${r.latencyMs}ms  tokens/task:${tpct}`);
  }

  freeEncoder();
  return { runId, results };
}

main().catch(err => {
  console.error('Harness error:', err);
  freeEncoder();
  process.exit(1);
});
