/**
 * connect.js — connect to a registry stack's MCP server and return a small client.
 *
 *   stdio  spawn `command args` (same transport options as harness/adapters/mcp-client.js)
 *   http   streamable HTTP at `url`; a URL whose path ends in /sse uses the SSE transport
 *
 * HTTP endpoints are checked again here (connect time), and every request goes
 * through guardedFetch, which re-checks the destination and refuses redirects.
 * Header secrets are read from the environment by NAME, only at this point.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { assertUrlAllowed, guardedFetch } from './security.js';

export class ConnectError extends Error {
  constructor(message, { cause } = {}) { super(message, { cause }); this.name = 'ConnectError'; }
}

export const DEFAULT_CONNECT_TIMEOUT_MS = 20_000;
export const DEFAULT_CALL_TIMEOUT_MS = 60_000;

/** Header object for a stack, resolving each env var NAME from the environment. */
export function resolveHeaders(stack, env = process.env) {
  const headers = {};
  for (const h of stack.headers ?? []) {
    const value = env[h.env];
    if (value === undefined || value === '') throw new ConnectError(`environment variable ${h.env} (for header "${h.name}") is not set on the server`);
    headers[h.name] = `${h.prefix ?? ''}${value}`;
  }
  return headers;
}

/**
 * @param {object} stack
 * @param {{ env?: object, connectTimeoutMs?: number, callTimeoutMs?: number, lookup?: Function, transportFactory?: (stack: object) => object }} [opts]
 *   transportFactory is for tests: it returns an MCP transport (e.g. in-memory) instead of a real one.
 * @returns {Promise<{ callTool: Function, listTools: Function, close: Function }>}
 */
export async function connectStack(stack, opts = {}) {
  const { env = process.env, connectTimeoutMs = DEFAULT_CONNECT_TIMEOUT_MS, callTimeoutMs = DEFAULT_CALL_TIMEOUT_MS, lookup, transportFactory } = opts;

  let transport;
  if (transportFactory) {
    transport = transportFactory(stack);
  } else if (stack.transport === 'stdio') {
    transport = new StdioClientTransport({ command: stack.command, args: stack.args ?? [] });
  } else if (stack.transport === 'http') {
    await assertUrlAllowed(stack.url, { lookup });                       // connect-time check
    const url = new URL(stack.url);
    const options = { requestInit: { headers: resolveHeaders(stack, env) }, fetch: guardedFetch(globalThis.fetch, { lookup }) };
    transport = url.pathname.replace(/\/+$/, '').endsWith('/sse') ? new SSEClientTransport(url, options) : new StreamableHTTPClientTransport(url, options);
  } else {
    throw new ConnectError(`transport "${stack.transport}" cannot be connected to (only http and stdio servers are MCP servers)`);
  }

  const client = new Client({ name: 'mieruka-registry', version: '0.1.0' }, { capabilities: {} });
  let timer;
  try {
    await Promise.race([
      // the SDK's initialize request has its own timeout (60 s by default); give it ours
      client.connect(transport, { timeout: connectTimeoutMs }),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new ConnectError(`timed out after ${connectTimeoutMs} ms connecting to ${stack.transport === 'http' ? stack.url : stack.command}`)), connectTimeoutMs); }),
    ]);
  } catch (e) {
    await client.close().catch(() => {});
    await transport.close?.().catch(() => {});
    if (e instanceof ConnectError || e?.name === 'StackSecurityError') throw e;
    throw new ConnectError(`could not connect to ${stack.transport === 'http' ? stack.url : stack.command}: ${e.message}`, { cause: e });
  } finally {
    clearTimeout(timer);
  }

  return {
    async callTool(name, args = {}) {
      return client.callTool({ name, arguments: args }, undefined, { timeout: callTimeoutMs });
    },
    async listTools() {
      const tools = [];
      let cursor;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, { timeout: callTimeoutMs });
        tools.push(...page.tools);
        cursor = page.nextCursor;
      } while (cursor);
      return tools;
    },
    async close() { await client.close().catch(() => {}); },
  };
}
