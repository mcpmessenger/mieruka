import { checkRunIntake, invalidStackReceipt } from '../intake.js';
import { computeReceipt } from '../reporter.js';
import { computeReceiptFor } from '../registry/receipt.js';

const cfg = { defaultModel: 'm', modelRate: { m: 0.000004 } };
const run = (stack, over = {}) => ({ runId: 'r', scenarioId: 's1', model: 'm', stack, tokensIn: 10, tokensOut: 20, tokensTotal: 30, actions: [{ seq: 1, tool: 't', tokensIn: 10, tokensOut: 20 }], success: true, latencyMs: 5, ...over });

describe('checkRunIntake', () => {
  test('a normal run is valid', () => expect(checkRunIntake(run('glazyr'))).toEqual({ valid: true }));
  test.each([
    ['negative total', { tokensTotal: -1 }, /tokensTotal is negative \(-1\)/],
    ['NaN total', { tokensTotal: NaN }, /tokensTotal is NaN/],
    ['Infinity total', { tokensTotal: Infinity }, /not finite/],
    ['string total', { tokensTotal: '30' }, /not a number/],
    ['missing total', { tokensTotal: undefined }, /tokensTotal is not a number/],
    ['negative tokensIn', { tokensIn: -5 }, /tokensIn is negative/],
    ['bad per-call count', { actions: [{ tokensIn: 1, tokensOut: 1 }, { tokensIn: 1, tokensOut: -2 }] }, /actions\[1\]\.tokensOut is negative/],
  ])('%s is INVALID with the field named', (_n, over, re) => {
    const r = checkRunIntake(run('glazyr', over));
    expect(r.valid).toBe(false);
    expect(r.reason).toMatch(re);
  });
  test('completed run with zero tokens is INVALID; a failed zero-token run is just a failure', () => {
    const zero = { tokensIn: 0, tokensOut: 0, tokensTotal: 0, actions: [] };
    expect(checkRunIntake(run('glazyr', zero)).reason).toMatch(/zero total tokens/);
    expect(checkRunIntake(run('glazyr', { ...zero, success: false }))).toEqual({ valid: true });
  });
});

describe('INVALID receipts', () => {
  const three = bad => [run('glazyr', bad), run('playwright', { tokensTotal: 2000 }), run('cdp', { tokensTotal: 9000 })];
  test.each([['computeReceipt', computeReceipt], ['computeReceiptFor', computeReceiptFor]])('%s: the invalid stack is not scored and cannot win', (_n, fn) => {
    const r = fn(three({ tokensTotal: -400 }), cfg);
    const g = r.stacks[0];
    expect(g).toMatchObject({ stack: 'glazyr', status: 'INVALID', success: false, tokensTotal: 0, tokensPerCorrectTask: Infinity, additionalTasks: null });
    expect(g.invalidReason).toMatch(/negative/);
    expect(r.winner).toBe('playwright');
    expect(r.stacks[2].additionalTasks).toBe(Math.floor((9000 - 2000) / 2000));
  });
  test('valid stacks keep the exact built-in shape (no status field)', () => {
    const r = computeReceipt(three({}), cfg);
    for (const s of r.stacks) expect(Object.keys(s)).toEqual(['stack', 'tokensTotal', 'tokensPerCorrectTask', 'estimatedCostUSD', 'latencyMs', 'success', 'additionalTasks', 'savingsSummary']);
  });
  test('all stacks invalid gives winner none', () => {
    expect(computeReceipt([run('glazyr', { tokensTotal: NaN }), run('playwright', { tokensTotal: -1 }), run('cdp', { tokensTotal: 0, tokensIn: 0, tokensOut: 0, actions: [] })], cfg).winner).toBe('none');
  });
  test('invalidStackReceipt sanitises latency', () => {
    expect(invalidStackReceipt('x', 'why', NaN).latencyMs).toBe(0);
  });
});