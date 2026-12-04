/**
 * pbt-scoring.test.js — property-based tests (fast-check) for the scoring core:
 * harness/counter.js (token counting), harness/reporter.js (computeReceipt) and
 * harness/verifier.js (verify). Every property runs 200 generated cases.
 *
 * What "receipt hash" and "required step" mean here (neither exists as a stored field):
 *  - A receipt carries no hash. The hash is SHA-256 of the receipt's JSON text.
 *  - The verifier has no step list. Each scenario's check requires specific conditions
 *    on the run context (e.g. S1: form submitted with a 2xx/"ok" status AND the fact
 *    matched). Each such condition is a "required step" and the generators below
 *    decide, per step, whether it was completed.
 *
 * Generated domain (stated so a pass is not over-read):
 *  - Server-reported token counts are non-negative integers. MCP calls cost at least 1 input
 *    token (a tool name is always sent); a raw CDP round trip with empty strings can cost 0, so a
 *    whole run can total 0 tokens. A completed run with 0 tokens is INVALID at receipt intake
 *    (harness/intake.js); PBT 2's oracle models that rule (found by fast-check, seed -278570097).
 *  - Expected facts / phrases are non-empty alphanumeric strings.
 *
 * These tests only read fixtures they generate. They never touch app/state or harness/results.
 */
import crypto from 'crypto';
import fc from 'fast-check';
import { createCounter, freeEncoder } from '../harness/counter.js';
import { computeReceipt } from '../harness/reporter.js';
import { verify } from '../harness/verifier.js';

afterAll(() => freeEncoder());

// PBT_SEED=<n> replays a run exactly (fast-check prints the seed of any failure).
const RUNS = { numRuns: 200, ...(process.env.PBT_SEED ? { seed: Number(process.env.PBT_SEED) } : {}) };
const CONFIG = { defaultModel: 'm', modelRate: { m: 0.000004, n: 0.0000008 } };
const STACKS = ['glazyr', 'playwright', 'cdp'];
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex');
const sum = xs => xs.reduce((a, b) => a + b, 0);

// ── generators ───────────────────────────────────────────────────────────────

const count = fc.integer({ min: 0, max: 5_000_000 });
const count1 = fc.integer({ min: 1, max: 5_000_000 });
const text = fc.string({ maxLength: 60 });

/** One tool call as the counter sees it. */
const call = fc.oneof(
  // server reports usage
  fc.record({ kind: fc.constant('usage'), tool: text, tokensIn: count1, tokensOut: count }),
  // Glazyr: tokens_this_read=N inline, tokensIn counted from the arguments
  fc.record({ kind: fc.constant('glazyr'), tool: text, args: text, n: count }),
  // Playwright-style / unknown: tiktoken on arguments and response text
  fc.record({ kind: fc.constant('text'), tool: text, args: text, body: text, isError: fc.boolean() }),
  // raw CDP round trip
  fc.record({ kind: fc.constant('cdp'), method: text, req: text, res: text }),
);

function playCalls(calls) {
  const counter = createCounter();
  for (const c of calls) {
    if (c.kind === 'usage') {
      counter.recordMcp({ response: { usage: { input_tokens: c.tokensIn, output_tokens: c.tokensOut } }, tool: c.tool, argsStr: '{}', startMs: Date.now() });
    } else if (c.kind === 'glazyr') {
      counter.recordMcp({ response: { content: [{ type: 'text', text: `page\n# glazyr tokens_this_read=${c.n} tokens_served_total=${c.n}` }] }, tool: c.tool, argsStr: c.args, startMs: Date.now() });
    } else if (c.kind === 'text') {
      counter.recordMcp({ response: { content: [{ type: 'text', text: c.body }], ...(c.isError ? { isError: true } : {}) }, tool: c.tool, argsStr: c.args, startMs: Date.now() });
    } else {
      counter.recordCdp(c.req, c.res, c.method, Date.now());
    }
  }
  return counter;
}

/** An AdapterResult built from the real counter, as the adapters do. */
const run = (stack, calls, success) => {
  const counter = playCalls(calls);
  const t = counter.getTotals();
  return { runId: 'r', scenarioId: 's1', model: 'm', stack, ...t, actions: counter.getActions(), success, latencyMs: 1 };
};

const callList = fc.array(call, { minLength: 1, maxLength: 12 });
/** Three stack results (fixed order, as computeReceipt requires), random calls and outcomes. */
const threeRuns = fc.tuple(
  fc.tuple(callList, fc.boolean()),
  fc.tuple(callList, fc.boolean()),
  fc.tuple(callList, fc.boolean()),
).map(parts => parts.map(([calls, ok], i) => run(STACKS[i], calls, ok)));

