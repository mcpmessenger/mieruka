import { createMcpClient } from './adapters/mcp-client.js';

const c = await createMcpClient({
  command: 'npx',
  args: ['--yes', '@playwright/mcp@latest', '--headless', '--browser', 'chromium'],
});

try {
  console.log('calling glazyr_navigate on playwright MCP...');
  const r = await c.callTool('glazyr_navigate', { url: 'https://example.com' });
  console.log('result (did NOT throw):', JSON.stringify(r).slice(0, 200));
  console.log('isError:', r.isError);
} catch (e) {
  console.log('threw:', e.message);
}

await c.close();
