/**
 * intake.js — usage validation at receipt intake.
 *
 * A run is scored only if its token counts are real. Two instrumentation failures
 * are marked INVALID, with the reason recorded, and are never scored:
 *
 *   1. A token count (the run's totals, or any single call) that is not a finite,
 *      non-negative number: negative, NaN, Infinity, or not a number at all.
 *   2. A run that completed (success true) with zero total tokens. A real run sends
 *      at least a tool name, so zero means the counter was not wired up.
 *
 * Applies to new runs only. computeReceipt() / computeReceiptFor() call this when a
 * receipt is built; receipts already stored are never re-evaluated.
 */

const describe = v => (typeof v === 'number' ? (Number.isNaN(v) ? 'NaN' : String(v)) : `${typeof v} ${JSON.stringify(v)}`);

function badCount(value) {
  if (typeof value !== 'number') return 'is not a number';
  if (Number.isNaN(value)) return 'is NaN';
  if (!Number.isFinite(value)) return 'is not finite';
  if (value < 0) return 'is negative';
  return null;
}

/**
 * @param {object} result  an AdapterResult
 * @returns {{ valid: true } | { valid: false, reason: string }}
 */
export function checkRunIntake(result) {
  const fields = [['tokensTotal', result?.tokensTotal]];
  if (result?.tokensIn !== undefined) fields.push(['tokensIn', result.tokensIn]);
  if (result?.tokensOut !== undefined) fields.push(['tokensOut', result.tokensOut]);
  (Array.isArray(result?.actions) ? result.actions : []).forEach((a, i) => {
    fields.push([`actions[${i}].tokensIn`, a?.tokensIn], [`actions[${i}].tokensOut`, a?.tokensOut]);
  });
  for (const [name, value] of fields) {
    const why = badCount(value);
    if (why) return { valid: false, reason: `${name} ${why} (${describe(value)}); a run with unusable token counts is not scored` };
  }
  if (result.success === true && result.tokensTotal === 0) {
    return { valid: false, reason: 'completed run reported zero total tokens (instrumentation failure); it cannot be a winner' };
  }
  return { valid: true };
}

/** The per-stack receipt entry for a run that failed intake. Valid entries are unchanged. */
export function invalidStackReceipt(stack, reason, latencyMs) {
  return {
    stack,
    tokensTotal: 0,                 // nothing from this run enters a scored total
    tokensPerCorrectTask: Infinity,
    estimatedCostUSD: 0,
    latencyMs: Number.isFinite(latencyMs) && latencyMs >= 0 ? latencyMs : 0,
    success: false,
    additionalTasks: null,
    savingsSummary: null,
    status: 'INVALID',
    invalidReason: reason,
  };
}
