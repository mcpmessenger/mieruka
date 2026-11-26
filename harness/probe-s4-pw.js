import { createMcpClient } from './adapters/mcp-client.js';

const c = await createMcpClient({
  command: 'npx',
  args: ['--yes', '@playwright/mcp@latest', '--headless', '--browser', 'chromium'],
});
await c.callTool('browser_navigate', { url: 'https://en.wikipedia.org/wiki/Plain_text' });
const snap = await c.callTool('browser_snapshot', {});
const text = snap.content.map(x => x.text).join('\n');

// Find the article body
const idx = text.indexOf('In computing');
console.log('index of "In computing":', idx);
if (idx >= 0) console.log('context (200):', text.slice(idx, idx + 300));

// Also find first paragraph element
const paraM = text.match(/paragraph[^:]*:\s*([^\n]{80,})/);
console.log('\nFirst long paragraph match:', paraM?.[1]?.slice(0, 200));

await c.close();
