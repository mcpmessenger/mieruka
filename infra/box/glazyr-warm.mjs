// glazyr-warm.mjs — image build only: start Glazyr once so its launcher creates the venv and downloads the
// browser bundle into GLAZYR_HOME, then close. Run as the runner user with GLAZYR_HOME set.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [launcher, home] = process.argv.slice(2);
const transport = new StdioClientTransport({ command: process.execPath, args: [launcher], env: { ...process.env, GLAZYR_HOME: home }, stderr: 'inherit' });
const client = new Client({ name: 'mieruka-image-build', version: '1' }, { capabilities: {} });
await client.connect(transport, { timeout: 900_000 });
const { tools } = await client.listTools();
const status = await client.callTool({ name: 'glazyr_status', arguments: {} });
console.log(`glazyr warm: ${tools.length} tools; ${(status.content ?? []).map(c => c.text).join(' ').match(/bridge_mode: [^\n]+/)?.[0] ?? 'no bridge line'}`);
await client.close();
process.exit(0);
