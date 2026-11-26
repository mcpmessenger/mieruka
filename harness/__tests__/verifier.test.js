/**
 * verifier.test.js — T07 done-when tests for harness/verifier.js
 *
 * Tests:
 *  S1 — pass and fail cases
 *  S2 — pass and fail cases
 *  S3 — pass and fail cases
 *  S4 — pass and fail cases (character overlap threshold)
 *  edge — unknown scenarioId returns failure
 *  edge — check that throws is caught and returns failure
 *  integration — verify() mutates result.success in-place
 */

import { verify, registerCheck } from '../verifier.js';

// ── S1 ────────────────────────────────────────────────────────────────────────
describe('S1 correctness check', () => {
  const baseResult = { scenarioId: 's1', stack: 'glazyr', success: false };

  test('passes when form status ok and fact matches', () => {
    const r   = { ...baseResult };
    const ctx = { formSubmitStatus: 'ok', extractedFact: 'HTML Form', expectedFact: 'HTML Form' };
    const vr  = verify(r, ctx);
    expect(vr.success).toBe(true);
    expect(r.success).toBe(true);
  });

  test('passes with numeric 200 status', () => {
    const r   = { ...baseResult };
    const ctx = { formSubmitStatus: 200, extractedFact: 'HTML Form', expectedFact: 'HTML Form' };
    expect(verify(r, ctx).success).toBe(true);
  });

  test('fails when form status not set', () => {
    const r   = { ...baseResult };
    const vr  = verify(r, {});
    expect(vr.success).toBe(false);
    expect(vr.reason).toMatch(/formSubmitStatus not set/);
  });

  test('fails when form status is 500', () => {
    const r   = { ...baseResult };
    const ctx = { formSubmitStatus: 500, extractedFact: 'HTML Form', expectedFact: 'HTML Form' };
    expect(verify(r, ctx).success).toBe(false);
  });

  test('fails when fact does not match', () => {
    const r   = { ...baseResult };
    const ctx = { formSubmitStatus: 'ok', extractedFact: 'Wrong Heading', expectedFact: 'HTML Form' };
    const vr  = verify(r, ctx);
    expect(vr.success).toBe(false);
    expect(vr.reason).toMatch(/Fact mismatch/);
  });
});

// ── S2 ────────────────────────────────────────────────────────────────────────
describe('S2 correctness check', () => {
  const baseResult = { scenarioId: 's2', stack: 'playwright', success: false };

  test('passes with 3 matching domains and correct fact', () => {
    const ctx = {
      citationUrls:    ['https://en.wikipedia.org/wiki/A', 'https://bbc.co.uk/news/1', 'https://reuters.com/article/2'],
      expectedDomains: ['wikipedia.org', 'bbc.co.uk', 'reuters.com'],
      extractedFact:   'The capital of France is Paris',
      expectedFact:    'Paris',
    };
    expect(verify({ ...baseResult }, ctx).success).toBe(true);
  });

  test('fails with only 2 matching domains', () => {
    const ctx = {
      citationUrls:    ['https://wikipedia.org/a', 'https://bbc.co.uk/b'],
      expectedDomains: ['wikipedia.org', 'bbc.co.uk', 'reuters.com'],
      extractedFact:   'Paris',
      expectedFact:    'Paris',
    };
    const vr = verify({ ...baseResult }, ctx);
    expect(vr.success).toBe(false);
    expect(vr.reason).toMatch(/2\/3/);
  });

  test('fails when fact does not match', () => {
    const ctx = {
      citationUrls:    ['https://a.com', 'https://b.com', 'https://c.com'],
      expectedDomains: ['a.com', 'b.com', 'c.com'],
      extractedFact:   'London',
      expectedFact:    'Paris',
    };
    expect(verify({ ...baseResult }, ctx).success).toBe(false);
  });
});

// ── S3 ────────────────────────────────────────────────────────────────────────
describe('S3 correctness check', () => {
  const baseResult = { scenarioId: 's3', stack: 'cdp', success: false };

  test('passes when snapshot matches and form submits', () => {
    const snap = { name: 'Alice', email: 'alice@example.com', size: 'medium' };
    const ctx = {
      preKillSnapshot:   snap,
      postResumeSnapshot: { ...snap },
      formSubmitStatus:  200,
    };
    expect(verify({ ...baseResult }, ctx).success).toBe(true);
  });

  test('fails when a snapshot field differs after resume', () => {
    const ctx = {
      preKillSnapshot:    { name: 'Alice', email: 'alice@example.com' },
      postResumeSnapshot: { name: 'Alice', email: 'different@example.com' },
      formSubmitStatus:   200,
    };
    const vr = verify({ ...baseResult }, ctx);
    expect(vr.success).toBe(false);
    expect(vr.reason).toMatch(/email/);
  });

  test('fails when form submit fails after resume', () => {
    const snap = { name: 'Alice' };
    const ctx = {
      preKillSnapshot:    snap,
      postResumeSnapshot: { ...snap },
      formSubmitStatus:   500,
    };
    expect(verify({ ...baseResult }, ctx).success).toBe(false);
  });

  test('fails when snapshots are missing', () => {
    expect(verify({ ...baseResult }, {}).success).toBe(false);
  });
});

// ── S4 ────────────────────────────────────────────────────────────────────────
describe('S4 correctness check', () => {
  const baseResult = { scenarioId: 's4', stack: 'glazyr', success: false };
  const keyPhrase  = 'plain text is a loose term for unformatted text';

  test('passes when key phrase found in extracted text (exact)', () => {
    const ctx = { extractedText: `In computing, ${keyPhrase} or nontextual data.`, expectedText: keyPhrase };
    expect(verify({ ...baseResult }, ctx).success).toBe(true);
  });

  test('passes when key phrase found (case-insensitive)', () => {
    const ctx = { extractedText: `In computing, Plain Text Is A Loose Term For Unformatted Text.`, expectedText: keyPhrase };
    expect(verify({ ...baseResult }, ctx).success).toBe(true);
  });

  test('fails when key phrase absent and overlap too low', () => {
    const ctx = { extractedText: 'Something completely unrelated to the topic at hand.', expectedText: keyPhrase };
    const vr = verify({ ...baseResult }, ctx);
    expect(vr.success).toBe(false);
    expect(vr.reason).toMatch(/Key phrase not found/);
  });

  test('fails when texts are missing', () => {
    expect(verify({ ...baseResult }, {}).success).toBe(false);
  });
});

// ── Edge cases ────────────────────────────────────────────────────────────────
describe('edge cases', () => {
  test('unknown scenarioId returns failure with explanation', () => {
    const r  = { scenarioId: 'nonexistent', stack: 'glazyr', success: false };
    const vr = verify(r, {});
    expect(vr.success).toBe(false);
    expect(vr.reason).toMatch(/No check registered/);
    expect(r.success).toBe(false);
  });

  test('a check that throws is caught and returns failure', () => {
    registerCheck('throwing-test', () => { throw new Error('deliberate error'); });
    const r  = { scenarioId: 'throwing-test', stack: 'cdp', success: false };
    const vr = verify(r, {});
    expect(vr.success).toBe(false);
    expect(vr.reason).toMatch(/deliberate error/);
  });

  test('verify() mutates result.success in-place', () => {
    const r   = { scenarioId: 's1', stack: 'glazyr', success: false };
    const ctx = { formSubmitStatus: 'ok', extractedFact: 'HTML Form', expectedFact: 'HTML Form' };
    verify(r, ctx);
    expect(r.success).toBe(true);
  });
});
