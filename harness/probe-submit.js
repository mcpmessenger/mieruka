import { createMcpClient } from './adapters/mcp-client.js';

const c = await createMcpClient({
  command: 'npx',
  args: ['--yes', '@playwright/mcp@latest', '--headless', '--browser', 'chromium'],
});

await c.callTool('browser_navigate', { url: 'https://httpbin.org/forms/post' });
await c.callTool('browser_type', { element: 'custname', target: '[name=custname]', text: 'Mieruka' });
await c.callTool('browser_type', { element: 'custemail', target: '[name=custemail]', text: 'test@mieruka.dev' });
await c.callTool('browser_type', { element: 'comments', target: '[name=comments]', text: 's1-probe' });

const snap = await c.callTool('browser_snapshot', {});
const snapText = snap.content.map(x => x.text).join('\n');

// Extract button ref
const m = snapText.match(/button "Submit order" \[ref=(e\d+)\]/);
console.log('button ref:', m?.[1]);

if (m) {
  const click = await c.callTool('browser_click', { element: 'Submit order button', target: m[1] });
  console.log('click isError:', click.isError);
  console.log('click text:', click.content[0].text.slice(0, 300));

  const snap2 = await c.callTool('browser_snapshot', {});
  const t2 = snap2.content.map(x => x.text).join('\n');
  console.log('URL after submit:', t2.match(/Page URL: (.+)/)?.[1]);
  console.log('contains Mieruka:', t2.includes('Mieruka'));
  console.log('first 400:', t2.slice(0, 400));
}

await c.close();