// ── 1. token conservation ────────────────────────────────────────────────────

describe('PBT 1: token conservation', () => {
  test('total tokens equal the sum of per-call tokens and are never negative', () => {
    fc.assert(fc.property(callList, calls => {
      const counter = playCalls(calls);
      const actions = counter.getActions();
      const totals = counter.getTotals();
      expect(actions).toHaveLength(calls.length);
      expect(totals.tokensIn).toBe(sum(actions.map(a => a.tokensIn)));
      expect(totals.tokensOut).toBe(sum(actions.map(a => a.tokensOut)));
      expect(totals.tokensTotal).toBe(sum(actions.map(a => a.tokensIn + a.tokensOut)));
      expect(totals.tokensTotal).toBe(totals.tokensIn + totals.tokensOut);
      expect(totals.tokensTotal).toBeGreaterThanOrEqual(0);
      for (const a of actions) {
        expect(a.tokensIn).toBeGreaterThanOrEqual(0);
        expect(a.tokensOut).toBeGreaterThanOrEqual(0);
        expect(Number.isInteger(a.tokensIn) && Number.isInteger(a.tokensOut)).toBe(true);
      }
    }), RUNS);
  });

  test('server-reported counts are used exactly (usage and tokens_this_read)', () => {
    fc.assert(fc.property(fc.array(fc.oneof(
      fc.record({ kind: fc.constant('usage'), tool: text, tokensIn: count1, tokensOut: count }),
      fc.record({ kind: fc.constant('glazyr'), tool: text, args: text, n: count }),
    ), { minLength: 1, maxLength: 12 }), calls => {
      const actions = playCalls(calls).getActions();
      calls.forEach((c, i) => {
        if (c.kind === 'usage') expect([actions[i].tokensIn, actions[i].tokensOut]).toEqual([c.tokensIn, c.tokensOut]);
        else expect(actions[i].tokensOut).toBe(c.n);
      });
    }), RUNS);
  });
});

// ── 2. ratio integrity ───────────────────────────────────────────────────────

describe('PBT 2: ratio integrity', () => {
  test('fixed case: the counterexample fast-check found (completed raw CDP run with 0 tokens)', () => {
    const mk = (stack, tokensIn, success) => ({ runId: 'r', scenarioId: 's1', model: 'm', stack, tokensIn, tokensOut: 0, tokensTotal: tokensIn, actions: [{ seq: 1, tool: '', tokensIn, tokensOut: 0, durationMs: 0 }], success, latencyMs: 1 });
    const receipt = computeReceipt([mk('glazyr', 1, false), mk('playwright', 1, false), mk('cdp', 0, true)], CONFIG);
    expect(receipt.stacks[2]).toMatchObject({ stack: 'cdp', status: 'INVALID', success: false, tokensPerCorrectTask: Infinity });
    expect(receipt.winner).toBe('none');
  });
  test('tokens per correct task, cost and additionalTasks recomputed from raw calls match the receipt', () => {
    fc.assert(fc.property(threeRuns, fc.constantFrom('m', 'n'), (results, model) => {
      const withModel = results.map(r => ({ ...r, model }));
      const receipt = computeReceipt(withModel, CONFIG);

      // raw per-stack totals, recomputed only from the individual calls
      const raw = withModel.map(r => {
        const total = sum(r.actions.map(a => a.tokensIn + a.tokensOut));
        const invalid = r.success === true && total === 0;          // intake rule: instrumentation failure
        return { stack: r.stack, total, invalid, ok: r.success === true && !invalid };
      });
      const passing = raw.filter(r => r.ok);
      const best = passing.length ? Math.min(...passing.map(r => r.total)) : Infinity;

      expect(receipt.stacks.map(s => s.stack)).toEqual(STACKS);
      for (const r of raw) {
        const s = receipt.stacks.find(x => x.stack === r.stack);
        if (r.invalid) {
          expect(s).toMatchObject({ status: 'INVALID', tokensTotal: 0, success: false, tokensPerCorrectTask: Infinity, estimatedCostUSD: 0, additionalTasks: null, savingsSummary: null });
          expect(receipt.winner).not.toBe(r.stack);
          continue;
        }
        expect(s).not.toHaveProperty('status');
        expect(s.tokensTotal).toBe(r.total);
        expect(s.success).toBe(r.ok);
        expect(s.tokensPerCorrectTask).toBe(r.ok ? r.total : Infinity);
        expect(s.estimatedCostUSD).toBe(+(r.total * CONFIG.modelRate[model]).toFixed(6));
        const isWinner = r.ok && r.total === best && receipt.winner === r.stack;
        if (!r.ok || isWinner || best === Infinity) {
          expect(s.additionalTasks).toBeNull();
          expect(s.savingsSummary).toBeNull();
        } else {
          const extra = Math.floor((r.total - best) / best);
          expect(s.additionalTasks).toBe(extra);
          expect(s.savingsSummary).toBe(extra > 0 ? `${extra} more task${extra !== 1 ? 's' : ''} at the same budget` : 'roughly equal cost');
        }
      }
      // winner = first passing stack (display order) with the lowest tokens per correct task
      if (!passing.length) expect(receipt.winner).toBe('none');
      else expect(receipt.winner).toBe(passing.find(r => r.total === best).stack);
      expect(receipt.model).toBe(model);
    }), RUNS);
  });
});

