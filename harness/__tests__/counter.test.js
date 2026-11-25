/**
 * Unit tests for harness/counter.js
 *
 * Tests:
 *  extractMcpUsage
 *   1. standard usage shape
 *   2. nested result.usage shape
 *   3. missing usage returns source:'none'
 *   4. null/undefined returns source:'none'
 *   5. Glazyr inline tokens_this_read
 *   6. Glazyr inline — no match returns source:'none'
 *
 *  createCounter.recordMcp
 *   7. standard usage path — accumulates and builds ActionRecord
 *   8. Glazyr path — uses tokens_this_read + tiktoken for argsStr
 *   9. tiktoken fallback (Playwright) — counts tool+args and response text
 *  10. multiple calls accumulate correctly
 *
 *  createCounter.recordCdp
 *  11. produces non-zero token counts via tiktoken
 *  12. MCP and CDP records coexist with correct seq numbers
 *
 *  getTotals
 *  13. tokensTotal = tokensIn + tokensOut
 *  14. empty counter returns all zeros
 *
 *  getActions
 *  15. returns a copy; mutation does not affect internal state
 *
 *  countTokens
 *  16. positive integer for non-empty string
 *  17. 0 for empty string
 */

import { extractMcpUsage, createCounter, countTokens, freeEncoder } from '../counter.js';

afterAll(() => { freeEncoder(); });

// ── extractMcpUsage ──────────────────────────────────────────────────────────

describe('extractMcpUsage', () => {
  test('reads flat usage shape', () => {
    const resp = { usage: { input_tokens: 120, output_tokens: 45 } };
    const r = extractMcpUsage(resp);
    expect(r).toMatchObject({ tokensIn: 120, tokensOut: 45, source: 'usage' });
  });

  test('reads nested result.usage shape', () => {
    const resp = { result: { usage: { input_tokens: 300, output_tokens: 80 } } };
    const r = extractMcpUsage(resp);
    expect(r).toMatchObject({ tokensIn: 300, tokensOut: 80, source: 'usage' });
  });

  test('returns source:none when usage field absent', () => {
    const r = extractMcpUsage({ content: [{ type: 'text', text: 'hello' }] });
    expect(r).toMatchObject({ tokensIn: 0, tokensOut: 0, source: 'none' });
  });

  test('returns source:none for null input', () => {
    expect(extractMcpUsage(null)).toMatchObject({ tokensIn: 0, tokensOut: 0, source: 'none' });
  });

  test('extracts tokens_this_read from Glazyr inline text', () => {
    const resp = {
      content: [{
        type: 'text',
        text: '# url: https://example.com\n# glazyr seq=5 level=summary read_ms=1 tokens_this_read=81 tokens_served_total=14831',
      }],
    };
    const r = extractMcpUsage(resp);
    expect(r).toMatchObject({ tokensIn: 0, tokensOut: 81, source: 'glazyr' });
  });

  test('returns source:none when Glazyr text has no tokens_this_read', () => {
    const resp = { content: [{ type: 'text', text: 'some plain text' }] };
    expect(extractMcpUsage(resp)).toMatchObject({ source: 'none' });
  });
});

// ── createCounter — MCP paths ────────────────────────────────────────────────

