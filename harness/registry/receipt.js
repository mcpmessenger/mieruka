/**
 * receipt.js — the built-in receipt, for any set of stacks.
 *
 * harness/reporter.js computeReceipt() insists on exactly three stacks in a fixed
 * order, so a single registered stack cannot use it. This function applies the
 * same rules (tokens per correct task, cost, winner, additionalTasks) to whatever
 * results it is given and produces the same fields. A parity test asserts that it
 * equals computeReceipt() on the same three results.
 */

import { checkRunIntake, invalidStackReceipt } from '../intake.js';

/**
 * @param {object[]} results  AdapterResult objects (one per stack), in the order to show them
 * @param {object} config     harness/config.json contents
 */
export function computeReceiptFor(results, config) {
  if (!Array.isArray(results) || results.length === 0) throw new Error('computeReceiptFor needs at least one result');

  const model = results[0].model ?? config.defaultModel;
  const modelRate = config.modelRate?.[model] ?? 0;
  const runId = results[0].runId ?? 'unknown';
  const scenarioId = results[0].scenarioId;

  const stacks = results.map(r => {
    const intake = checkRunIntake(r);
    if (!intake.valid) return invalidStackReceipt(r.stack, intake.reason, r.latencyMs);
    return {
    stack: r.stack,
    tokensTotal: r.tokensTotal,
    tokensPerCorrectTask: r.success ? r.tokensTotal : Infinity,
    estimatedCostUSD: +(r.tokensTotal * modelRate).toFixed(6),
    latencyMs: r.latencyMs,
    success: r.success,
    additionalTasks: null,
    savingsSummary: null,
    };
  });

  const passing = stacks.filter(s => s.success);
  let winner = 'none';
  let winnerTokens = Infinity;
  if (passing.length > 0) {
    const best = passing.reduce((b, c) => (c.tokensPerCorrectTask < b.tokensPerCorrectTask ? c : b));
    winner = best.stack;
    winnerTokens = best.tokensPerCorrectTask;
  }

  for (const s of stacks) {
    if (s.stack === winner || !s.success || winnerTokens === Infinity) continue;
    const additional = Math.floor((s.tokensTotal - winnerTokens) / winnerTokens);
    s.additionalTasks = additional;
    s.savingsSummary = additional > 0 ? `${additional} more task${additional !== 1 ? 's' : ''} at the same budget` : 'roughly equal cost';
  }

  return { runId, scenarioId, model, generatedAt: new Date().toISOString(), winner, stacks };
}
