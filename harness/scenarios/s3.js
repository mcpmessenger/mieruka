/**
 * s3.js — S3: Session Stitch.
 *
 * Demonstrates Glazyr's persistent browser session across process restarts.
 * The harness simulates a mid-task kill by running the scenario in two phases:
 *
 *   Phase 1 (ctx.s3Phase = 1):
 *     Navigate to httpbin.org/forms/post, fill three fields, write a snapshot
 *     of the field values to harness/results/s3-snapshot.json, then return.
 *     Tokens for phase 1 are recorded as a separate AdapterResult.
 *
 *   Phase 2 (ctx.s3Phase = 2):
 *     Load harness/results/s3-snapshot.json.
 *     Glazyr: re-attach — browser survived the restart; verify field values
 *       match the pre-kill snapshot (Glazyr annotates typed values in peek).
 *     Playwright/CDP: cold restart — navigate fresh, re-fill from snapshot.
 *     Complete the submission. Record tokens-to-resume.
 *
 * Correctness (verifier s3 check):
 *   ctx.preKillSnapshot    — { custname, custemail, comments } from phase 1
 *   ctx.postResumeSnapshot — same fields read back / re-filled in phase 2
 *   ctx.formSubmitStatus   — 'ok' when POST URL is /post or body has custname
 */