// ── 3. receipt stability ─────────────────────────────────────────────────────

describe('PBT 3: receipt stability', () => {
  test('a receipt survives JSON serialize/parse with an identical hash', () => {
    fc.assert(fc.property(threeRuns, results => {
      const receipt = computeReceipt(results, CONFIG);
      const once = JSON.stringify(receipt);
      const back = JSON.parse(once);
      const twice = JSON.stringify(back);
      expect(sha256(twice)).toBe(sha256(once));
      expect(twice).toBe(once);
      // every field that is a finite value comes back equal; the only change JSON may make
      // is a non-finite number (tokensPerCorrectTask of a failed run) becoming null
      expect(back.runId).toBe(receipt.runId);
      expect(back.winner).toBe(receipt.winner);
      expect(back.generatedAt).toBe(receipt.generatedAt);
      back.stacks.forEach((s, i) => {
        const orig = receipt.stacks[i];
        for (const k of Object.keys(orig)) {
          if (typeof orig[k] === 'number' && !Number.isFinite(orig[k])) expect(s[k]).toBeNull();
          else expect(s[k]).toEqual(orig[k]);
        }
      });
    }), RUNS);
  });
});

// ── 4. scoring soundness ─────────────────────────────────────────────────────

const word = fc.stringMatching(/^[A-Za-z0-9]{1,16}$/);
const okStatus = fc.oneof(fc.constant('ok'), fc.integer({ min: 200, max: 299 }));
const badStatus = fc.oneof(
  fc.constant(undefined), fc.constant(null), fc.constant(0), fc.constant(''), fc.constant('200'), fc.constant('OK'),
  fc.integer({ min: 100, max: 199 }), fc.integer({ min: 300, max: 599 }), fc.constant(true),
);
const lettersOnly = fc.stringMatching(/^[a-z]{0,24}$/);

/** Each scenario generator returns the context plus which required steps were completed. */
function stepsFor(done, okValue, badValue) {
  return done ? okValue : badValue;
}

// A failing value is built from symbols only. The expected value is alphanumeric and
// non-empty, so a symbol-only string can never contain it (no oracle re-derivation needed).
const symbols = fc.stringMatching(/^[-_.! ]{0,10}$/);

const s1Case = fc.record({ submitOk: fc.boolean(), factOk: fc.boolean(), expected: word, pad: lettersOnly, status: okStatus, badStatus, miss: symbols })
  .map(g => ({
    scenarioId: 's1',
    ctx: {
      formSubmitStatus: stepsFor(g.submitOk, g.status, g.badStatus),
      expectedFact: g.expected,
      extractedFact: g.factOk ? ` ${g.pad}${g.expected.toUpperCase()}${g.pad} ` : g.miss,
    },
    steps: { submitted: g.submitOk, factMatched: g.factOk },
  }));

const s4Case = fc.record({ found: fc.boolean(), expected: word, pad: lettersOnly, other: symbols })
  .map(g => ({
    scenarioId: 's4',
    ctx: { extractedText: g.found ? `${g.pad} ${g.expected.toLowerCase()} ${g.pad}` : g.other, expectedText: g.expected },
    steps: { keyPhraseFound: g.found },
  }));
const s2Case = fc.array(fc.record({ cited: fc.boolean(), answered: fc.boolean(), n: fc.integer({ min: 1, max: 99 }), fact: word, wrong: word }), { minLength: 1, maxLength: 6 })
  .map(pages => {
    const ctxPages = pages.map(p => ({
      url: `https://example.test/p${p.n}`,
      expectedFact: p.fact,
      reportedUrl: p.cited ? `https://example.test/p${p.n}?x=1` : (p.n % 2 ? undefined : 'https://elsewhere.test/'),
      extractedFact: p.answered ? p.fact : `${p.fact}-${p.wrong}`,
    }));
    const steps = {};
    pages.forEach((p, i) => { steps[`page${i}`] = p.cited && p.answered; });
    return { scenarioId: 's2', ctx: { pages: ctxPages }, steps };
  });

