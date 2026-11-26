/**
 * regression.test.js — the rule behind --regression-check and the Kiro hook.
 */

import { checkRegression } from '../regression.js';

const BASE = { glazyr: 947, playwright: 1974, cdp: 9226 };
const r = (stack, tokensTotal, success = true) => ({ stack, scenarioId: 's1', tokensTotal, success, _verifyReason: success ? 'ok' : 'Form submission failed: status unknown' });

describe('checkRegression', () => {
  test('passes when all stacks succeed within +10%', () => {
    const out = checkRegression(BASE, [r('glazyr', 947), r('playwright', 1974), r('cdp', 9286)]);
    expect(out.passed).toBe(true);
  });

  test('fails when a stack is more than 10% above baseline', () => {
    const out = checkRegression(BASE, [r('glazyr', 1100), r('playwright', 1974), r('cdp', 9226)]);
    expect(out.passed).toBe(false);
    expect(out.lines[0].text).toMatch(/FAIL glazyr\/s1: 1100 tokens vs baseline 947/);
  });

  test('a failed task fails the check even with FEWER tokens (the 736-token case)', () => {
    const out = checkRegression(BASE, [r('glazyr', 736, false), r('playwright', 1974), r('cdp', 9286)]);
    expect(out.passed).toBe(false);
    expect(out.lines[0].text).toMatch(/task failed the correctness check/);
  });

  test('exactly +10% is allowed', () => {
    expect(checkRegression({ glazyr: 1000 }, [r('glazyr', 1100)]).passed).toBe(true);
  });

  test('a stack with no baseline is skipped, not failed', () => {
    const out = checkRegression({}, [r('glazyr', 947)]);
    expect(out.passed).toBe(true);
    expect(out.lines[0].text).toMatch(/SKIP/);
  });
});
