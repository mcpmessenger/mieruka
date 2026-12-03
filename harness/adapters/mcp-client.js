/**
 * mcp-client.js — thin wrapper around the MCP SDK Client + StdioClientTransport.
 *
 * Both the Glazyr and Playwright adapters use this to spawn an MCP server as a
 * child process, send tool calls over stdio JSON-RPC, and read back the usage
 * metadata that counter.js needs.
 *
 * Usage:
 *   const client = await createMcpClient({ command, args });
 *   const result = await client.callTool(toolName, toolArgs);
 *   // result.usage = { input_tokens, output_tokens } if the server returns it
 *   await client.close();
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

/**
 * @typedef {Object} McpClient
 * @property {function(string, Record<string,unknown>): Promise<unknown>} callTool
 * @property {function(): Promise<void>} close
 * @property {function(): Promise<Array<{name:string}>>} listTools
 */

/** MIERUKA_MCP_CONNECT_TIMEOUT_MS as a positive integer, or null (unset or malformed: the SDK default). */
export function connectTimeoutFromEnv(env = process.env) {
  const n = Number(env.MIERUKA_MCP_CONNECT_TIMEOUT_MS);
  return Number.isInteger(n) && n > 0 ? n : null;
}

/**
 * Spawn an MCP server and return a connected client.
 *
 * @param {{ command: string, args: string[], env?: Record<string,string> }} opts
 * @returns {Promise<McpClient>}
 */
export async function createMcpClient({ command, args, env }) {
  const transport = new StdioClientTransport({
    command,
    args,
    env: env ? { ...process.env, ...env } : undefined,
  });

  const client = new Client(
    { name: 'mieruka-harness', version: '0.1.0' },
    { capabilities: {} },
  );

  // Hosted editions set MIERUKA_MCP_CONNECT_TIMEOUT_MS: a fresh runner box can take longer than the
  // SDK's 60 s default to answer initialize. Unset (local runs), the SDK default applies as before.
  const connectTimeoutMs = connectTimeoutFromEnv();
  await client.connect(transport, connectTimeoutMs ? { timeout: connectTimeoutMs } : undefined);

  return {
    async callTool(name, toolArgs = {}) {
      const response = await client.callTool({ name, arguments: toolArgs });
      return response;
    },

    async listTools() {
      const { tools } = await client.listTools();
      return tools;
    },

    async close() {
      await client.close();
    },
  };
}
