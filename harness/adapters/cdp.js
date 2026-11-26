/**
 * cdp.js — Raw CDP adapter (the no-tooling floor).
 *
 * Launches headless Chromium directly via puppeteer-core (no MCP layer).
 * On every step the full serialised DOM is passed as context to simulate
 * what a raw CDP agent would consume; tokens are counted via tiktoken
 * cl100k_base through counter.js recordCdp().
 *
 * The Chromium executable is resolved from the ms-playwright cache; if that
 * fails the CDP_CHROME_PATH env var is used as a fallback.
 *
 * @param {object}  opts
 * @param {string}  opts.scenarioId   - e.g. "s1"
 * @param {function} opts.runScenario
 *   async ({ page, cdpSend, navigate, getFullDom }) => void
 *   navigate(url)      — go to URL and snapshot full DOM (counts tokens)
 *   getFullDom()       — snapshot current DOM (counts tokens)
 *   cdpSend(m, params) — raw CDP command (counts tokens)
 *   page               — puppeteer Page for clicks, fills, evaluation
 * @returns {Promise<import('./types.js').AdapterResult>}
 */

import puppeteer from 'puppeteer-core';
import path from 'path';
import os from 'os';
import { existsSync, readdirSync } from 'fs';
import { createCounter } from '../counter.js';

function resolveChromiumPath() {
  if (process.env.CDP_CHROME_PATH) return process.env.CDP_CHROME_PATH;

  const base = process.env.PLAYWRIGHT_BROWSERS_PATH
    ?? path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');

  // Any installed Playwright Chromium build, newest first (build numbers vary by machine).
  const builds = existsSync(base)
    ? readdirSync(base)
        .map(d => d.match(/^chromium-(\d+)$/))
        .filter(Boolean)
        .sort((a, b) => Number(b[1]) - Number(a[1]))
        .map(m => path.join(base, m[0], 'chrome-win64', 'chrome.exe'))
    : [];

  for (const p of builds) {
    if (existsSync(p)) return p;
  }

  throw new Error(
    `No Chromium executable found under ${base}. ` +
    'Run "npx playwright install chromium" or set CDP_CHROME_PATH to a chrome.exe path.',
  );
}

const CHROMIUM_PATH = resolveChromiumPath();

/**
 * @param {{ scenarioId: string, runScenario: function }} opts
 * @returns {Promise<import('./types.js').AdapterResult>}
 */
export async function runCdp({ scenarioId, runScenario }) {
  const counter = createCounter();
  const startMs = Date.now();

  const browser = await puppeteer.launch({
    executablePath: CHROMIUM_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });

  try {
    const page       = await browser.newPage();
    const cdpSession = await page.createCDPSession();

    /**
     * Send a named CDP method, serialise request + response, and count tokens.
     */
    async function cdpSend(method, params = {}) {
      const requestStr  = JSON.stringify({ method, params });
      const callStart   = Date.now();
      const result      = await cdpSession.send(method, params);
      const responseStr = JSON.stringify(result);
      counter.recordCdp(requestStr, responseStr, method, callStart);
      return result;
    }

    /**
     * Navigate to a URL then immediately snapshot the full DOM.
     * The DOM snapshot is the primary CDP token cost on every page load.
     */
    async function navigate(url) {
      const reqStr    = JSON.stringify({ method: 'Page.navigate+DOM.getDocument', params: { url } });
      const callStart = Date.now();
      await page.goto(url, { waitUntil: 'networkidle2', timeout: 30_000 });
      const domResult  = await cdpSession.send('DOM.getDocument', { depth: -1, pierce: true });
      const respStr    = JSON.stringify(domResult);
      counter.recordCdp(reqStr, respStr, 'Page.navigate+DOM.getDocument', callStart);
      return domResult;
    }

    /**
     * Snapshot the current page DOM and count the token cost.
     * Call this once per reasoning step to simulate a raw CDP agent.
     */
    async function getFullDom() {
      const reqStr    = JSON.stringify({ method: 'DOM.getDocument', params: { depth: -1 } });
      const callStart = Date.now();
      const result    = await cdpSession.send('DOM.getDocument', { depth: -1, pierce: true });
      const respStr   = JSON.stringify(result);
      counter.recordCdp(reqStr, respStr, 'DOM.getDocument', callStart);
      return result;
    }

    await runScenario({ page, cdpSend, navigate, getFullDom });
  } finally {
    await browser.close().catch(() => {});
  }

  const { tokensIn, tokensOut, tokensTotal } = counter.getTotals();
  const latencyMs = Date.now() - startMs;

  return {
    stack:      'cdp',
    tokensIn,
    tokensOut,
    tokensTotal,
    actions:    counter.getActions(),
    success:    false,   // set by verifier.js
    latencyMs,
    scenarioId,
  };
}
