import { createMcpClient } from './adapters/mcp-client.js';

const c = await createMcpClient({
  command: 'npx',
  args: ['--yes', '@playwright/mcp@latest', '--headless', '--browser', 'chromium'],
});

await c.callTool('browser_navigate', { url: 'https://httpbin.org/forms/post' });

const snap = await c.callTool('browser_snapshot', {});
const snapText = snap.content.map(x => x.text).join('\n');
console.log('snapshot (first 500):', snapText.slice(0, 500));

// Try browser_type with CSS selector
const r1 = await c.callTool('browser_type', { element: 'custname input', target: '[name=custname]', text: 'Mieruka' });
console.log('type custname isError:', r1.isError, r1.content[0].text.slice(0, 150));

const r2 = await c.callTool('browser_type', { element: 'custtel input', target: '[name=custtel]', text: '555-0100' });
console.log('type custtel isError:', r2.isError, r2.content[0].text.slice(0, 150));

const r3 = await c.callTool('browser_type', { element: 'custemail input', target: '[name=custemail]', text: 'test@mieruka.dev' });
console.log('type custemail isError:', r3.isError, r3.content[0].text.slice(0, 150));

const r4 = await c.callTool('browser_type', { element: 'comments', target: '[name=comments]', text: 's1-probe' });
console.log('type comments isError:', r4.isError, r4.content[0].text.slice(0, 150));

// Get snapshot again to find submit button ref
const snap2 = await c.callTool('browser_snapshot', {});
const snap2Text = snap2.content.map(x => x.text).join('\n');
const m = snap2Text.match(/button "Submit order" \[ref=(e\d+)\]/);
console.log('submit ref:', m?.[1]);

if (m) {
  const click = await c.callTool('browser_click', { element: 'Submit order button', target: m[1] });
  console.log('click isError:', click.isError, click.content[0].text.slice(0, 200));
  const snap3 = await c.callTool('browser_snapshot', {});
  const t3 = snap3.content.map(x => x.text).join('\n');
  console.log('URL:', t3.match(/Page URL: (.+)/)?.[1]);
  console.log('contains Mieruka:', t3.includes('Mieruka'));
}

await c.close();
