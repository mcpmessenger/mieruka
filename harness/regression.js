/**
 * regression.js — the regression rule used by `index.js --regression-check`
 * (and so by the Kiro regression-benchmark hook).
 *
 * A stack regresses if either:
 *   - it failed the correctness check (tokens per correct task is infinite), or
 *   - its tokensTotal is more than `threshold` above its baseline.
 */

export const REGRESSION_THRESHOLD = 0.10;   // 10% — design.md §8

/**
 * @param {Record<string, number>} baselines  stack -> baseline tokensTotal for one scenario
 * @param {object[]} results                  AdapterResult objects for that scenario
 * @param {number} [threshold]
 * @returns {{ passed: boolean, lines: { ok: boolean, text: string }[] }}
 */
export function checkRegression(baselines, results, threshold = REGRESSION_THRESHOLD) {
  const lines = [];
  for (const r of results) {
    const tag = `${r.stack}/${r.scenarioId}`;
    if (!r.success) {
      lines.push({ ok: false, text: `FAIL ${tag}: task failed the correctness check (${r._verifyReason ?? 'no reason'})` });
      continue;
    }
    const base = baselines?.[r.stack];
    if (base == null) {
      lines.push({ ok: true, text: `SKIP ${tag}: no baseline` });
      continue;
    }
    const pct = (r.tokensTotal - base) / base;
    const label = `${pct >= 0 ? '+' : ''}${(pct * 100).toFixed(1)}%`;
    if (pct > threshold) {
      lines.push({ ok: false, text: `FAIL ${tag}: ${r.tokensTotal} tokens vs baseline ${base} (${label} > +${threshold * 100}%)` });
    } else {
      lines.push({ ok: true, text: `OK   ${tag}: ${r.tokensTotal} tokens vs baseline ${base} (${label})` });
    }
  }
  return { passed: lines.every(l => l.ok), lines };
}
