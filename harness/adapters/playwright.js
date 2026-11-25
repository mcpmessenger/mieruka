/**
 * playwright.js — Playwright MCP adapter.
 *
 * Connects to @playwright/mcp@latest --headless --browser chromium via npx,
 * mirroring .kiro/settings/mcp.json. Playwright MCP is the headline baseline.
 *
 * Token counting: reads usage.input_tokens / usage.output_tokens from
 * each MCP tool-call response via counter.js recordMcp().
 *
 * @param {object}  opts
 * @param {string}  opts.scenarioId   - e.g. "s1"
 * @param {function} opts.runScenario - async (callTool) => { ... }
 * @returns {Promise<import('./types.js').AdapterResult>}
 */

import { createMcpClient } from './mcp-client.js';
import { createCounter } from '../counter.js';

// Playwright MCP server config — mirrors .kiro/settings/mcp.json exactly.
const PLAYWRIGHT_COMMAND = 'npx';
const PLAYWRIGHT_ARGS    = [
  '--yes',
  '@playwright/mcp@latest',
  '--headless',
  '--browser', 'chromium',
];

/**
 * @param {{ scenarioId: string, runScenario: function }} opts
 * @returns {Promise<import('./types.js').AdapterResult>}
 */
export async function runPlaywright({ scenarioId, runScenario }) {
  const counter = createCounter();
  const startMs = Date.now();

  let client;
  try {
    client = await createMcpClient({ command: PLAYWRIGHT_COMMAND, args: PLAYWRIGHT_ARGS });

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
    stack:      'playwright',
    tokensIn,
    tokensOut,
    tokensTotal,
    actions:    counter.getActions(),
    success:    false,   // set by verifier.js
    latencyMs,
    scenarioId,
  };
}
