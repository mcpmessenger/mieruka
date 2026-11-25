/**
 * Quick one-shot script to list tools available from each MCP server.
 * Run: node harness/probe-tools.js glazyr
 *      node harness/probe-tools.js playwright
 */
import { createMcpClient } from './adapters/mcp-client.js';

const target = process.argv[2];

const configs = {
  glazyr: {
    command: 'wsl.exe',
    args: ['-d', 'glazyr-internal', '-u', 'root', '--', 'node', '/root/glazyr-mcp/node_modules/@glazyr/mcp/launcher.js'],
  },
  playwright: {
    command: 'npx',
    args: ['--yes', '@playwright/mcp@latest', '--headless', '--browser', 'chromium'],
  },
};

if (!configs[target]) {
  console.error('Usage: node harness/probe-tools.js [glazyr|playwright]');
  process.exit(1);
}

console.log(`Connecting to ${target}...`);
const client = await createMcpClient(configs[target]);
const tools  = await client.listTools();
console.log(`\n${target} tools (${tools.length}):`);
for (const t of tools) {
  console.log(`  ${t.name}`);
}
await client.close();
