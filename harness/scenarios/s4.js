/**
 * s4.js — S4: Plain-text extraction (the non-win candidate).
 *
 * Target:  https://en.wikipedia.org/wiki/Plain_text
 *          A Wikipedia article page — mostly prose, minimal JS interaction.
 *
 * Task:    Extract the opening paragraph of the article.
 *
 * Expected: The first substantive paragraph of the article lead section.
 *   The key phrase "plain text is a loose term for unformatted text" must
 *   appear in the extracted text (we use substring match, not exact string,
 *   because the paragraph text includes inline wikilinks that each adapter
 *   renders differently).
 *
 * Correctness (verifier s4 check):
 *   We override the default character-overlap check with a substring check
 *   on a stable key phrase. ctx.expectedText holds the key phrase;
 *   ctx.extractedText must contain it.
 *   We adapt the verifier by using a generous 60% character overlap threshold
 *   since the adapters render link text differently — but also check for the
 *   key phrase directly.
 *
 * Outcome is recorded as measured — Glazyr may or may not win on tokens.
 */

export const SCENARIO_ID = 's4';
export const TARGET_URL  = 'https://en.wikipedia.org/wiki/Plain_text';

// Stable key phrase from the article lead paragraph (invariant to minor edits)
export const EXPECTED_TEXT = 'plain text is a loose term for unformatted text';

export async function runScenario(toolCtx, ctx) {
  ctx.expectedText = EXPECTED_TEXT;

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
    return response?.isError !== true;
  } catch {
    return false;
  }
}

// ── Glazyr path ───────────────────────────────────────────────────────────────

async function runGlazyr(callTool, ctx) {
  // Already navigated during detection; request full page
  const peek = await callTool('glazyr_peek', { full: true });
  const text = getResponseText(peek);
  ctx.extractedText = extractGlazyrParagraph(text);
}

// ── Playwright path ───────────────────────────────────────────────────────────

async function runPlaywright(callTool, ctx) {
  await callTool('browser_navigate', { url: TARGET_URL });
  const snap = await callTool('browser_snapshot', {});
  ctx.extractedText = extractPlaywrightParagraph(getResponseText(snap));
}

// ── CDP path ──────────────────────────────────────────────────────────────────

async function runCdp({ page, navigate, getFullDom }, ctx) {
  await navigate(TARGET_URL);

  // Wait for Wikipedia's main content to render
  await page.waitForSelector('.mw-content-ltr', { timeout: 10_000 }).catch(() => {});

  const leadText = await page.evaluate(() => {
    const paras = document.querySelectorAll('.mw-content-ltr p, #mw-content-text p');
    for (const p of paras) {
      const text = p.innerText.trim();
      if (text.length > 50) return text;
    }
    return '';
  }).catch(() => '');

  ctx.extractedText = leadText;

  // Full DOM snapshot — CDP floor cost
  await getFullDom();
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function getResponseText(response) {
  if (typeof response === 'string') return response;
  if (!response?.content) return JSON.stringify(response ?? '');
  return response.content.filter(c => c?.type === 'text').map(c => c.text).join('\n');
}

/**
 * Extract the lead paragraph from Glazyr's semantic output.
 * Glazyr represents paragraphs as: paragraph 'text content...'
 * The lead paragraph starts with "In computing" or contains "plain text is".
 */
function extractGlazyrParagraph(text) {
  // Match a paragraph line containing the key phrase
  const lines = text.split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    // Glazyr format: paragraph 'content' or    paragraph 'long content ...'
    if (trimmed.startsWith("paragraph '") && trimmed.toLowerCase().includes('plain text is')) {
      // Extract the text between the outer quotes
      const inner = trimmed.slice("paragraph '".length, trimmed.lastIndexOf("'"));
      return inner;
    }
  }
  // Fall back: find the longest paragraph line
  const paraLines = lines
    .map(l => l.trim())
    .filter(l => l.startsWith("paragraph '") && l.length > 100);
  if (paraLines.length > 0) {
    const longest = paraLines.sort((a, b) => b.length - a.length)[0];
    return longest.slice("paragraph '".length, longest.lastIndexOf("'"));
  }
  return '';
}

/**
 * Extract the lead paragraph from Playwright's accessibility tree snapshot.
 * The paragraph is spread across multiple `- text: "..."` lines (link text
 * interrupts the sentence). Collect all text nodes that together form the
 * "plain text is a loose term" sentence.
 */
function extractPlaywrightParagraph(snapText) {
  // Collect all `- text:` lines from the snapshot
  const textLines = [];
  for (const line of snapText.split('\n')) {
    const m = line.match(/^\s+- text:\s+"?(.+?)"?\s*$/);
    if (m) textLines.push(m[1].replace(/\\"/g, '"'));
  }

  // Find the window of text nodes that together form the lead paragraph
  const joined = textLines.join(' ');
  // The key phrase to find
  const KEY = 'plain text is a loose term';
  const idx = joined.toLowerCase().indexOf(KEY);
  if (idx >= 0) {
    // Return a generous window around it
    return joined.slice(Math.max(0, idx - 20), idx + 300).trim();
  }

  // Fall back: return longest text node
  return textLines.sort((a, b) => b.length - a.length)[0] ?? '';
}