const s3Case = fc.record({
  stateOk: fc.boolean(), submitOk: fc.boolean(), killOk: fc.boolean(), reattached: fc.boolean(),
  fields: fc.dictionary(fc.stringMatching(/^[a-z]{1,8}$/), word, { minKeys: 1, maxKeys: 5 }),
  status: okStatus, badStatus, flipWith: word,
}).map(g => {
  const post = { ...g.fields };
  if (!g.stateOk) { const k = Object.keys(post)[0]; post[k] = `${post[k]}!${g.flipWith}`; }
  const ctx = {
    preKillSnapshot: g.fields,
    postResumeSnapshot: post,
    formSubmitStatus: stepsFor(g.submitOk, g.status, g.badStatus),
    resumeMode: g.reattached ? 'reattached' : 'fresh',
    ...(g.reattached ? { launcherKill: { dead: g.killOk } } : {}),
  };
  const steps = { stateResumed: g.stateOk, submitted: g.submitOk };
  if (g.reattached) steps.launcherKilled = g.killOk;
  return { scenarioId: 's3', ctx, steps };
});

const scoredCase = fc.oneof(s1Case, s2Case, s3Case, s4Case);

describe('PBT 4: scoring soundness', () => {
  test('PASS implies every required step completed; any failed required step never scores PASS', () => {
    fc.assert(fc.property(scoredCase, c => {
      const result = { scenarioId: c.scenarioId, stack: 'glazyr', tokensTotal: 1, actions: [], success: undefined };
      const verdict = verify(result, c.ctx);
      const allDone = Object.values(c.steps).every(Boolean);
      const anyFailed = Object.values(c.steps).some(v => v === false);
      if (verdict.success) expect(allDone).toBe(true);        // PASS => every required step completed
      if (anyFailed) expect(verdict.success).toBe(false);     // failed required step => never PASS
      expect(verdict.success).toBe(allDone);                  // and a clean run does pass
      expect(result.success).toBe(verdict.success);
      expect(typeof verdict.reason).toBe('string');
    }), RUNS);
  });

  test('a scenario with no registered check never scores PASS', () => {
    fc.assert(fc.property(fc.stringMatching(/^[a-z]{5,12}$/).filter(s => !['smoke'].includes(s)), fc.anything(), (id, junk) => {
      const result = { scenarioId: `x-${id}`, success: true };
      expect(verify(result, { formSubmitStatus: 'ok', extractedText: 'a', expectedText: 'a', junk }).success).toBe(false);
      expect(result.success).toBe(false);
    }), RUNS);
  });

  test('a failed run never wins the receipt and never has a finite tokens-per-correct-task', () => {
    fc.assert(fc.property(fc.array(scoredCase, { minLength: 3, maxLength: 3 }), fc.tuple(callList, callList, callList), (cases, calls) => {
      const results = cases.map((c, i) => {
        const r = run(STACKS[i], calls[i], false);
        r.scenarioId = c.scenarioId;
        verify(r, c.ctx);           // success comes from the verifier, not from the generator
        return r;
      });
      const receipt = computeReceipt(results, CONFIG);
      for (const s of receipt.stacks) {
        const r = results.find(x => x.stack === s.stack);
        // a run the intake marks INVALID (e.g. a completed run that served 0 tokens, d5f7c59) is never scored a success
        expect(s.success).toBe(s.status === 'INVALID' ? false : r.success);
        if (s.status === 'INVALID') { expect(receipt.winner).not.toBe(s.stack); continue; }
        if (!r.success) {
          expect(s.tokensPerCorrectTask).toBe(Infinity);
          expect(receipt.winner).not.toBe(s.stack);
          expect(s.additionalTasks).toBeNull();
        }
      }
      if (results.every(r => !r.success)) expect(receipt.winner).toBe('none');
    }), RUNS);
  });
});

// ── 5 and 6: instrumentation failures are INVALID, never scored ──────────────

import { computeReceiptFor } from '../harness/registry/receipt.js';

const bothReceipts = results => [
  ['computeReceipt', computeReceipt(results, CONFIG)],
  ['computeReceiptFor', computeReceiptFor(results, CONFIG)],
];

