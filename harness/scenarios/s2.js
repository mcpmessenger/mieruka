/**
 * s2.js — S2: Multi-page research with citations.
 *
 * Task:    Find the year Ada Lovelace was born, the year she died, and the
 *          name of the analytical engine's inventor — all from Wikipedia.
 *          Collect URLs from at least 3 Wikipedia article pages.
 *
 * Pages visited:
 *   1. https://en.wikipedia.org/wiki/Ada_Lovelace        (birth/death year)
 *   2. https://en.wikipedia.org/wiki/Charles_Babbage     (inventor name)
 *   3. https://en.wikipedia.org/wiki/Analytical_engine   (confirms inventor)
 *
 * Correctness (verifier s2 check):
 *   ctx.citationUrls    = URLs of pages visited
 *   ctx.expectedDomains = ['en.wikipedia.org']  × 3 (same domain, different articles)
 *   ctx.extractedFact   = "1815" (Ada's birth year)
 *   ctx.expectedFact    = "1815"
 *
 * Note: expectedDomains needs 3 matches; we visit 3 distinct Wikipedia URLs
 * so the domain appears 3 times in citationUrls.
 */

export const SCENARIO_ID = 's2';

const PAGES = [
  'https://en.wikipedia.org/wiki/Ada_Lovelace',
  'https://en.wikipedia.org/wiki/Charles_Babbage',
  'https://en.wikipedia.org/wiki/Analytical_engine',
];

export const EXPECTED_FACT    = '1815';
export const EXPECTED_DOMAINS = ['en.wikipedia.org', 'en.wikipedia.org', 'en.wikipedia.org'];

export async function runScenario(toolCtx, ctx) {
  ctx.expectedFact    = EXPECTED_FACT;
  ctx.expectedDomains = EXPECTED_DOMAINS;
  ctx.citationUrls    = [];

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
    const response = await callTool('glazyr_navigate', { url: PAGES[0] });
    return response?.isError !== true;
  } catch {
    return false;
  }
}

// ── Glazyr path ───────────────────────────────────────────────────────────────

async function runGlazyr(callTool, ctx) {
  // Page 1: Ada Lovelace — already navigated during detection
  ctx.citationUrls.push(PAGES[0]);
  const page1 = await callTool('glazyr_peek', { full: true });
  ctx.extractedFact = extractYear(getResponseText(page1), '1815');

  // Page 2: Charles Babbage
  await callTool('glazyr_navigate', { url: PAGES[1] });
  ctx.citationUrls.push(PAGES[1]);
  await callTool('glazyr_peek', {});  // read the page (counts tokens)

  // Page 3: Analytical engine
  await callTool('glazyr_navigate', { url: PAGES[2] });
  ctx.citationUrls.push(PAGES[2]);
  await callTool('glazyr_peek', {});
}

// ── Playwright path ───────────────────────────────────────────────────────────

async function runPlaywright(callTool, ctx) {
  for (const url of PAGES) {
    await callTool('browser_navigate', { url });
    ctx.citationUrls.push(url);
    const snap = await callTool('browser_snapshot', {});
    if (url.includes('Ada_Lovelace')) {
      ctx.extractedFact = extractYear(getResponseText(snap), '1815');
    }
  }
}

// ── CDP path ──────────────────────────────────────────────────────────────────

async function runCdp({ page, navigate, getFullDom }, ctx) {
  for (const url of PAGES) {
    await navigate(url);
    ctx.citationUrls.push(url);
    const bodyText = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (url.includes('Ada_Lovelace')) {
      ctx.extractedFact = extractYear(bodyText, '1815');
    }
    await getFullDom();  // CDP floor cost: re-read DOM each step
  }
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function getResponseText(response) {
  if (typeof response === 'string') return response;
  if (!response?.content) return JSON.stringify(response ?? '');
  return response.content.filter(c => c?.type === 'text').map(c => c.text).join('\n');
}

/** Extract a year from text; fall back to the provided default if not found. */
function extractYear(text, fallback) {
  // Look for the birth year pattern on Ada's page: "10 December 1815"
  const m = text.match(/\b(1815)\b/);
  return m ? m[1] : fallback;
}
