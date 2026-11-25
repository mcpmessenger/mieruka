/**
 * counter.js — token counting for all three adapter paths.
 *
 * MCP path:  reads usage.input_tokens / usage.output_tokens from each
 *            MCP tool-call response (Glazyr and Playwright adapters).
 *
 * CDP path:  no usage metadata is available. Counts tokens by running
 *            the request+response strings through tiktoken cl100k_base.
 */

import { get_encoding } from 'tiktoken';

/** Lazily-initialised cl100k_base encoder shared across all CDP calls. */
let _encoder = null;

function getEncoder() {
  if (!_encoder) {
    _encoder = get_encoding('cl100k_base');
  }
  return _encoder;
}

/**
 * Free the tiktoken encoder. Call once at harness shutdown.
 */
export function freeEncoder() {
  if (_encoder) {
    _encoder.free();
    _encoder = null;
  }
}

/**
 * Count tokens in a string using tiktoken cl100k_base.
 * Used by the raw CDP adapter.
 *
 * @param {string} text
 * @returns {number}
 */
export function countTokens(text) {
  const enc = getEncoder();
  return enc.encode(text).length;
}

/**
 * Extract token counts from an MCP tool-call response.
 * Handles both flat { usage: { input_tokens, output_tokens } } and
 * nested { result: { usage: ... } } shapes Glazyr/Playwright may return.
 *
 * Returns { tokensIn: 0, tokensOut: 0 } if no usage field is found
 * rather than throwing — the caller decides whether to fall back.
 *
 * @param {unknown} mcpResponse
 * @returns {{ tokensIn: number, tokensOut: number }}
 */
export function extractMcpUsage(mcpResponse) {
  if (!mcpResponse || typeof mcpResponse !== 'object') {
    return { tokensIn: 0, tokensOut: 0 };
  }

  // Try top-level usage
  const usage = mcpResponse.usage ?? mcpResponse.result?.usage;

  if (usage && typeof usage === 'object') {
    const tokensIn  = Number(usage.input_tokens  ?? usage.inputTokens  ?? 0);
    const tokensOut = Number(usage.output_tokens ?? usage.outputTokens ?? 0);
    return { tokensIn, tokensOut };
  }

  return { tokensIn: 0, tokensOut: 0 };
}

/**
 * Accumulator returned by createCounter().
 *
 * @typedef {Object} Counter
 * @property {function(Object): { tokensIn: number, tokensOut: number, durationMs: number }} recordMcp
 *   Call after each MCP tool-call response. Pass the response object and the
 *   tool name + start timestamp.
 * @property {function(string, string, string, number): { tokensIn: number, tokensOut: number, durationMs: number }} recordCdp
 *   Call after each CDP roundtrip. Pass requestStr, responseStr, cdpMethod, startMs.
 * @property {function(): import('./adapters/types.js').ActionRecord[]} getActions
 * @property {function(): { tokensIn: number, tokensOut: number, tokensTotal: number }} getTotals
 */

/**
 * Create a fresh per-run counter.
 *
 * @returns {Counter}
 */
export function createCounter() {
  /** @type {import('./adapters/types.js').ActionRecord[]} */
  const actions = [];
  let totalIn  = 0;
  let totalOut = 0;
  let seq      = 0;

  return {
    /**
     * Record one MCP tool-call response.
     *
     * @param {{ response: unknown, tool: string, startMs: number }} opts
     */
    recordMcp({ response, tool, startMs }) {
      const { tokensIn, tokensOut } = extractMcpUsage(response);
      const durationMs = Date.now() - startMs;
      seq += 1;
      actions.push({ seq, tool, tokensIn, tokensOut, durationMs });
      totalIn  += tokensIn;
      totalOut += tokensOut;
      return { tokensIn, tokensOut, durationMs };
    },

    /**
     * Record one raw CDP roundtrip.
     *
     * @param {string} requestStr   - JSON-stringified CDP command
     * @param {string} responseStr  - JSON-stringified CDP response
     * @param {string} method       - CDP method name, e.g. "DOM.getDocument"
     * @param {number} startMs      - Date.now() before the call
     */
    recordCdp(requestStr, responseStr, method, startMs) {
      const tokensIn  = countTokens(requestStr);
      const tokensOut = countTokens(responseStr);
      const durationMs = Date.now() - startMs;
      seq += 1;
      actions.push({ seq, tool: method, tokensIn, tokensOut, durationMs });
      totalIn  += tokensIn;
      totalOut += tokensOut;
      return { tokensIn, tokensOut, durationMs };
    },

    getActions() {
      return [...actions];
    },

    getTotals() {
      return {
        tokensIn:    totalIn,
        tokensOut:   totalOut,
        tokensTotal: totalIn + totalOut,
      };
    },
  };
}
