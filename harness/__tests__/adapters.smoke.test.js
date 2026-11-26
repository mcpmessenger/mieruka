/**
 * adapters.smoke.test.js — live connection smoke tests for T03, T04, T05.
 *
 * Each test spawns the real server, makes one minimal tool call, and asserts:
 *   - AdapterResult shape is valid
 *   - tokensTotal > 0  (non-zero token counts)
 *   - actions.length >= 1  (at least one ActionRecord)
 *
 * These tests require live infrastructure:
 *   - T03 (Glazyr): WSL distro "glazyr-internal" with Glazyr launcher at path
 *   - T04 (Playwright): npx @playwright/mcp@latest available
 *   - T05 (CDP): Chromium in ms-playwright cache or CDP_CHROME_PATH set
 *
 * Timeouts are generous (60 s each) to accommodate cold MCP server starts.
 */

import { runGlazyr }     from '../adapters/glazyr.js';
import { runPlaywright } from '../adapters/playwright.js';
import { runCdp }        from '../adapters/cdp.js';
import { freeEncoder }   from '../counter.js';
import { tryAcquireLock, releaseLock, LOCK_FILE } from '../lock.js';

// The live smoke tests drive the shared Glazyr browser, so they take the same
// machine-wide lock as benchmark runs. If a run holds it, they are skipped
// (never run alongside it) and the reason is printed.
const lock = tryAcquireLock();
const liveTest = lock.acquired ? test : test.skip;
if (!lock.acquired) {
  console.warn(`Live adapter smoke tests SKIPPED: a benchmark run holds the lock (pid ${lock.holder}, ${LOCK_FILE}).`);
}

afterAll(() => { freeEncoder(); releaseLock(); });

/** Minimal scenario: navigate to example.com and take a snapshot. */
const SMOKE_URL = 'https://example.com';

function assertAdapterResult(result, expectedStack) {
  expect(result).toBeDefined();
  expect(result.stack).toBe(expectedStack);
  expect(result.scenarioId).toBe('smoke');
  expect(typeof result.tokensIn).toBe('number');
  expect(typeof result.tokensOut).toBe('number');
  expect(result.tokensTotal).toBe(result.tokensIn + result.tokensOut);
  expect(result.tokensTotal).toBeGreaterThan(0);
  expect(Array.isArray(result.actions)).toBe(true);
  expect(result.actions.length).toBeGreaterThanOrEqual(1);
  expect(typeof result.latencyMs).toBe('number');
  expect(result.latencyMs).toBeGreaterThan(0);
  // success is false until verifier runs — that's correct at this stage
  expect(result.success).toBe(false);
}

// ── T03: Glazyr ──────────────────────────────────────────────────────────────

liveTest('T03: Glazyr adapter connects and returns valid AdapterResult with non-zero tokens', async () => {
  const result = await runGlazyr({
    scenarioId: 'smoke',
    async runScenario(callTool) {
      // glazyr_navigate is Glazyr's navigation tool
      await callTool('glazyr_navigate', { url: SMOKE_URL });
      // glazyr_peek returns a semantic snapshot of the page
      await callTool('glazyr_peek', {});
    },
  });

  assertAdapterResult(result, 'glazyr');
  console.log('[T03 Glazyr smoke] tokensTotal:', result.tokensTotal, '| actions:', result.actions.length, '| latencyMs:', result.latencyMs);
}, 60_000);

// ── T04: Playwright MCP ───────────────────────────────────────────────────────

liveTest('T04: Playwright adapter connects and returns valid AdapterResult with non-zero tokens', async () => {
  const result = await runPlaywright({
    scenarioId: 'smoke',
    async runScenario(callTool) {
      // browser_navigate is the standard Playwright MCP navigation tool
      await callTool('browser_navigate', { url: SMOKE_URL });
      // browser_snapshot returns accessibility tree snapshot
      await callTool('browser_snapshot', {});
    },
  });

  assertAdapterResult(result, 'playwright');
  console.log('[T04 Playwright smoke] tokensTotal:', result.tokensTotal, '| actions:', result.actions.length, '| latencyMs:', result.latencyMs);
}, 60_000);

// ── T05: Raw CDP ──────────────────────────────────────────────────────────────

liveTest('T05: CDP adapter launches Chromium and returns valid AdapterResult with non-zero tokens', async () => {
  const result = await runCdp({
    scenarioId: 'smoke',
    async runScenario({ navigate, getFullDom }) {
      await navigate(SMOKE_URL);
      await getFullDom();   // second DOM snapshot — simulates a reasoning step
    },
  });

  assertAdapterResult(result, 'cdp');
  console.log('[T05 CDP smoke] tokensTotal:', result.tokensTotal, '| actions:', result.actions.length, '| latencyMs:', result.latencyMs);
}, 60_000);
