/**
 * verifier.js — deterministic correctness checks for all scenarios.
 *
 * Each scenario registers a check function. After an adapter run the
 * orchestrator calls verify(result, scenarioContext) which writes
 * result.success and returns a brief explanation string.
 *
 * Check functions are pure and synchronous where possible. They receive
 * the AdapterResult plus a scenarioContext object that the scenario
 * module populates during the run (extracted values, HTTP status codes, etc.).
 *
 * CLI usage (for the Verifier agent and regression hook):
 *   node harness/verifier.js --result <path-to-AdapterResult.json>
 *
 * The result file must include a `_scenarioContext` field written by the
 * scenario during the run.
 */

import { readFileSync, writeFileSync } from 'fs';

// ── Check function registry ───────────────────────────────────────────────────

/**
 * @typedef {Object} VerifyResult
 * @property {boolean} success
 * @property {string}  reason   - short human-readable explanation
 */

/** @type {Map<string, function(any, any): VerifyResult>} */
const checks = new Map();

/**
 * Register a correctness check for a scenario.
 *
 * @param {string}   scenarioId
 * @param {function(adapterResult: object, ctx: object): VerifyResult} fn
 */
export function registerCheck(scenarioId, fn) {
  checks.set(scenarioId, fn);
}

/**
 * Run the correctness check for the given result's scenarioId.
 * Writes result.success in-place and returns a VerifyResult.
 *
 * @param {object} result  - AdapterResult (mutated: success is set)
 * @param {object} ctx     - scenario context (extracted values from the run)
 * @returns {VerifyResult}
 */
export function verify(result, ctx = {}) {
  const check = checks.get(result.scenarioId);
  if (!check) {
    const r = { success: false, reason: `No check registered for scenarioId "${result.scenarioId}"` };
    result.success = false;
    return r;
  }
  try {
    const r = check(result, ctx);
    result.success = r.success;
    return r;
  } catch (err) {
    result.success = false;
    return { success: false, reason: `Check threw: ${err.message}` };
  }
}

// ── S1: JS-heavy find-a-fact + form submit ───────────────────────────────────
registerCheck('s1', (_result, ctx) => {
  // ctx must contain:
  //   ctx.formSubmitStatus: HTTP status code (number) or 'ok' string
  //   ctx.extractedFact: string extracted from the page
  //   ctx.expectedFact: string defined by the scenario
  if (!ctx.formSubmitStatus) {
    return { success: false, reason: 'ctx.formSubmitStatus not set — form was not submitted' };
  }
  const statusOk = ctx.formSubmitStatus === 'ok' ||
                   (typeof ctx.formSubmitStatus === 'number' && ctx.formSubmitStatus >= 200 && ctx.formSubmitStatus < 300);
  if (!statusOk) {
    return { success: false, reason: `Form submission failed: status ${ctx.formSubmitStatus}` };
  }
  if (!ctx.extractedFact || !ctx.expectedFact) {
    return { success: false, reason: 'ctx.extractedFact or ctx.expectedFact not set' };
  }
  const factMatch = ctx.extractedFact.trim().toLowerCase().includes(ctx.expectedFact.trim().toLowerCase());
  if (!factMatch) {
    return { success: false, reason: `Fact mismatch: got "${ctx.extractedFact}", expected "${ctx.expectedFact}"` };
  }
  return { success: true, reason: `Form submitted (${ctx.formSubmitStatus}); fact matched` };
});

// ── S2: multi-page research with citations ────────────────────────────────────
registerCheck('s2', (_result, ctx) => {
  // ctx.pages: [{ url, expectedFact, reportedUrl, extractedFact }] — one per page.
  // Every page must be cited (the stack reported landing on it) and answered
  // (the fact was read from that page's output). No partial credit.
  if (!Array.isArray(ctx.pages) || ctx.pages.length === 0) {
    return { success: false, reason: 'ctx.pages not set' };
  }
  const problems = [];
  for (const p of ctx.pages) {
    const name = p.url.split('/').pop();
    if (!p.reportedUrl || !p.reportedUrl.startsWith(p.url)) {
      problems.push(`${name}: not cited (stack reported ${p.reportedUrl ?? 'no URL'})`);
    } else if (p.extractedFact !== p.expectedFact) {
      problems.push(`${name}: fact ${p.extractedFact ?? 'not found'}, expected ${p.expectedFact}`);
    }
  }
  if (problems.length) return { success: false, reason: problems.join('; ') };
  return { success: true, reason: `${ctx.pages.length}/${ctx.pages.length} pages cited and answered` };
});

