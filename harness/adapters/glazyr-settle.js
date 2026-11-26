/**
 * glazyr-settle.js — token-free page-load wait for the Glazyr stack.
 *
 * Playwright MCP's browser_navigate waits for the page's load event, and the
 * CDP adapter waits for network idle. Glazyr's glazyr_navigate returns as soon
 * as the URL is confirmed, which can be before the page has loaded, so an
 * immediate glazyr_peek may read a partial DOM.
 *
 * To hold page state constant across stacks, the harness waits for
 * document.readyState === 'complete' in Glazyr's browser before the agent
 * reads the page. It does this over a read-only CDP connection to the page
 * target that Glazyr's resident browser exposes (default
 * http://localhost:9224, reachable from Windows through WSL localhost
 * forwarding; override with GLAZYR_CDP_URL). Nothing is sent through
 * Glazyr's MCP server and nothing is served to the agent, so the wait costs
 * zero tokens. Glazyr itself is not modified.
 */

const CDP_URL = process.env.GLAZYR_CDP_URL ?? 'http://localhost:9224';

/** Evaluate one expression on a page target via its DevTools WebSocket. */
function evaluateOnce(wsUrl, expression, timeoutMs) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { ws.close(); reject(new Error('CDP evaluate timed out')); }, timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result?.result?.value);
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error(`CDP WebSocket error at ${wsUrl}`)); };
  });
}

/**
 * Wait until Glazyr's page is settled:
 *   1. the page target is on `expectedUrl` and document.readyState is 'complete', then
 *   2. the DOM element count is unchanged for `quietMs` (Wikipedia keeps
 *      mutating the DOM for up to ~1 s after the load event).
 *
 * @param {string} expectedUrl   URL the agent just navigated to
 * @param {{ timeoutMs?: number, pollMs?: number, quietMs?: number }} [opts]
 * @returns {Promise<{ url: string, readyState: string, domElements: number|null, waitedMs: number, settled: boolean, error?: string }>}
 */
export async function waitForGlazyrLoad(expectedUrl, { timeoutMs = 20_000, pollMs = 250, quietMs = 750 } = {}) {
  const start = Date.now();
  let last = { url: '', readyState: 'unknown', domElements: null };
  let stableSince = null;
  while (Date.now() - start < timeoutMs) {
    try {
      const targets = await (await fetch(`${CDP_URL}/json`)).json();
      const page = targets.find(t => t.type === 'page' && t.url.startsWith(expectedUrl));
      if (page) {
        const [readyState, domElements] = await evaluateOnce(page.webSocketDebuggerUrl,
          '[document.readyState, document.getElementsByTagName("*").length]', 3_000);
        if (readyState === 'complete' && domElements === last.domElements) {
          stableSince ??= Date.now();
        } else {
          stableSince = null;
        }
        last = { url: page.url, readyState, domElements };
        if (stableSince && Date.now() - stableSince >= quietMs) {
          return { ...last, waitedMs: Date.now() - start, settled: true };
        }
      }
    } catch (e) {
      last.error = e.message;
    }
    await new Promise(r => setTimeout(r, pollMs));
  }
  return { ...last, waitedMs: Date.now() - start, settled: false };
}
