/**
 * s2.js — S2: Multi-page research with citations.
 *
 * Task: visit three Wikipedia articles and answer one question from each,
 * citing the page each answer came from.
 *
 *   1. Ada_Lovelace       — Ada Lovelace's birth year        ("10 December 1815")
 *   2. Charles_Babbage    — Charles Babbage's birth year     ("26 December 1791")
 *   3. Analytical_engine  — year the engine was first described ("…in 1837 as the successor to Babbage's…")
 *
 * Correctness (verifier s2 check): for EVERY page, the URL the stack reports
 * it landed on must be that page, and the fact must be read from that page's
 * output by the stack. There are no default answers, so a partial or missing
 * read of any page fails the task.
 *
 * Page settling (methodology, see About page):
 *   - Playwright MCP: browser_navigate waits for the load event.
 *   - Raw CDP: page.goto waits for network idle (networkidle2).
 *   - Glazyr: glazyr_navigate returns once the URL is confirmed, which can be
 *     before the page has loaded. The harness waits for load + a quiet DOM via
 *     waitForGlazyrLoad (read-only CDP on Glazyr's browser, zero tokens) before
 *     the agent reads the page. The wait time counts toward Glazyr's latency.
 */

import { waitForGlazyrLoad } from '../adapters/glazyr-settle.js';

export const SCENARIO_ID = 's2';

export const PAGES = [
  { url: 'https://en.wikipedia.org/wiki/Ada_Lovelace',      question: 'Ada Lovelace birth year',              expectedFact: '1815' },
  { url: 'https://en.wikipedia.org/wiki/Charles_Babbage',   question: 'Charles Babbage birth year',           expectedFact: '1791' },
  { url: 'https://en.wikipedia.org/wiki/Analytical_engine', question: 'Year the analytical engine was first described', expectedFact: '1837' },
];

/**
 * Per-page fact extractors: generic year capture, no default. If the stack's
 * output for that page lacks the sentence, the result is null and the check fails.
 */
export const EXTRACTORS = {
  Ada_Lovelace:      text => (String(text).match(/\b10 December (\d{4})\b/) || [])[1] ?? null,
  Charles_Babbage:   text => (String(text).match(/\b26 December (\d{4})\b/) || [])[1] ?? null,
  // Anchored on the words AFTER the year ("…first described in 1837 as the
  // successor to Babbage's difference engine"). Glazyr's standard read level
  // truncates the middle of long paragraphs, and on this page the cut falls
  // inside "first described"; the anchor keeps the check independent of where
  // the cut lands. If the cut removes the year itself, the check fails.
  Analytical_engine: text => (String(text).match(/\bin (\d{4}) as the successor to Babbage/) || [])[1] ?? null,
};

const slug = url => url.split('/').pop();

export async function runScenario(toolCtx, ctx) {
  // One record per page: what was asked, what the stack reported, what it read.
  ctx.pages = PAGES.map(p => ({ url: p.url, question: p.question, expectedFact: p.expectedFact, reportedUrl: null, extractedFact: null }));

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

let detectNavText = '';

async function detectGlazyr(callTool) {
  try {
    const response = await callTool('glazyr_navigate', { url: PAGES[0].url });
    detectNavText = getResponseText(response);
    return response?.isError !== true;
  } catch {
    return false;
  }
}

// ── Glazyr path ───────────────────────────────────────────────────────────────

async function runGlazyr(callTool, ctx) {
  ctx.settle = [];
  for (const [i, rec] of ctx.pages.entries()) {
    // Page 1 was already navigated during stack detection.
    const navText = i === 0 ? detectNavText : getResponseText(await callTool('glazyr_navigate', { url: rec.url }));
    ctx.settle.push({ page: slug(rec.url), ...(await waitForGlazyrLoad(rec.url)) });
    // force:true so the read is the full settled state, never an "unchanged" stub
    const peek = getResponseText(await callTool('glazyr_peek', { force: true }));
    rec.reportedUrl   = reportedUrl(peek) ?? reportedUrl(navText);
    rec.extractedFact = EXTRACTORS[slug(rec.url)](peek);
  }
}

// ── Playwright path ───────────────────────────────────────────────────────────

async function runPlaywright(callTool, ctx) {
  for (const rec of ctx.pages) {
    const nav  = getResponseText(await callTool('browser_navigate', { url: rec.url }));
    const snap = getResponseText(await callTool('browser_snapshot', {}));
    rec.reportedUrl   = reportedUrl(snap) ?? reportedUrl(nav);
    rec.extractedFact = EXTRACTORS[slug(rec.url)](joinPlaywrightText(snap));
  }
}

// ── CDP path ──────────────────────────────────────────────────────────────────

async function runCdp({ page, navigate, getFullDom }, ctx) {
  for (const rec of ctx.pages) {
    await navigate(rec.url);
    rec.reportedUrl = page.url();
    const bodyText = await page.evaluate(() => document.body.innerText).catch(() => '');
    rec.extractedFact = EXTRACTORS[slug(rec.url)](bodyText);
    await getFullDom();  // CDP floor cost: re-read DOM each step
  }
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function getResponseText(response) {
  if (typeof response === 'string') return response;
  if (!response?.content) return JSON.stringify(response ?? '');
  return response.content.filter(c => c?.type === 'text').map(c => c.text).join('\n');
}

/** URL the stack reports for the current page (Glazyr "# url:", Playwright "Page URL:"). */
export function reportedUrl(text) {
  const m = String(text).match(/# url: (\S+)/) || String(text).match(/Page URL: (\S+)/);
  return m ? m[1] : null;
}

/**
 * Playwright's YAML snapshot splits a sentence into several `- text:` nodes
 * wherever a link interrupts it. Join the text nodes so a sentence like
 * "first described in 1837" is matched even if a link sits next to it.
 */
function joinPlaywrightText(snap) {
  const parts = [];
  for (const line of snap.split('\n')) {
    const m = line.match(/^\s*- text:\s*"?(.*?)"?\s*$/);
    if (m) parts.push(m[1].replace(/\\"/g, '"'));
  }
  return parts.join(' ') + '\n' + snap;
}

/** Back-compat export used by the S2 extractor test. */
export const extractBirthYear = EXTRACTORS.Ada_Lovelace;
