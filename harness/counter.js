/**
 * counter.js — token counting for all three adapter paths.
 *
 * Glazyr path:   parses tokens_this_read from Glazyr's inline response text.
 *                Glazyr reports exactly what it served to the agent, so we
 *                trust that figure directly when present.
 *
 * Playwright /   no usage metadata in the MCP response. Count tokens in the
 * tiktoken path: request (tool name + serialised args) and response content
 *                using tiktoken cl100k_base. This is also used by the raw CDP
 *                adapter for every roundtrip.
 *
 * Both paths produce the same AdapterResult shape; the About page discloses
 * which counting method was used for each stack.
 */

import { get_encoding } from 'tiktoken';

/** Lazily-initialised cl100k_base encoder shared across all calls. */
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
 *
 * @param {string} text
 * @returns {number}
 */
export function countTokens(text) {
  if (!text) return 0;
  const enc = getEncoder();
  return enc.encode(text).length;
}

/**
 * Extract token counts from an MCP tool-call response.
 *
 * Priority order:
 *   1. Standard usage field: { usage: { input_tokens, output_tokens } }
 *      or nested            { result: { usage: { ... } } }
 *   2. Glazyr inline text:  "tokens_this_read=N" in response content text.
 *      Glazyr reports the tokens it served; we treat that as tokensOut (the
 *      agent receives it) with tokensIn estimated via tiktoken on the args.
 *   3. No metadata found — returns { tokensIn: 0, tokensOut: 0 }.
 *      The caller should fall back to countTokens() on the serialised content.
 *
 * @param {unknown} mcpResponse
 * @returns {{ tokensIn: number, tokensOut: number, source: 'usage'|'glazyr'|'none' }}
 */
export function extractMcpUsage(mcpResponse) {
  if (!mcpResponse || typeof mcpResponse !== 'object') {
    return { tokensIn: 0, tokensOut: 0, source: 'none' };
  }

  // 1. Standard usage field
  const usage = mcpResponse.usage ?? mcpResponse.result?.usage;
  if (usage && typeof usage === 'object') {
    return {
      tokensIn:  Number(usage.input_tokens  ?? usage.inputTokens  ?? 0),
      tokensOut: Number(usage.output_tokens ?? usage.outputTokens ?? 0),
      source:    'usage',
    };
  }

  // 2. Glazyr inline: scan content[].text for "tokens_this_read=N"
  const contentItems = mcpResponse.content;
  if (Array.isArray(contentItems)) {
    for (const item of contentItems) {
      if (item?.type === 'text' && typeof item.text === 'string') {
        const m = item.text.match(/tokens_this_read=(\d+)/);
        if (m) {
          return {
            tokensIn:  0,            // args counted separately via tiktoken
            tokensOut: Number(m[1]),
            source:    'glazyr',
          };
        }
      }
    }
  }

  return { tokensIn: 0, tokensOut: 0, source: 'none' };
}

/**
 * Extract the full text content from an MCP response content array.
 * Used as the string to count when no usage metadata is available.
 *
 * @param {unknown} mcpResponse
 * @returns {string}
 */
export function extractResponseText(mcpResponse) {
  if (!mcpResponse?.content || !Array.isArray(mcpResponse.content)) return '';
  return mcpResponse.content
    .filter(item => item?.type === 'text')
    .map(item => item.text ?? '')
    .join('\n');
}

/**
 * Create a fresh per-run counter.
 *
 * @returns {Counter}
 */
/**
 * Thrown when a run's counted tokens exceed MIERUKA_TOKEN_CAP. The action that crossed the cap is
 * recorded first, so the trace shows it. Unset (the default, and every local and fixture run): no cap.
 */
export class TokenCapError extends Error {
  constructor(cap, total) {
    super(`token cap reached: ${total} tokens counted, cap is ${cap}`);
    this.name = 'TokenCapError';
    this.cap = cap;
    this.total = total;
  }
}

/** The cap for this process, from MIERUKA_TOKEN_CAP (a positive integer), or null. */
export function tokenCapFromEnv(env = process.env) {
  const raw = env.MIERUKA_TOKEN_CAP;
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`MIERUKA_TOKEN_CAP must be a positive integer, got ${JSON.stringify(raw)}`);
  return n;
}

export function createCounter({ cap = tokenCapFromEnv() } = {}) {
  /** @type {import('./adapters/types.js').ActionRecord[]} */
  const actions = [];
  let totalIn  = 0;
  let totalOut = 0;
  let seq      = 0;

  return {
    /**
     * Record one MCP tool-call.
     *
     * Counting strategy:
     *  - If response has a usage field: use it directly.
     *  - If response has Glazyr inline tokens_this_read: use tokensOut from
     *    that; count tokensIn via tiktoken on the serialised tool args.
     *  - Otherwise (Playwright): count both via tiktoken on tool name+args
     *    (tokensIn) and response text content (tokensOut).
     *
     * @param {{ response: unknown, tool: string, argsStr: string, startMs: number }} opts
     *   argsStr — JSON.stringify(toolArgs) — used for tiktoken fallback
     */
    recordMcp({ response, tool, argsStr = '{}', startMs }) {
      const { tokensIn: usageIn, tokensOut: usageOut, source } = extractMcpUsage(response);
      let tokensIn, tokensOut;

      if (source === 'usage') {
        tokensIn  = usageIn;
        tokensOut = usageOut;
      } else if (source === 'glazyr') {
        // tokensOut = what Glazyr reports it served; tokensIn = args cost
        tokensIn  = countTokens(tool + ' ' + argsStr);
        tokensOut = usageOut;
      } else {
        // Playwright or unknown: tiktoken on args + response text
        tokensIn  = countTokens(tool + ' ' + argsStr);
        tokensOut = countTokens(extractResponseText(response));
      }

      const durationMs = Date.now() - startMs;
      seq += 1;
      // Diagnostics only (does not affect counts): the start of what the
      // stack returned, so a failed run's trace shows why it failed.
      const head = extractResponseText(response).slice(0, 200);
      actions.push({ seq, tool, tokensIn, tokensOut, durationMs, isError: response?.isError === true, head });
      totalIn  += tokensIn;
      totalOut += tokensOut;
      if (cap !== null && totalIn + totalOut > cap) throw new TokenCapError(cap, totalIn + totalOut);
      return { tokensIn, tokensOut, durationMs };
    },

    /**
     * Record one raw CDP roundtrip (tiktoken on both sides).
     *
     * @param {string} requestStr   - JSON-stringified CDP command
     * @param {string} responseStr  - JSON-stringified CDP response
     * @param {string} method       - CDP method name
     * @param {number} startMs      - Date.now() before the call
     */
    recordCdp(requestStr, responseStr, method, startMs) {
      const tokensIn   = countTokens(requestStr);
      const tokensOut  = countTokens(responseStr);
      const durationMs = Date.now() - startMs;
      seq += 1;
      actions.push({ seq, tool: method, tokensIn, tokensOut, durationMs });
      totalIn  += tokensIn;
      totalOut += tokensOut;
      if (cap !== null && totalIn + totalOut > cap) throw new TokenCapError(cap, totalIn + totalOut);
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
