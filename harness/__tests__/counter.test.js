/**
 * Unit tests for harness/counter.js
 *
 * Tests:
 *  1. extractMcpUsage — standard usage shape
 *  2. extractMcpUsage — nested result.usage shape
 *  3. extractMcpUsage — missing usage returns zeros
 *  4. extractMcpUsage — null/undefined returns zeros
 *  5. createCounter.recordMcp — accumulates tokens and ActionRecord correctly
 *  6. createCounter.recordMcp — multiple calls accumulate correctly
 *  7. createCounter.recordCdp — CDP path produces non-zero token counts via tiktoken
 *  8. createCounter.recordCdp — both MCP and CDP records coexist in actions array
 *  9. getTotals — tokensTotal equals tokensIn + tokensOut
 * 10. getActions — returns a copy (mutation does not affect internal state)
 */

import { extractMcpUsage, createCounter, countTokens, freeEncoder } from '../counter.js';

afterAll(() => {
  freeEncoder();
});

// ── extractMcpUsage ──────────────────────────────────────────────────────────

describe('extractMcpUsage', () => {
  test('reads flat usage shape', () => {
    const resp = { usage: { input_tokens: 120, output_tokens: 45 } };
    expect(extractMcpUsage(resp)).toEqual({ tokensIn: 120, tokensOut: 45 });
  });

  test('reads nested result.usage shape', () => {
    const resp = { result: { usage: { input_tokens: 300, output_tokens: 80 } } };
    expect(extractMcpUsage(resp)).toEqual({ tokensIn: 300, tokensOut: 80 });
  });

  test('returns zeros when usage field is absent', () => {
    expect(extractMcpUsage({ content: 'hello' })).toEqual({ tokensIn: 0, tokensOut: 0 });
  });

  test('returns zeros for null input', () => {
    expect(extractMcpUsage(null)).toEqual({ tokensIn: 0, tokensOut: 0 });
  });

  test('returns zeros for undefined input', () => {
    expect(extractMcpUsage(undefined)).toEqual({ tokensIn: 0, tokensOut: 0 });
  });
});

// ── createCounter — MCP path ─────────────────────────────────────────────────

describe('createCounter — MCP path', () => {
  test('recordMcp returns correct per-call values and builds one ActionRecord', () => {
    const counter = createCounter();
    const startMs = Date.now() - 50; // simulate 50 ms elapsed
    const response = { usage: { input_tokens: 100, output_tokens: 40 } };

    const result = counter.recordMcp({ response, tool: 'browser_snapshot', startMs });

    expect(result.tokensIn).toBe(100);
    expect(result.tokensOut).toBe(40);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    const actions = counter.getActions();
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      seq:      1,
      tool:     'browser_snapshot',
      tokensIn:  100,
      tokensOut: 40,
    });
  });

  test('multiple recordMcp calls accumulate totals and sequence numbers', () => {
    const counter = createCounter();
    const now = Date.now();

    counter.recordMcp({ response: { usage: { input_tokens: 100, output_tokens: 40  } }, tool: 'a', startMs: now });
    counter.recordMcp({ response: { usage: { input_tokens: 200, output_tokens: 60  } }, tool: 'b', startMs: now });
    counter.recordMcp({ response: { usage: { input_tokens: 50,  output_tokens: 10  } }, tool: 'c', startMs: now });

    const { tokensIn, tokensOut, tokensTotal } = counter.getTotals();
    expect(tokensIn).toBe(350);
    expect(tokensOut).toBe(110);
    expect(tokensTotal).toBe(460);

    const actions = counter.getActions();
    expect(actions).toHaveLength(3);
    expect(actions.map(a => a.seq)).toEqual([1, 2, 3]);
  });
});

// ── createCounter — CDP path ─────────────────────────────────────────────────

describe('createCounter — CDP path', () => {
  test('recordCdp produces non-zero token counts for non-empty strings', () => {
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

  test('MCP and CDP records coexist in actions array with correct seq numbers', () => {
    const counter = createCounter();
    const now = Date.now();

    counter.recordMcp({ response: { usage: { input_tokens: 50, output_tokens: 20 } }, tool: 'mcp_tool', startMs: now });
    counter.recordCdp('{"method":"Page.navigate"}', '{"result":{}}', 'Page.navigate', now);

    const actions = counter.getActions();
    expect(actions).toHaveLength(2);
    expect(actions[0].seq).toBe(1);
    expect(actions[1].seq).toBe(2);
    expect(actions[0].tool).toBe('mcp_tool');
    expect(actions[1].tool).toBe('Page.navigate');
  });
});

// ── getTotals ────────────────────────────────────────────────────────────────

describe('getTotals', () => {
  test('tokensTotal always equals tokensIn + tokensOut', () => {
    const counter = createCounter();
    const now = Date.now();
    counter.recordMcp({ response: { usage: { input_tokens: 123, output_tokens: 77 } }, tool: 't', startMs: now });
    const { tokensIn, tokensOut, tokensTotal } = counter.getTotals();
    expect(tokensTotal).toBe(tokensIn + tokensOut);
    expect(tokensTotal).toBe(200);
  });

  test('empty counter returns all zeros', () => {
    const counter = createCounter();
    expect(counter.getTotals()).toEqual({ tokensIn: 0, tokensOut: 0, tokensTotal: 0 });
  });
});

// ── getActions returns a copy ────────────────────────────────────────────────

describe('getActions', () => {
  test('mutating the returned array does not affect internal state', () => {
    const counter = createCounter();
    counter.recordMcp({ response: { usage: { input_tokens: 10, output_tokens: 5 } }, tool: 'x', startMs: Date.now() });

    const first = counter.getActions();
    first.push({ seq: 99, tool: 'injected', tokensIn: 0, tokensOut: 0, durationMs: 0 });

    const second = counter.getActions();
    expect(second).toHaveLength(1);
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