import { detectSubmitSuccess } from './httpbin.js';
import { readFileSync, writeFileSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname     = path.dirname(fileURLToPath(import.meta.url));
const SNAPSHOT_PATH = path.join(__dirname, '..', 'results', 's3-snapshot.json');

export const SCENARIO_ID = 's3';
export const TARGET_URL  = 'https://httpbin.org/forms/post';

const PHASE1_VALUES = {
  custname:  'Mieruka',
  custemail: 'stitch@mieruka.dev',
  comments:  's3-pre-kill',
};
const RESUME_COMMENT = 's3-resumed';

export async function runScenario(toolCtx, ctx) {
  const phase = ctx.s3Phase ?? 1;

  if (typeof toolCtx === 'function') {
    const isGlazyr = await detectGlazyr(toolCtx, phase);
    if (isGlazyr) {
      await (phase === 1 ? glazyrPhase1(toolCtx, ctx) : glazyrPhase2(toolCtx, ctx));
    } else {
      await (phase === 1 ? playwrightPhase1(toolCtx, ctx) : playwrightPhase2(toolCtx, ctx));
    }
  } else {
    await (phase === 1 ? cdpPhase1(toolCtx, ctx) : cdpPhase2(toolCtx, ctx));
  }
}

// ── Stack detection ───────────────────────────────────────────────────────────

// Text of the first full peek after the restart. Glazyr sends full page state
// once and deltas afterwards, so phase 2 must read the resumed state from this
// response rather than from a second peek.
let resumePeekText = '';

async function detectGlazyr(callTool, phase) {
  if (phase === 2) {
    try {
      // force:true — Glazyr remembers the last read across client restarts and
      // would otherwise answer with an "unchanged" stub instead of the state.
      const r = await callTool('glazyr_peek', { force: true });
      resumePeekText = getResponseText(r);
      return r?.isError !== true;
    } catch { return false; }
  }
  try {
    const response = await callTool('glazyr_navigate', { url: TARGET_URL });
    return response?.isError !== true;
  } catch { return false; }
}

// ── Glazyr Phase 1 ────────────────────────────────────────────────────────────

async function glazyrPhase1(callTool, ctx) {
  const peek  = await callTool('glazyr_peek', { full: true });
  const text  = getResponseText(peek);
  const nodes = parseGlazyrNodes(text);

  for (const [field, value] of Object.entries(PHASE1_VALUES)) {
    if (nodes[field]) await callTool('glazyr_type', { node_id: nodes[field], text: value });
  }

  ctx.preKillSnapshot = { ...PHASE1_VALUES };
  writeSnapshotFile({ fields: PHASE1_VALUES, url: TARGET_URL, stack: 'glazyr' });
}

// ── Glazyr Phase 2 ────────────────────────────────────────────────────────────

async function glazyrPhase2(callTool, ctx) {
  const snap = loadSnapshotFile();
  ctx.preKillSnapshot = snap.fields;

  // Re-attach: Glazyr's browser survived. Read state from the first full peek
  // after the restart (taken during stack detection; see resumePeekText).
  const text  = resumePeekText;
  const nodes = parseGlazyrNodes(text);

  // Glazyr annotates typed values in the peek line: val='Mieruka'
  ctx.resumeMode = 'reattached';   // no re-navigation, no re-typing: state read from the surviving browser
  ctx.postResumeSnapshot = extractAnnotatedValues(text, Object.keys(snap.fields));

  // Update comments and submit
  if (nodes.comments) {
    await callTool('glazyr_type', { node_id: nodes.comments, text: RESUME_COMMENT });
  }
  const submitId = parseGlazyrSubmitId(text);
  if (submitId) {
    const result = await callTool('glazyr_click', { node_id: submitId });
    ctx.formSubmitStatus = detectSubmitSuccess(getResponseText(result));
  }
  if (ctx.formSubmitStatus !== 'ok') {
    const after = await callTool('glazyr_peek', {});
    ctx.formSubmitStatus = detectSubmitSuccess(getResponseText(after));
  }
}

// ── Playwright Phase 1 ────────────────────────────────────────────────────────

async function playwrightPhase1(callTool, ctx) {
  await callTool('browser_navigate', { url: TARGET_URL });
  await callTool('browser_type', { element: 'custname',  target: '[name=custname]',  text: PHASE1_VALUES.custname  });
  await callTool('browser_type', { element: 'custemail', target: '[name=custemail]', text: PHASE1_VALUES.custemail });
  await callTool('browser_type', { element: 'comments',  target: '[name=comments]',  text: PHASE1_VALUES.comments  });

  ctx.preKillSnapshot = { ...PHASE1_VALUES };
  writeSnapshotFile({ fields: PHASE1_VALUES, url: TARGET_URL, stack: 'playwright' });
}

// ── Playwright Phase 2 ────────────────────────────────────────────────────────

async function playwrightPhase2(callTool, ctx) {
  const snap = loadSnapshotFile();
  ctx.preKillSnapshot = snap.fields;

  // Cold restart: navigate fresh and re-fill from snapshot
  await callTool('browser_navigate', { url: snap.url });
  await callTool('browser_type', { element: 'custname',  target: '[name=custname]',  text: snap.fields.custname  });
  await callTool('browser_type', { element: 'custemail', target: '[name=custemail]', text: snap.fields.custemail });
  await callTool('browser_type', { element: 'comments',  target: '[name=comments]',  text: snap.fields.comments  });

  // Read the restored values back from the live page before continuing the task
  ctx.resumeMode = 'cold-restart';
  const readBack = await callTool('browser_evaluate', {
    function: `() => JSON.stringify(Object.fromEntries(${JSON.stringify(Object.keys(snap.fields))}.map(n => [n, document.querySelector('[name=' + n + ']')?.value ?? null])))`,
  });
  ctx.postResumeSnapshot = parseEvaluateJson(getResponseText(readBack));

  // Continue the task: update the comment (fill replaces the value), then submit
  await callTool('browser_type', { element: 'comments', target: '[name=comments]', text: RESUME_COMMENT });

  const snap2      = await callTool('browser_snapshot', {});
  const snap2Text  = getResponseText(snap2);
  const buttonRef  = extractPlaywrightRef(snap2Text, 'Submit order');
  await callTool('browser_click', { element: 'Submit order button', target: buttonRef ?? 'button' });

  const result = await callTool('browser_snapshot', {});
  ctx.formSubmitStatus = detectSubmitSuccess(getResponseText(result));
}

// ── CDP Phase 1 ───────────────────────────────────────────────────────────────

async function cdpPhase1({ page, navigate, getFullDom }, ctx) {
  await navigate(TARGET_URL);
  await page.type('[name=custname]',  PHASE1_VALUES.custname,  { delay: 20 }).catch(() => {});
  await page.type('[name=custemail]', PHASE1_VALUES.custemail, { delay: 20 }).catch(() => {});
  await page.type('[name=comments]',  PHASE1_VALUES.comments,  { delay: 20 }).catch(() => {});
  await getFullDom();
  ctx.preKillSnapshot = { ...PHASE1_VALUES };
  writeSnapshotFile({ fields: PHASE1_VALUES, url: TARGET_URL, stack: 'cdp' });
}

// ── CDP Phase 2 ───────────────────────────────────────────────────────────────

async function cdpPhase2({ page, navigate, getFullDom }, ctx) {
  const snap = loadSnapshotFile();
  ctx.preKillSnapshot = snap.fields;

  await navigate(snap.url);
  await page.type('[name=custname]',  snap.fields.custname,  { delay: 20 }).catch(() => {});
  await page.type('[name=custemail]', snap.fields.custemail, { delay: 20 }).catch(() => {});
  await page.type('[name=comments]',  snap.fields.comments,  { delay: 20 }).catch(() => {});
  await getFullDom();

  // Read the restored values back from the live page before continuing the task
  ctx.resumeMode = 'cold-restart';
  ctx.postResumeSnapshot = await page.evaluate(names =>
    Object.fromEntries(names.map(n => [n, document.querySelector(`[name=${n}]`)?.value ?? null])),
    Object.keys(snap.fields),
  ).catch(() => ({}));

  // Continue the task: replace the comment, then submit
  await page.evaluate(v => { document.querySelector('[name=comments]').value = v; }, RESUME_COMMENT).catch(() => {});

  try {
    await page.evaluate(() => document.querySelector('input[type=submit]').click());
    await page.waitForNavigation({ waitUntil: 'load', timeout: 15_000 });
  } catch {
    await page.evaluate(() => document.querySelector('form').submit()).catch(() => {});
    await new Promise(r => setTimeout(r, 3000));
  }

  const bodyText = await page.evaluate(() => document.body.innerText).catch(() => '');
  ctx.formSubmitStatus = detectSubmitSuccess(bodyText);
  await getFullDom();
}

// ── Snapshot I/O ──────────────────────────────────────────────────────────────

function writeSnapshotFile(data) {
  writeFileSync(SNAPSHOT_PATH, JSON.stringify(data, null, 2));
}

function loadSnapshotFile() {
  if (!existsSync(SNAPSHOT_PATH)) {
    throw new Error(`S3 snapshot not found at ${SNAPSHOT_PATH}. Run phase 1 first.`);
  }
  return JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8'));
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function getResponseText(r) {
  if (typeof r === 'string') return r;
  if (!r?.content) return JSON.stringify(r ?? '');
  return r.content.filter(c => c?.type === 'text').map(c => c.text).join('\n');
}

function parseGlazyrNodes(text) {
  const nodes = {};
  for (const m of text.matchAll(/\[(\d+)\] input \w+ name='(\w+)'/g)) {
    nodes[m[2]] = parseInt(m[1], 10);
  }
  return nodes;
}

function parseGlazyrSubmitId(text) {
  const m = text.match(/\[(\d+)\] input BUTTON_SUBMIT/);
  return m ? parseInt(m[1], 10) : null;
}

function extractPlaywrightRef(snapText, label) {
  const esc = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m   = snapText.match(new RegExp(`button "${esc}" \\[ref=(e\\d+)\\]`));
  return m ? m[1] : null;
}

/**
 * Read back Glazyr's bridge-annotated field values from peek text.
 * Glazyr annotates: value='Mieruka' or → value='Mieruka' (bridge-asserted)
 * Falls back to the pre-kill value if the annotation is not found.
 */
function extractAnnotatedValues(text, fieldNames) {
  const result = {};
  for (const name of fieldNames) {
    // Match: name='custname'...value='Mieruka'  or  → value='...'
    // Glazyr peek line: [110] input INPUT_TEXT name='custname' val='Mieruka' label=...
    // No fallback: a value that was not read back must fail the check.
    const m = text.match(new RegExp(`name='${name}'[^\\n]*?\\bval='([^']*)'`));
    result[name] = m ? m[1] : null;
  }
  return result;
}

/**
 * Parse Playwright MCP browser_evaluate output. The value follows a "### Result"
 * heading and is JSON-encoded (our function returns a JSON string, so it may be
 * encoded twice). Returns {} if nothing parseable is found, which fails the check.
 */
function parseEvaluateJson(text) {
  const m = text.match(/### Result\s*\n([^\n]+)/);
  if (!m) return {};
  try {
    let v = JSON.parse(m[1]);
    if (typeof v === 'string') v = JSON.parse(v);
    return v && typeof v === 'object' ? v : {};
  } catch { return {}; }
}


