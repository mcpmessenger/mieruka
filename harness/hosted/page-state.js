/**
 * page-state.js — the verifier's view of the final page, read from the browser itself.
 *
 * Verification method page-state/v2: after the agent stops, the harness reads the page's URL
 * (location.href) and visible text (document.body.innerText) straight from the browser the stack
 * drove, not from the stack's own page representation. A stack's rendering can truncate, elide or
 * quote text (acceptance run 2: Glazyr's read cut the form echo short), so a v1 verdict could depend on
 * the stack's format; v2 does not. None of these reads is served to the agent or counted in the run's
 * tokens.
 *
 *   Glazyr      CDP Runtime.evaluate on the page target of Glazyr's resident browser (GLAZYR_CDP_URL,
 *               default http://localhost:9224); nothing goes through Glazyr's MCP server
 *   AX Tree     page.evaluate on the harness's own puppeteer page (outside axtree.js, which never runs
 *               page script)
 *   Playwright  the browser_evaluate tool on the same MCP connection, recorded on the verification
 *               counter, never the run's
 */

export const VERIFY_METHOD_ID = 'page-state/v2';
export const VERIFY_METHOD = `${VERIFY_METHOD_ID}: deterministic comparison of the final page state, read from the browser itself (location.href and document.body.innerText, not the stack's own rendering; not counted in the run's tokens), with the expected end-state`;
export const MAX_PAGE_TEXT_CHARS = 200_000;

const FN = `() => JSON.stringify({ url: location.href, text: (document.body ? document.body.innerText : '').slice(0, ${MAX_PAGE_TEXT_CHARS}) })`;
const EXPR = `(${FN})()`;

function parseState(json) {
  let v = typeof json === 'string' ? JSON.parse(json) : json;
  if (typeof v === 'string') v = JSON.parse(v);
  if (!v || typeof v.url !== 'string' || typeof v.text !== 'string') throw new Error('the page state read returned no url/text');
  return { url: v.url, text: v.text };
}

/** Parse Playwright MCP browser_evaluate output: the value follows a "### Result" heading, JSON-encoded. */
export function parseEvaluateResult(text) {
  const m = String(text ?? '').match(/### Result\s*\n([^\n]+)/);
  if (!m) throw new Error('browser_evaluate returned no result');
  return parseState(m[1]);
}

/** Playwright MCP: browser_evaluate through the stack's MCP client; the call is recorded on `counter`. */
export async function readPlaywrightPageState(client, counter) {
  const args = { function: FN };
  const startMs = Date.now();
  const response = await client.callTool('browser_evaluate', args);
  counter?.recordMcp({ response, tool: 'browser_evaluate (verification)', argsStr: JSON.stringify(args), startMs });
  const text = (response?.content ?? []).filter(c => c.type === 'text').map(c => c.text).join('\n');
  if (response?.isError) throw new Error(`browser_evaluate failed: ${text.slice(0, 300)}`);
  return parseEvaluateResult(text);
}

/** AX Tree: the harness's own puppeteer page. */
export async function readPuppeteerPageState(page) {
  return parseState(await page.evaluate(EXPR));
}

function evaluateOnce(wsUrl, expression, timeoutMs) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { ws.close(); reject(new Error('CDP evaluate timed out')); }, timeoutMs);
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      clearTimeout(timer); ws.close();
      if (msg.error) reject(new Error(msg.error.message));
      else if (msg.result?.exceptionDetails) reject(new Error(`page script error: ${msg.result.exceptionDetails.text ?? 'exception'}`));
      else resolve(msg.result?.result?.value);
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error(`CDP WebSocket error at ${wsUrl}`)); };
  });
}

/** The page target to read: a real page (not about:blank, devtools or chrome internals), the first listed. */
export function pickPageTarget(targets) {
  const pages = (targets ?? []).filter(t => t.type === 'page' && t.webSocketDebuggerUrl && /^https?:/.test(t.url ?? ''));
  return pages[0] ?? null;
}

/** Glazyr: CDP on its resident browser's debug port. */
export async function readGlazyrPageState({ cdpUrl = process.env.GLAZYR_CDP_URL ?? 'http://localhost:9224', fetchImpl = globalThis.fetch, timeoutMs = 10_000 } = {}) {
  const targets = await (await fetchImpl(`${cdpUrl}/json`)).json();
  const page = pickPageTarget(targets);
  if (!page) throw new Error(`no http(s) page target at ${cdpUrl}`);
  return parseState(await evaluateOnce(page.webSocketDebuggerUrl, EXPR, timeoutMs));
}
