/**
 * Probe whether MCP server responses include usage fields.
 * Run: node harness/probe-usage.js [glazyr|playwright]
 */
import { createMcpClient } from './adapters/mcp-client.js';

const target = process.argv[2];

const configs = {
  glazyr: {
    command: 'wsl.exe',
    args: ['-d', 'glazyr-internal', '-u', 'root', '--', 'node', '/root/glazyr-mcp/node_modules/@glazyr/mcp/launcher.js'],
    tool: 'glazyr_navigate',
    args2: { url: 'https://example.com' },
  },
  playwright: {
    command: 'npx',
    args: ['--yes', '@playwright/mcp@latest', '--headless', '--browser', 'chromium'],
    tool: 'browser_navigate',
    args2: { url: 'https://example.com' },
  },
};

const cfg = configs[target];
if (!cfg) { console.error('Usage: node harness/probe-usage.js [glazyr|playwright]'); process.exit(1); }

console.log(`Probing ${target} for usage fields...`);
const client = await createMcpClient({ command: cfg.command, args: cfg.args });
const response = await client.callTool(cfg.tool, cfg.args2);
console.log('\nFull response keys:', Object.keys(response));
console.log('response.usage:', response.usage);
console.log('response.result?.usage:', response.result?.usage);
console.log('\nFull response (truncated):');
console.log(JSON.stringify(response, null, 2).slice(0, 1500));
await client.close();
