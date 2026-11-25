/**
 * glazyr.js — Glazyr MCP adapter.
 *
 * Connects to @glazyr/mcp@0.3.3 via the WSL launcher defined in
 * .kiro/settings/mcp.json. Glazyr is consumed as-is; no modifications.
 *
 * Token counting: Glazyr embeds token counts in its response text as
 * "tokens_this_read=N". counter.js parses this as tokensOut; tokensIn
 * is counted via tiktoken on the tool name + serialised args.
 *
 * @param {object}  opts
 * @param {string}  opts.scenarioId   - e.g. "s1"
 * @param {function} opts.runScenario - async (callTool) => { answer, ... }
 *   The scenario function receives a wrapped callTool(name, args) that
 *   automatically records tokens and timing.
 * @returns {Promise<import('./types.js').AdapterResult>}
 */

import { createMcpClient } from './mcp-client.js';
import { createCounter, freeEncoder } from '../counter.js';

// WSL launcher config — mirrors .kiro/settings/mcp.json exactly.
const GLAZYR_COMMAND = 'wsl.exe';
const GLAZYR_ARGS    = [
  '-d', 'glazyr-internal',
  '-u', 'root',
  '--',
  'node', '/root/glazyr-mcp/node_modules/@glazyr/mcp/launcher.js',
];

/**
 * @param {{ scenarioId: string, runScenario: function }} opts
 * @returns {Promise<import('./types.js').AdapterResult>}
 */
export async function runGlazyr({ scenarioId, runScenario }) {
  const counter = createCounter();
  const startMs = Date.now();

  let client;
  try {
    client = await createMcpClient({ command: GLAZYR_COMMAND, args: GLAZYR_ARGS });

    /**
     * Wrapped callTool that records tokens for every invocation.
     * Passed to the scenario so it never touches the counter directly.
     */
    async function callTool(name, args = {}) {
      const callStart = Date.now();
      const response  = await client.callTool(name, args);
      counter.recordMcp({ response, tool: name, argsStr: JSON.stringify(args), startMs: callStart });
      return response;
    }

    await runScenario(callTool);
  } finally {
    if (client) await client.close().catch(() => {});
  }

  const { tokensIn, tokensOut, tokensTotal } = counter.getTotals();
  const latencyMs = Date.now() - startMs;

  return {
    stack:      'glazyr',
    tokensIn,
    tokensOut,
    tokensTotal,
    actions:    counter.getActions(),
    success:    false,   // set by verifier.js
    latencyMs,
    scenarioId,
  };
}
