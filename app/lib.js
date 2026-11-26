/**
 * app/lib.js — pure helpers for the dashboard server (unit-tested).
 */

export const SCENARIO_ORDER = ['s1', 's2', 's3', 's4'];

/**
 * Parse the machine-readable "RUN_ID=<uuid>" line the harness prints.
 * @param {string} line
 * @returns {string|null}
 */
export function parseRunId(line) {
  const m = String(line).trim().match(/^RUN_ID=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
  return m ? m[1] : null;
}

/**
 * Latest run per scenario, in the fixed scenario order (never by outcome).
 * @param {object[]} runs
 */
export function latestRunPerScenario(runs) {
  const latest = {};
  for (const run of runs) {
    const cur = latest[run.scenarioId];
    if (!cur || run.startedAt > cur.startedAt) latest[run.scenarioId] = run;
  }
  return SCENARIO_ORDER.map(id => latest[id]).filter(Boolean);
}

/**
 * True if any of the given runs shows Glazyr losing: another stack won on
 * tokens-per-correct-task, or Glazyr itself failed the correctness check.
 * @param {object[]} runs  one run per scenario (see latestRunPerScenario)
 */
export function hasGlazyrLoss(runs) {
  return runs.some(run => {
    const r = run.receipt;
    if (!r) return false;
    const glazyr = r.stacks.find(s => s.stack === 'glazyr');
    if (glazyr && !glazyr.success) return true;
    return r.winner !== 'glazyr' && r.winner !== 'none';
  });
}