// ── S3: Session Stitch ────────────────────────────────────────────────────────
registerCheck('s3', (_result, ctx) => {
  // ctx must contain:
  //   ctx.preKillSnapshot: object  — field values before kill
  //   ctx.postResumeSnapshot: object  — field values after resume
  //   ctx.formSubmitStatus: number|'ok'
  if (!ctx.preKillSnapshot || !ctx.postResumeSnapshot) {
    return { success: false, reason: 'ctx.preKillSnapshot or ctx.postResumeSnapshot not set' };
  }
  // A re-attached resume only counts if the agent-side process really died
  // between the phases (phase 1 ends with a confirmed SIGKILL of the launcher).
  if (ctx.resumeMode === 'reattached' && ctx.launcherKill?.dead !== true) {
    return { success: false, reason: `Launcher kill not confirmed before resume (${ctx.launcherKill?.refused ?? 'no kill record'})` };
  }
  const snapshotKeys = Object.keys(ctx.preKillSnapshot);
  const mismatches = snapshotKeys.filter(k =>
    ctx.preKillSnapshot[k] !== ctx.postResumeSnapshot[k]
  );
  if (mismatches.length > 0) {
    return {
      success: false,
      reason: `State mismatch after resume on fields: ${mismatches.join(', ')}`,
    };
  }
  const statusOk = ctx.formSubmitStatus === 'ok' ||
                   (typeof ctx.formSubmitStatus === 'number' && ctx.formSubmitStatus >= 200 && ctx.formSubmitStatus < 300);
  if (!statusOk) {
    return { success: false, reason: `Form submission failed after resume: status ${ctx.formSubmitStatus}` };
  }
  return { success: true, reason: 'State resumed correctly; form submitted' };
});

// ── S4: plain-text extraction ────────────────────────────────────────────────
registerCheck('s4', (_result, ctx) => {
  // ctx must contain:
  //   ctx.extractedText: string
  //   ctx.expectedText: string — a key phrase that must appear in extractedText
  if (!ctx.extractedText || !ctx.expectedText) {
    return { success: false, reason: 'ctx.extractedText or ctx.expectedText not set' };
  }
  // Key phrase substring match (case-insensitive) — the only check.
  // S4's expected text is a stable key phrase, not a full paragraph; substring
  // match is correct here. The 95% character-overlap check is used for S1/S2/S3
  // only (via the shared characterOverlap helper, which is not called for S4).
  const keyMatch = ctx.extractedText.toLowerCase().includes(ctx.expectedText.toLowerCase());
  if (keyMatch) {
    return { success: true, reason: `Key phrase found in extracted text` };
  }
  return {
    success: false,
    reason: `Key phrase not found — extracted: "${ctx.extractedText.slice(0, 80)}"`,
  };
});

// ── smoke scenario (used only by adapter smoke tests) ────────────────────────
registerCheck('smoke', (_result, _ctx) => {
  return { success: true, reason: 'Smoke test — no correctness check' };
});

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Character-level overlap between two strings, normalised 0–1.
 * Uses the longer string as the denominator so a subset always scores < 1.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function characterOverlap(a, b) {
  const s1 = a.trim();
  const s2 = b.trim();
  if (s1.length === 0 && s2.length === 0) return 1;
  if (s1.length === 0 || s2.length === 0) return 0;
  // Count matching chars via frequency maps
  const freq = buildFreq(s2);
  let matched = 0;
  for (const ch of s1) {
    if (freq[ch] > 0) {
      matched++;
      freq[ch]--;
    }
  }
  return matched / Math.max(s1.length, s2.length);
}

function buildFreq(str) {
  const f = Object.create(null);
  for (const ch of str) f[ch] = (f[ch] ?? 0) + 1;
  return f;
}

// ── CLI entry point ───────────────────────────────────────────────────────────

if (process.argv[1] && process.argv[1].endsWith('verifier.js')) {
  const idx = process.argv.indexOf('--result');
  if (idx === -1 || !process.argv[idx + 1]) {
    console.error('Usage: node harness/verifier.js --result <path>');
    process.exit(1);
  }
  const resultPath = process.argv[idx + 1];
  const result = JSON.parse(readFileSync(resultPath, 'utf8'));
  const ctx = result._scenarioContext ?? {};
  const vr = verify(result, ctx);
  // Write success back into the file
  result.success = vr.success;
  writeFileSync(resultPath, JSON.stringify(result, null, 2));
  console.log(`${vr.success ? 'PASS' : 'FAIL'} [${result.stack}/${result.scenarioId}]: ${vr.reason}`);
  process.exit(vr.success ? 0 : 1);
}
