/**
 * app/seed-state.js — populate app/state/runs.json from real harness results.
 *
 * Run once (or after a new benchmark run) to refresh the dashboard state:
 *   node app/seed-state.js
 *
 * Picks the most recent all-pass (success=true on all 3 stacks) run per
 * scenario and builds a full run record including the receipt.
 */

import { readFileSync, writeFileSync, readdirSync, statSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { computeReceipt, loadConfig } from '../harness/reporter.js';

const __dirname    = path.dirname(fileURLToPath(import.meta.url));
const RESULTS_DIR  = path.join(__dirname, '..', 'harness', 'results');
const STATE_FILE   = path.join(__dirname, 'state', 'runs.json');
const CONFIG_FILE  = path.join(__dirname, '..', 'harness', 'config.json');

const config = loadConfig(CONFIG_FILE);

// ── Load all result files ─────────────────────────────────────────────────────

const files = readdirSync(RESULTS_DIR).filter(
  f => f.endsWith('.json') && !f.endsWith('-receipt.json') && f !== '.gitkeep',
);

const byRunId = new Map();
for (const file of files) {
  try {
    const full = path.join(RESULTS_DIR, file);
    const r = JSON.parse(readFileSync(full, 'utf8'));
    if (!r.runId || !r.scenarioId) continue;
    // Older result files predate the startedAt field: fall back to file mtime.
    r.startedAt = r.startedAt ?? statSync(full).mtime.toISOString();
    if (!byRunId.has(r.runId)) byRunId.set(r.runId, []);
    byRunId.get(r.runId).push(r);
  } catch { /* skip malformed files */ }
}

// ── Pick best run per scenario ────────────────────────────────────────────────

const SCENARIOS = ['s1', 's2', 's3', 's4'];
const best = {};   // scenarioId → { runId, results[], startedAt }

for (const [runId, results] of byRunId) {
  if (results.length !== 3) continue;   // need all three stacks
  const scenario  = results[0].scenarioId;
  if (!SCENARIOS.includes(scenario)) continue;
  const allPass   = results.every(r => r.success);
  if (!allPass) continue;

  // Use the file mtime proxy: pick the latest runId (lexicographic uuid4 isn't
  // time-ordered, so we sort by startedAt if present, else keep last seen)
  const startedAt = results[0].startedAt;
  if (!best[scenario] || startedAt > best[scenario].startedAt) {
    best[scenario] = { runId, results, startedAt };
  }
}

// ── Build run records ─────────────────────────────────────────────────────────

const runs = [];
for (const scenarioId of SCENARIOS) {
  const entry = best[scenarioId];
  if (!entry) {
    console.warn(`No all-pass run found for ${scenarioId} — skipping`);
    continue;
  }

  let receipt;
  try {
    receipt = computeReceipt(entry.results, config);
  } catch (e) {
    console.warn(`Could not compute receipt for ${entry.runId}: ${e.message}`);
    continue;
  }

  runs.push({
    runId:      entry.runId,
    startedAt:  entry.startedAt,
    scenarioId,
    model:      entry.results[0].model ?? config.defaultModel,
    results:    entry.results,
    receipt,
  });

  console.log(`  ${scenarioId}: ${entry.runId} winner=${receipt.winner} stacks=${receipt.stacks.map(s => `${s.stack}:${s.tokensTotal}`).join(' ')}`);
}

// ── Write state ───────────────────────────────────────────────────────────────

writeFileSync(STATE_FILE, JSON.stringify({ runs }, null, 2));
console.log(`\nWrote ${runs.length} run(s) to ${STATE_FILE}`);
