import { computeReceipt } from '../reporter.js';
import { computeReceiptFor } from '../registry/receipt.js';

const cfg = { defaultModel: 'm', modelRate: { m: 0.000003 } };
const r = (stack, tokensTotal, success, latencyMs = 100) => ({ runId: 'x', scenarioId: 's1', model: 'm', stack, tokensTotal, success, latencyMs });
const strip = o => ({ ...o, generatedAt: 'T' });

describe('computeReceiptFor parity with computeReceipt', () => {
  const cases = {
    'all pass': [r('glazyr', 947, true), r('playwright', 1974, true), r('cdp', 9295, true)],
    'winner fails': [r('glazyr', 947, false), r('playwright', 1974, true), r('cdp', 9295, true)],
    'all fail': [r('glazyr', 1, false), r('playwright', 2, false), r('cdp', 3, false)],
    'plain text loss': [r('glazyr', 770, true), r('playwright', 1587, true), r('cdp', 9240, true)],
  };
  for (const [name, results] of Object.entries(cases)) {
    test(name, () => {
      expect(strip(computeReceiptFor(results, cfg))).toEqual(strip(computeReceipt(results, cfg)));
    });
  }
  test('works for a single stack and rejects none', () => {
    const one = computeReceiptFor([r('mine', 500, true)], cfg);
    expect(one.winner).toBe('mine');
    expect(one.stacks[0].additionalTasks).toBeNull();
    expect(() => computeReceiptFor([], cfg)).toThrow();
  });
});
