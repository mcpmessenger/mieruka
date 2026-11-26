import { createMcpClient } from './adapters/mcp-client.js';

const c = await createMcpClient({
  command: 'npx',
  args: ['--yes', '@playwright/mcp@latest', '--headless', '--browser', 'chromium'],
});
await c.callTool('browser_navigate', { url: 'https://en.wikipedia.org/wiki/Plain_text' });
const snap = await c.callTool('browser_snapshot', {});
const text = snap.content.map(x => x.text).join('\n');

// Search for lines containing paragraph content text
const lines = text.split('\n');
const longLines = lines.filter(l => {
  const t = l.trim();
  return t.length > 80 && t.includes('plain text') && !t.includes('[ref=') && !t.includes('/url:');
});
console.log('Lines with "plain text" (>80 chars):');
longLines.slice(0, 5).forEach(l => console.log(' ', l.slice(0, 200)));

// Also search near "plain text is"
const idx = text.toLowerCase().indexOf('plain text is a loose term');
console.log('\n"plain text is a loose term" index:', idx);
if (idx >= 0) console.log('context:', text.slice(Math.max(0, idx-20), idx + 300));

await c.close();
