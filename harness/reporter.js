/**
 * reporter.js — receipt computation for Mieruka.
 *
 * Reads three AdapterResult files for a given runId (or accepts result objects
 * directly) and produces a Receipt object for the dashboard.
 *
 * Receipt fields (per stack):
 *   tokensTotal, tokensPerCorrectTask, estimatedCostUSD, latencyMs, success
 *
 * Cross-stack fields:
 *   winner              — stack with lowest tokensPerCorrectTask
 *   additionalTasks     — per losing stack: floor((loserTokens - winnerTokens) / winnerTokens)
 *   "what the savings bought" expressed as "N more tasks at the same budget"
 *
 * CLI usage:
 *   node harness/reporter.js --run-id <uuid>
 *   node harness/reporter.js --run-id <uuid> --results-dir <path>
 */

import { readFileSync, writeFileSync, readdirSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { checkRunIntake, invalidStackReceipt } from './intake.js';

const __dirname     = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR   = path.join(__dirname, 'results');
const CONFIG_FILE   = path.join(__dirname, 'config.json');

// ── Types ─────────────────────────────────────────────────────────────────────

/**
 * @typedef {Object} StackReceipt
 * @property {string}  stack
 * @property {number}  tokensTotal
 * @property {number}  tokensPerCorrectTask   - tokensTotal if success, Infinity if failed
 * @property {number}  estimatedCostUSD
 * @property {number}  latencyMs
 * @property {boolean} success
 * @property {number|null} additionalTasks    - null for the winner; ≥0 for losers
 * @property {string|null} savingsSummary     - "N more tasks at the same budget" or null
 */

/**
 * @typedef {Object} Receipt
 * @property {string}         runId
 * @property {string}         scenarioId
 * @property {string}         model
 * @property {string}         generatedAt      - ISO 8601
 * @property {string}         winner           - stack name or 'none' if all failed
 * @property {StackReceipt[]} stacks           - always all three, fixed order: glazyr, playwright, cdp
 */

// ── Core computation ──────────────────────────────────────────────────────────

/**
 * Compute a receipt from three AdapterResult objects.
 *
 * @param {object[]} results  - exactly three AdapterResult objects
 * @param {object}   config   - harness/config.json contents
 * @returns {Receipt}
 */
export function computeReceipt(results, config) {
  if (!results || results.length !== 3) {
    throw new Error(`computeReceipt expects exactly 3 results, got ${results?.length}`);
  }

  const model      = results[0].model ?? config.defaultModel;
  const modelRate  = config.modelRate?.[model] ?? 0;
  const runId      = results[0].runId ?? 'unknown';
  const scenarioId = results[0].scenarioId;

  // Build per-stack receipts
  const stackReceipts = STACK_ORDER.map(stackName => {
    const r = results.find(r => r.stack === stackName);
    if (!r) {
      // Absent stack — fill with zeros
      return {
        stack:               stackName,
        tokensTotal:         0,
        tokensPerCorrectTask: Infinity,
        estimatedCostUSD:    0,
        latencyMs:           0,
        success:             false,
        additionalTasks:     null,
        savingsSummary:      null,
      };
    }
    const intake = checkRunIntake(r);
    if (!intake.valid) return invalidStackReceipt(r.stack, intake.reason, r.latencyMs);
    return {
      stack:               r.stack,
      tokensTotal:         r.tokensTotal,
      tokensPerCorrectTask: r.success ? r.tokensTotal : Infinity,
      estimatedCostUSD:    +(r.tokensTotal * modelRate).toFixed(6),
      latencyMs:           r.latencyMs,
      success:             r.success,
      additionalTasks:     null,   // filled below
      savingsSummary:      null,   // filled below
    };
  });

  // Find winner = lowest tokensPerCorrectTask among passing stacks
  const passing = stackReceipts.filter(s => s.success);
  let winner = 'none';
  let winnerTokens = Infinity;

  if (passing.length > 0) {
    const winnerReceipt = passing.reduce((best, cur) =>
      cur.tokensPerCorrectTask < best.tokensPerCorrectTask ? cur : best
    );
    winner       = winnerReceipt.stack;
    winnerTokens = winnerReceipt.tokensPerCorrectTask;
  }

  // Compute additionalTasks for each losing stack vs winner
  for (const sr of stackReceipts) {
    if (sr.stack === winner || !sr.success || winnerTokens === Infinity) {
      sr.additionalTasks = null;
      sr.savingsSummary  = null;
    } else {
      // additionalTasks = floor((loserTokens - winnerTokens) / winnerTokens)
      const additional = Math.floor((sr.tokensTotal - winnerTokens) / winnerTokens);
      sr.additionalTasks = additional;
      sr.savingsSummary  = additional > 0
        ? `${additional} more task${additional !== 1 ? 's' : ''} at the same budget`
        : 'roughly equal cost';
    }
  }

  return {
    runId,
    scenarioId,
    model,
    generatedAt: new Date().toISOString(),
    winner,
    stacks: stackReceipts,
  };
}

// Fixed display order per design.md §10 — never reordered by outcome
const STACK_ORDER = ['glazyr', 'playwright', 'cdp'];

// ── File I/O ──────────────────────────────────────────────────────────────────

/**
 * Load three AdapterResult files for a runId from resultsDir.
 *
 * @param {string} runId
 * @param {string} [resultsDir]
 * @returns {object[]}
 */
export function loadResults(runId, resultsDir = RESULTS_DIR) {
  const files = readdirSync(resultsDir).filter(
    f => f.startsWith(runId) && f.endsWith('.json') && !f.endsWith('-receipt.json'),
  );
  if (files.length === 0) throw new Error(`No result files found for runId "${runId}" in ${resultsDir}`);

  return files.map(f => JSON.parse(readFileSync(path.join(resultsDir, f), 'utf8')));
}

/**
 * Load config.json.
 *
 * @param {string} [configFile]
 * @returns {object}
 */
export function loadConfig(configFile = CONFIG_FILE) {
  return JSON.parse(readFileSync(configFile, 'utf8'));
}

/**
 * Persist the receipt into the first result file for the runId
 * (the glazyr result, which is used as the canonical run record).
 *
 * @param {Receipt} receipt
 * @param {string}  [resultsDir]
 */
export function persistReceipt(receipt, resultsDir = RESULTS_DIR) {
  const target = path.join(resultsDir, `${receipt.runId}-receipt.json`);
  writeFileSync(target, JSON.stringify(receipt, null, 2));
  return target;
}

// ── CLI entry point ───────────────────────────────────────────────────────────

if (process.argv[1] && process.argv[1].endsWith('reporter.js')) {
  const idxRun  = process.argv.indexOf('--run-id');
  const idxDir  = process.argv.indexOf('--results-dir');

  if (idxRun === -1 || !process.argv[idxRun + 1]) {
    console.error('Usage: node harness/reporter.js --run-id <uuid> [--results-dir <path>]');
    process.exit(1);
  }

  const runId      = process.argv[idxRun + 1];
  const resultsDir = idxDir !== -1 ? process.argv[idxDir + 1] : RESULTS_DIR;
  const config     = loadConfig();
  const results    = loadResults(runId, resultsDir);
  const receipt    = computeReceipt(results, config);
  const saved      = persistReceipt(receipt, resultsDir);

  console.log('\n=== Mieruka Receipt ===');
  console.log(`Run:      ${receipt.runId}`);
  console.log(`Scenario: ${receipt.scenarioId}  Model: ${receipt.model}`);
  console.log(`Winner:   ${receipt.winner}\n`);

  for (const s of receipt.stacks) {
    const tpct = s.success ? s.tokensTotal.toLocaleString() : '∞';
    const cost = s.success ? `$${s.estimatedCostUSD.toFixed(6)}` : 'n/a';
    console.log(`  ${s.stack.padEnd(12)} tokens:${String(s.tokensTotal).padStart(8)}  t/task:${tpct.padStart(8)}  cost:${cost.padStart(12)}  ${s.success ? 'PASS' : 'FAIL'}  ${s.latencyMs}ms`);
    if (s.savingsSummary) {
      console.log(`               → savings vs ${receipt.winner}: ${s.savingsSummary}`);
    }
  }
  console.log(`\nSaved: ${saved}`);
}
