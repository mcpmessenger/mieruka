import { createMcpClient } from './adapters/mcp-client.js';

const c = await createMcpClient({
  command: 'wsl.exe',
  args: ['-d', 'glazyr-internal', '-u', 'root', '--', 'node', '/root/glazyr-mcp/node_modules/@glazyr/mcp/launcher.js'],
});

const nav = await c.callTool('glazyr_navigate', { url: 'https://httpbin.org/forms/post' });
console.log('nav:', nav.content[0].text.slice(0, 200));

const peek = await c.callTool('glazyr_peek', { full: true });
const text = peek.content[0].text;
console.log('peek (first 1200):\n', text.slice(0, 1200));

// Extract node IDs from the peek text — format: [109] input INPUT_TEXT name='custname'
const nodeMap = {};
for (const m of text.matchAll(/\[(\d+)\] input \w+ name='(\w+)'/g)) {
  nodeMap[m[2]] = parseInt(m[1], 10);
}
// Also find submit button: [147] input BUTTON_SUBMIT
const submitM = text.match(/\[(\d+)\] input BUTTON_SUBMIT/);
const submitId = submitM ? parseInt(submitM[1], 10) : null;
console.log('\nnodeMap:', nodeMap, 'submitId:', submitId);

// Type into fields
if (nodeMap.custname) {
  const r = await c.callTool('glazyr_type', { node_id: nodeMap.custname, text: 'Mieruka' });
  console.log('type custname:', r.content[0].text.slice(0, 100));
}
if (nodeMap.custemail) {
  await c.callTool('glazyr_type', { node_id: nodeMap.custemail, text: 'probe@mieruka.dev' });
}
if (nodeMap.comments) {
  await c.callTool('glazyr_type', { node_id: nodeMap.comments, text: 'glazyr-probe' });
}

// Click submit
if (submitId) {
  const click = await c.callTool('glazyr_click', { node_id: submitId });
  const ct = click.content[0].text;
  console.log('click result (first 400):', ct.slice(0, 400));
  console.log('contains Mieruka:', ct.includes('Mieruka'));
  console.log('url in result:', ct.match(/url: (.+)/)?.[1]);
}

await c.close();
