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

  const W = 'https://en.wikipedia.org/wiki/';
  const pages = (overrides = {}) => [
    { url: W + 'Ada_Lovelace',      expectedFact: '1815', reportedUrl: W + 'Ada_Lovelace',      extractedFact: '1815' },
    { url: W + 'Charles_Babbage',   expectedFact: '1791', reportedUrl: W + 'Charles_Babbage',   extractedFact: '1791' },
    { url: W + 'Analytical_engine', expectedFact: '1837', reportedUrl: W + 'Analytical_engine', extractedFact: '1837' },
  ].map(p => ({ ...p, ...(overrides[p.url.split('/').pop()] ?? {}) }));

  test('passes when every page is cited and answered', () => {
    const vr = verify({ ...baseResult }, { pages: pages() });
    expect(vr.success).toBe(true);
    expect(vr.reason).toMatch(/3\/3 pages/);
  });

  test('fails when a later page was read only partially (fact missing)', () => {
    const vr = verify({ ...baseResult }, { pages: pages({ Charles_Babbage: { extractedFact: null } }) });
    expect(vr.success).toBe(false);
    expect(vr.reason).toMatch(/Charles_Babbage: fact not found/);
  });

  test('fails when a page is not cited, even if the other two are', () => {
    const vr = verify({ ...baseResult }, { pages: pages({ Analytical_engine: { reportedUrl: W + 'Ada_Lovelace' } }) });
    expect(vr.success).toBe(false);
    expect(vr.reason).toMatch(/Analytical_engine: not cited/);
  });

  test('fails when a fact is wrong', () => {
    const vr = verify({ ...baseResult }, { pages: pages({ Ada_Lovelace: { extractedFact: '1852' } }) });
    expect(vr.success).toBe(false);
  });

  test('fails when ctx.pages is missing', () => {
    expect(verify({ ...baseResult }, {}).success).toBe(false);
  });
});

// ── S3 ────────────────────────────────────────────────────────────────────────
describe('S3 correctness check', () => {
  const baseResult = { scenarioId: 's3', stack: 'cdp', success: false };

  test('re-attached resume fails if the launcher kill was not confirmed', () => {
    const snap = { name: 'Alice' };
    const ctx = { resumeMode: 'reattached', launcherKill: { dead: false, refused: 'could not identify launcher' },
      preKillSnapshot: snap, postResumeSnapshot: { ...snap }, formSubmitStatus: 'ok' };
    const vr = verify({ ...baseResult }, ctx);
    expect(vr.success).toBe(false);
    expect(vr.reason).toMatch(/Launcher kill not confirmed/);
  });

  test('re-attached resume fails with no kill record at all', () => {
    const snap = { name: 'Alice' };
    const ctx = { resumeMode: 'reattached', preKillSnapshot: snap, postResumeSnapshot: { ...snap }, formSubmitStatus: 'ok' };
    expect(verify({ ...baseResult }, ctx).success).toBe(false);
  });

  test('re-attached resume passes after a confirmed kill with matching state', () => {
    const snap = { name: 'Alice' };
    const ctx = { resumeMode: 'reattached', launcherKill: { pid: 123, signal: 'SIGKILL', dead: true },
      preKillSnapshot: snap, postResumeSnapshot: { ...snap }, formSubmitStatus: 'ok' };
    expect(verify({ ...baseResult }, ctx).success).toBe(true);
  });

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