/** A run that completed (success true) but reported no tokens at all. */
const zeroRun = (stack, withAction) => ({
  runId: 'r', scenarioId: 's1', model: 'm', stack,
  tokensIn: 0, tokensOut: 0, tokensTotal: 0,
  actions: withAction ? [{ seq: 1, tool: 't', tokensIn: 0, tokensOut: 0, durationMs: 1 }] : [],
  success: true, latencyMs: 1,
});

const finiteNonNegative = n => typeof n === 'number' && Number.isFinite(n) && n >= 0;

describe('PBT 5: zero-token runs', () => {
  test('a run with zero total tokens can never be scored as a completed-task winner', () => {
    fc.assert(fc.property(threeRuns, fc.integer({ min: 0, max: 2 }), fc.boolean(), (runs, idx, withAction) => {
      const results = runs.map((r, i) => (i === idx ? zeroRun(STACKS[i], withAction) : r));
      for (const [name, receipt] of bothReceipts(results)) {
        const z = receipt.stacks.find(s => s.stack === STACKS[idx]);
        expect([name, receipt.winner]).not.toEqual([name, STACKS[idx]]);
        expect(z.tokensPerCorrectTask).toBe(Infinity);
        expect(z.success).toBe(false);
        expect(z.status).toBe('INVALID');
        expect(typeof z.invalidReason).toBe('string');
        expect(z.invalidReason.length).toBeGreaterThan(0);
        // no other stack is compared against a zero baseline
        for (const s of receipt.stacks) expect(s.additionalTasks === null || Number.isFinite(s.additionalTasks)).toBe(true);
      }
    }), RUNS);
  });
});

/** Token counts a server must never report. */
const badCount = fc.oneof(fc.integer({ min: -5_000_000, max: -1 }), fc.constant(NaN), fc.constant('not-a-number'));

describe('PBT 6: invalid usage', () => {
  test('negative or NaN usage counts can never enter a scored total', () => {
    const badCall = fc.record({ tool: text, a: badCount, b: fc.oneof(badCount, count), which: fc.boolean() })
      .map(({ tool, a, b, which }) => ({ kind: 'usage-raw', tool, tokensIn: which ? a : b, tokensOut: which ? b : a }));
    fc.assert(fc.property(threeRuns, fc.integer({ min: 0, max: 2 }), fc.array(badCall, { minLength: 1, maxLength: 3 }), fc.array(call, { maxLength: 5 }), (runs, idx, bad, good) => {
      // The bad call goes through the real counter, as an adapter would record it.
      const counter = createCounter();
      for (const c of [...good.filter(g => g.kind === 'usage'), ...bad]) {
        counter.recordMcp({ response: { usage: { input_tokens: c.tokensIn, output_tokens: c.tokensOut } }, tool: c.tool, argsStr: '{}', startMs: Date.now() });
      }
      const totals = counter.getTotals();
      const tainted = { runId: 'r', scenarioId: 's1', model: 'm', stack: STACKS[idx], ...totals, actions: counter.getActions(), success: true, latencyMs: 1 };
      const results = runs.map((r, i) => (i === idx ? tainted : r));
      for (const [name, receipt] of bothReceipts(results)) {
        const t = receipt.stacks.find(s => s.stack === STACKS[idx]);
        expect([name, t.status]).toEqual([name, 'INVALID']);
        expect(typeof t.invalidReason).toBe('string');
        expect(t.invalidReason.length).toBeGreaterThan(0);
        expect(t.success).toBe(false);
        expect(t.tokensPerCorrectTask).toBe(Infinity);
        expect(receipt.winner).not.toBe(STACKS[idx]);
        for (const s of receipt.stacks) {
          expect(finiteNonNegative(s.tokensTotal)).toBe(true);
          expect(finiteNonNegative(s.estimatedCostUSD)).toBe(true);
          expect(s.additionalTasks === null || Number.isFinite(s.additionalTasks)).toBe(true);
        }
      }
    }), RUNS);
  });

  test('a tampered total (NaN or negative on the result itself) is never scored either', () => {
    fc.assert(fc.property(threeRuns, fc.integer({ min: 0, max: 2 }), badCount, (runs, idx, bad) => {
      const results = runs.map((r, i) => (i === idx ? { ...r, tokensTotal: bad, success: true } : r));
      for (const [name, receipt] of bothReceipts(results)) {
        const t = receipt.stacks.find(s => s.stack === STACKS[idx]);
        expect([name, t.status]).toEqual([name, 'INVALID']);
        expect(receipt.winner).not.toBe(STACKS[idx]);
        for (const s of receipt.stacks) expect(finiteNonNegative(s.tokensTotal)).toBe(true);
      }
    }), RUNS);
  });
});