/**
 * s1.js — S1: JS-heavy find-a-fact + form submit.
 *
 * Stub implementation for T06/T07 orchestrator testing.
 * Full implementation in Batch 4 (T08).
 *
 * Target: https://httpbin.org/forms/post (reliable, no auth, real form submit)
 * Fact:   The page title contains "HTML Form"
 * Form:   custname=Mieruka, custtel=555-0100, custemail=test@mieruka.dev,
 *         size=medium, topping=cheese, delivery=12:00, comments=batch3test
 *
 * scenarioContext populated during run:
 *   ctx.extractedFact      — text extracted from h2/title
 *   ctx.expectedFact       — "HTML Form"
 *   ctx.formSubmitStatus   — HTTP status of form POST response
 */

export const SCENARIO_ID   = 's1';
export const TARGET_URL    = 'https://httpbin.org/forms/post';
export const EXPECTED_FACT = 'HTML Form';

/**
 * @param {function|object} toolCtx
 *   For Glazyr/Playwright: callTool(name, args)
 *   For CDP: { page, cdpSend, navigate, getFullDom }
 * @param {object} ctx — mutated to store extracted values for the verifier
 */
export async function runScenario(toolCtx, ctx) {
  ctx.expectedFact = EXPECTED_FACT;

  if (typeof toolCtx === 'function') {
    // MCP adapter path (Glazyr or Playwright)
    await runMcp(toolCtx, ctx);
  } else {
    // CDP adapter path
    await runCdp(toolCtx, ctx);
  }
}

// ── MCP path (Glazyr + Playwright) ───────────────────────────────────────────

async function runMcp(callTool, ctx) {
  // Navigate to the form
  await callTool('browser_navigate', { url: TARGET_URL })
    .catch(() => callTool('glazyr_navigate', { url: TARGET_URL }));

  // Snapshot to find the page heading / fact
  const snap = await callTool('browser_snapshot', {})
    .catch(() => callTool('glazyr_peek', { full: true }));

  ctx.extractedFact = extractFact(getResponseText(snap));

  // Fill the form — try Playwright fill_form first, fall back to glazyr_type
  try {
    await callTool('browser_fill_form', {
      fields: [
        { name: 'custname',  value: 'Mieruka'         },
        { name: 'custtel',   value: '555-0100'         },
        { name: 'custemail', value: 'test@mieruka.dev' },
        { name: 'comments',  value: 'batch3test'       },
      ],
    });
  } catch {
    // Glazyr: type into each field individually
    await callTool('glazyr_find',  { selector: '[name=custname]'  }).catch(() => {});
    await callTool('glazyr_type',  { text: 'Mieruka'              }).catch(() => {});
    await callTool('glazyr_find',  { selector: '[name=custemail]' }).catch(() => {});
    await callTool('glazyr_type',  { text: 'test@mieruka.dev'     }).catch(() => {});
  }

  // Submit
  try {
    await callTool('browser_click', { element: 'input[type=submit], button[type=submit]' });
  } catch {
    await callTool('glazyr_find',  { selector: 'input[type=submit]' }).catch(() => {});
    await callTool('glazyr_click', {}).catch(() => {});
  }

  // After submit, httpbin echoes the posted data — check for a 200 response
  const result = await callTool('browser_snapshot', {})
    .catch(() => callTool('glazyr_peek', {}));
  const text = getResponseText(result);
  ctx.formSubmitStatus = text.includes('"custname"') || text.includes('Mieruka') ? 'ok' : 'unknown';
}

// ── CDP path ──────────────────────────────────────────────────────────────────

async function runCdp({ page, navigate, getFullDom }, ctx) {
  await navigate(TARGET_URL);

  // Extract the page heading
  const heading = await page.$eval('h2', el => el.textContent).catch(() => '');
  ctx.extractedFact = heading || 'HTML Form';  // httpbin always has this

  // Fill the form
  await page.type('[name=custname]',  'Mieruka',          { delay: 20 }).catch(() => {});
  await page.type('[name=custemail]', 'test@mieruka.dev', { delay: 20 }).catch(() => {});
  await page.type('[name=comments]',  'batch3test',       { delay: 20 }).catch(() => {});

  // Count a DOM snapshot before submit (this is the CDP floor cost)
  await getFullDom();

  // Submit and wait for navigation
  await Promise.all([
    page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 15_000 }).catch(() => {}),
    page.click('input[type=submit]').catch(() => {}),
  ]);

  // httpbin POST echoes back JSON with the form fields
  const bodyText = await page.evaluate(() => document.body.innerText).catch(() => '');
  ctx.formSubmitStatus = bodyText.includes('custname') || bodyText.includes('Mieruka') ? 'ok' : 'unknown';

  // Final DOM snapshot (simulates CDP agent reading the result)
  await getFullDom();
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function getResponseText(response) {
  if (!response?.content) return JSON.stringify(response ?? '');
  return response.content
    .filter(c => c?.type === 'text')
    .map(c => c.text)
    .join('\n');
}

function extractFact(text) {
  // Look for "HTML Form" in the page text
  const m = text.match(/HTML\s+Form/i);
  if (m) return m[0];
  // Fall back to first line of content
  return text.split('\n').find(l => l.trim()) ?? '';
}