describe('createCounter — recordMcp', () => {
  test('standard usage path: correct ActionRecord and totals', () => {
    const counter  = createCounter();
    const response = { usage: { input_tokens: 100, output_tokens: 40 } };
    const result   = counter.recordMcp({ response, tool: 'browser_snapshot', argsStr: '{}', startMs: Date.now() - 50 });

    expect(result.tokensIn).toBe(100);
    expect(result.tokensOut).toBe(40);

    const actions = counter.getActions();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({ seq: 1, tool: 'browser_snapshot', tokensIn: 100, tokensOut: 40 });
  });

  test('Glazyr path: tokensOut from inline text, tokensIn from tiktoken argsStr', () => {
    const counter  = createCounter();
    const response = {
      content: [{
        type: 'text',
        text: 'tokens_this_read=81 tokens_served_total=14831',
      }],
    };
    const argsStr = JSON.stringify({ url: 'https://example.com' });
    counter.recordMcp({ response, tool: 'glazyr_navigate', argsStr, startMs: Date.now() });

    const { tokensIn, tokensOut, tokensTotal } = counter.getTotals();
    expect(tokensOut).toBe(81);
    expect(tokensIn).toBeGreaterThan(0);    // tiktoken count on "glazyr_navigate {...}"
    expect(tokensTotal).toBe(tokensIn + tokensOut);
  });

  test('tiktoken fallback (Playwright): counts tool+args and response text', () => {
    const counter  = createCounter();
    const response = {
      content: [{ type: 'text', text: 'Page navigated to https://example.com — Example Domain' }],
    };
    const argsStr = JSON.stringify({ url: 'https://example.com' });
    counter.recordMcp({ response, tool: 'browser_navigate', argsStr, startMs: Date.now() });

    const { tokensIn, tokensOut, tokensTotal } = counter.getTotals();
    expect(tokensIn).toBeGreaterThan(0);
    expect(tokensOut).toBeGreaterThan(0);
    expect(tokensTotal).toBe(tokensIn + tokensOut);
  });

  test('multiple calls accumulate totals and sequence numbers', () => {
    const counter = createCounter();
    const now = Date.now();
    counter.recordMcp({ response: { usage: { input_tokens: 100, output_tokens: 40 } }, tool: 'a', argsStr: '{}', startMs: now });
    counter.recordMcp({ response: { usage: { input_tokens: 200, output_tokens: 60 } }, tool: 'b', argsStr: '{}', startMs: now });
    counter.recordMcp({ response: { usage: { input_tokens: 50,  output_tokens: 10 } }, tool: 'c', argsStr: '{}', startMs: now });

    const { tokensIn, tokensOut, tokensTotal } = counter.getTotals();
    expect(tokensIn).toBe(350);
    expect(tokensOut).toBe(110);
    expect(tokensTotal).toBe(460);
    expect(counter.getActions().map(a => a.seq)).toEqual([1, 2, 3]);
  });
});

// ── createCounter — CDP path ─────────────────────────────────────────────────

describe('createCounter — recordCdp', () => {
  test('produces non-zero token counts for non-empty strings', () => {
    const counter = createCounter();
    const req  = JSON.stringify({ method: 'DOM.getDocument', params: { depth: -1 } });
    const resp = JSON.stringify({ result: { root: { nodeType: 9, nodeName: '#document', children: [] } } });

    const result = counter.recordCdp(req, resp, 'DOM.getDocument', Date.now());
    expect(result.tokensIn).toBeGreaterThan(0);
    expect(result.tokensOut).toBeGreaterThan(0);

    const actions = counter.getActions();
    expect(actions).toHaveLength(1);
    expect(actions[0].tool).toBe('DOM.getDocument');
  });

  test('MCP and CDP records coexist with correct seq numbers', () => {
    const counter = createCounter();
    const now = Date.now();
    counter.recordMcp({ response: { usage: { input_tokens: 50, output_tokens: 20 } }, tool: 'mcp_tool', argsStr: '{}', startMs: now });
    counter.recordCdp('{"method":"Page.navigate"}', '{"result":{}}', 'Page.navigate', now);

    const actions = counter.getActions();
    expect(actions).toHaveLength(2);
    expect(actions[0].seq).toBe(1);
    expect(actions[1].seq).toBe(2);
  });
});

// ── getTotals ────────────────────────────────────────────────────────────────

describe('getTotals', () => {
  test('tokensTotal = tokensIn + tokensOut', () => {
    const counter = createCounter();
    counter.recordMcp({ response: { usage: { input_tokens: 123, output_tokens: 77 } }, tool: 't', argsStr: '{}', startMs: Date.now() });
    const { tokensIn, tokensOut, tokensTotal } = counter.getTotals();
    expect(tokensTotal).toBe(tokensIn + tokensOut);
    expect(tokensTotal).toBe(200);
  });

  test('empty counter returns all zeros', () => {
    expect(createCounter().getTotals()).toEqual({ tokensIn: 0, tokensOut: 0, tokensTotal: 0 });
  });
});

// ── getActions ────────────────────────────────────────────────────────────────

describe('getActions', () => {
  test('mutating returned array does not affect internal state', () => {
    const counter = createCounter();
    counter.recordMcp({ response: { usage: { input_tokens: 10, output_tokens: 5 } }, tool: 'x', argsStr: '{}', startMs: Date.now() });
    const first = counter.getActions();
    first.push({ seq: 99, tool: 'injected', tokensIn: 0, tokensOut: 0, durationMs: 0 });
    expect(counter.getActions()).toHaveLength(1);
  });
});

// ── countTokens ──────────────────────────────────────────────────────────────

describe('countTokens', () => {
  test('returns a positive integer for a non-empty string', () => {
    const n = countTokens('Hello, world!');
    expect(typeof n).toBe('number');
    expect(n).toBeGreaterThan(0);
    expect(Number.isInteger(n)).toBe(true);
  });

  test('returns 0 for an empty string', () => {
    expect(countTokens('')).toBe(0);
  });
});
