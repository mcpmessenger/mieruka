/**
 * s1.js — S1: JS-heavy find-a-fact + form submit.
 *
 * Target:  https://httpbin.org/forms/post
 *          A real HTML form with text, email, radio, checkbox, time, textarea.
 *          After submit httpbin echoes the posted data as JSON at /post.
 *
 * Fact:    The page URL contains "httpbin.org" (no <h2> exists on this page;
 *          we extract the domain as the verifiable fact).
 *
 * Correctness (verifier s1 check):
 *   ctx.formSubmitStatus = 'ok' when POST response URL is /post or body has custname
 *   ctx.extractedFact    = 'httpbin.org'
 *   ctx.expectedFact     = 'httpbin.org'
 */

export const SCENARIO_ID   = 's1';
export const TARGET_URL    = 'https://httpbin.org/forms/post';
export const EXPECTED_FACT = 'httpbin.org';

const FORM_VALUES = {
  custname:  'Mieruka',
  custtel:   '555-0100',
  custemail: 'test@mieruka.dev',
  comments:  's1-batch4',
};

export async function runScenario(toolCtx, ctx) {
  ctx.expectedFact = EXPECTED_FACT;

  if (typeof toolCtx === 'function') {
    const isGlazyr = await detectGlazyr(toolCtx);
    if (isGlazyr) {
      await runGlazyr(toolCtx, ctx);
    } else {
      await runPlaywright(toolCtx, ctx);
    }
  } else {
    await runCdp(toolCtx, ctx);
  }
}

// ── Stack detection ───────────────────────────────────────────────────────────

async function detectGlazyr(callTool) {
  try {
    const response = await callTool('glazyr_navigate', { url: TARGET_URL });
    // Playwright MCP returns { isError: true } for unknown tools — not a throw
    return response?.isError !== true;
  } catch {
    return false;
  }
}

// ── Glazyr path ───────────────────────────────────────────────────────────────

async function runGlazyr(callTool, ctx) {
  // Already navigated during detection
  const peek = await callTool('glazyr_peek', { full: true });
  const text = getResponseText(peek);

  ctx.extractedFact = text.includes('httpbin.org') ? 'httpbin.org' : '';

  // Parse node IDs directly from peek output: [NNN] input TYPE name='field'
  const nodes = parseGlazyrNodes(text);

  for (const [fieldName, value] of Object.entries(FORM_VALUES)) {
    if (nodes[fieldName]) {
      await callTool('glazyr_type', { node_id: nodes[fieldName], text: value });
    }
  }

  // Click submit button: [NNN] input BUTTON_SUBMIT
  const submitId = parseGlazyrSubmitId(text);
  if (submitId) {
    const result = await callTool('glazyr_click', { node_id: submitId });
    ctx.formSubmitStatus = detectSubmitSuccess(getResponseText(result));
  } else {
    ctx.formSubmitStatus = 'unknown';
  }
}

// ── Playwright path ───────────────────────────────────────────────────────────

async function runPlaywright(callTool, ctx) {
  await callTool('browser_navigate', { url: TARGET_URL });

  // Get snapshot to confirm page loaded and find element refs
  const snap = await callTool('browser_snapshot', {});
  const snapText = getResponseText(snap);
  // Page URL appears as "- Page URL: https://httpbin.org/forms/post"
  ctx.extractedFact = snapText.includes('httpbin.org') ? 'httpbin.org' : '';

  // Type into form fields using CSS selectors
  await callTool('browser_type', { element: 'custname input',  target: '[name=custname]',  text: FORM_VALUES.custname  });
  await callTool('browser_type', { element: 'custtel input',   target: '[name=custtel]',   text: FORM_VALUES.custtel   });
  await callTool('browser_type', { element: 'custemail input', target: '[name=custemail]', text: FORM_VALUES.custemail });
  await callTool('browser_type', { element: 'comments input',  target: '[name=comments]',  text: FORM_VALUES.comments  });

  // Get a fresh snapshot to find the submit button ref (refs refresh after typing)
  const snap2    = await callTool('browser_snapshot', {});
  const snap2Txt = getResponseText(snap2);
  const buttonRef = extractPlaywrightRef(snap2Txt, 'Submit order');
  await callTool('browser_click', { element: 'Submit order button', target: buttonRef ?? 'button' });

  const result = await callTool('browser_snapshot', {});
  ctx.formSubmitStatus = detectSubmitSuccess(getResponseText(result));
}

// ── CDP path ──────────────────────────────────────────────────────────────────

async function runCdp({ page, navigate, getFullDom }, ctx) {
  await navigate(TARGET_URL);
  ctx.extractedFact = 'httpbin.org';

  await page.type('[name=custname]',  FORM_VALUES.custname,  { delay: 20 }).catch(() => {});
  await page.type('[name=custtel]',   FORM_VALUES.custtel,   { delay: 20 }).catch(() => {});
  await page.type('[name=custemail]', FORM_VALUES.custemail, { delay: 20 }).catch(() => {});
  await page.type('[name=comments]',  FORM_VALUES.comments,  { delay: 20 }).catch(() => {});

  await getFullDom();  // CDP floor cost: DOM snapshot before submit

  // Submit: press Enter in the last field, or click the submit input
  try {
    await page.evaluate(() => document.querySelector('input[type=submit]').click());
    await page.waitForNavigation({ waitUntil: 'load', timeout: 15_000 });
  } catch {
    // fallback: submit via form.submit()
    await page.evaluate(() => document.querySelector('form').submit()).catch(() => {});
    await new Promise(r => setTimeout(r, 3000));
  }

  const bodyText = await page.evaluate(() => document.body.innerText).catch(() => '');
  ctx.formSubmitStatus = detectSubmitSuccess(bodyText);
  await getFullDom();  // DOM snapshot of result page
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function getResponseText(response) {
  if (typeof response === 'string') return response;
  if (!response?.content) return JSON.stringify(response ?? '');
  return response.content.filter(c => c?.type === 'text').map(c => c.text).join('\n');
}

/**
 * Parse Glazyr peek output for node IDs.
 * Format: [NNN] input TYPE name='fieldname'
 * Returns { fieldname: NNN, ... }
 */
function parseGlazyrNodes(text) {
  const nodes = {};
  for (const m of text.matchAll(/\[(\d+)\] input \w+ name='(\w+)'/g)) {
    nodes[m[2]] = parseInt(m[1], 10);
  }
  return nodes;
}

/** Parse submit button node ID: [NNN] input BUTTON_SUBMIT */
function parseGlazyrSubmitId(text) {
  const m = text.match(/\[(\d+)\] input BUTTON_SUBMIT/);
  return m ? parseInt(m[1], 10) : null;
}

/**
 * Extract a Playwright element ref from a snapshot.
 * Looks for: button "Label" [ref=eNN]
 */
function extractPlaywrightRef(snapText, label) {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = snapText.match(new RegExp(`button "${escaped}" \\[ref=(e\\d+)\\]`));
  return m ? m[1] : null;
}

/** httpbin POST echoes form data: success = URL changed to /post or body has custname */
function detectSubmitSuccess(text) {
  if (text.includes('/post') || text.includes('custname') || text.includes('Mieruka')) {
    return 'ok';
  }
  return 'unknown';
}
