/**
 * app/seed-state.js — build app/state/runs.json from real harness results.
 *
 *   node app/seed-state.js [--results-dir <dir>] [--since <ISO>] [--out <file>]
 *
 * Honesty rules (product steering: never cherry-pick a run):
 *   - MERGE, never overwrite: runs already in the state file are kept.
 *   - Every complete run (all three stacks present) is included, whether it
 *     passed or failed. Failures are not filtered out and old runs are not
 *     dropped in favour of "latest per scenario".
 *   - The only filter is the explicit, user-supplied --since cutoff, which
 *     exists so a published fixture can exclude runs made with scenario code
 *     that has since been fixed. Use it deliberately and state the cutoff.
 *   - Incomplete runs (fewer than three stacks) cannot form a receipt and are
 *     reported, not silently dropped.
 */

import { readFileSync, writeFileSync, readdirSync, statSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { computeReceipt, loadConfig } from '../harness/reporter.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const RESULTS_DIR = path.resolve(arg('--results-dir', path.join(__dirname, '..', 'harness', 'results')));
const STATE_FILE  = path.resolve(arg('--out', path.join(__dirname, 'state', 'runs.json')));
const SINCE       = arg('--since', null);
const config      = loadConfig(path.join(__dirname, '..', 'harness', 'config.json'));

// ── Load result files grouped by runId ────────────────────────────────────────
const byRunId = new Map();
for (const file of readdirSync(RESULTS_DIR)) {
  if (!file.endsWith('.json') || file.endsWith('-receipt.json') || file === 's3-snapshot.json') continue;
  const full = path.join(RESULTS_DIR, file);
  try {
    const r = JSON.parse(readFileSync(full, 'utf8'));
    if (!r.runId || !r.scenarioId) continue;
    // Older result files predate the startedAt field: fall back to file mtime.
    r.startedAt = r.startedAt ?? statSync(full).mtime.toISOString();
    if (!byRunId.has(r.runId)) byRunId.set(r.runId, []);
    byRunId.get(r.runId).push(r);
  } catch { /* skip malformed files */ }
}

// ── Merge into existing state ─────────────────────────────────────────────────
const state = existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, 'utf8')) : { runs: [] };
const known = new Set(state.runs.map(r => r.runId));
let added = 0, skippedOld = 0;
const incomplete = [];

for (const [runId, results] of byRunId) {
  if (known.has(runId)) continue;
  if (results.length !== 3) { incomplete.push(`${runId.slice(0, 8)} (${results.length}/3 stacks)`); continue; }
  const startedAt = results[0].startedAt;
  if (SINCE && startedAt < SINCE) { skippedOld++; continue; }

  state.runs.push({
    runId,
    startedAt,
    scenarioId: results[0].scenarioId,
    model:      results[0].model ?? config.defaultModel,
    results,
    receipt:    computeReceipt(results, config),
  });
  added++;
}

state.runs.sort((a, b) => a.startedAt.localeCompare(b.startedAt));
writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

const failing = state.runs.filter(r => r.results.some(x => !x.success)).length;
console.log(`State: ${state.runs.length} run(s) (${added} added, ${failing} with at least one failing stack)`);
if (SINCE) console.log(`--since ${SINCE}: ${skippedOld} older run(s) left out by explicit cutoff`);
if (incomplete.length) console.log(`Incomplete runs not added: ${incomplete.join(', ')}`);
for (const r of state.runs) {
  console.log(`  ${r.scenarioId} ${r.startedAt} ${r.runId.slice(0, 8)} winner=${r.receipt.winner} ` +
    r.receipt.stacks.map(s => `${s.stack}:${s.tokensTotal}${s.success ? '' : '(FAIL)'}`).join(' '));
}
