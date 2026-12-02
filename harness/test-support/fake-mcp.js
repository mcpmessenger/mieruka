/**
 * fake-mcp.js — in-memory MCP servers for tests (no network, no processes).
 *
 *   const { transportFactory, calls } = fakeServer({ tools, handler });
 *   await connectStack(stack, { transportFactory });
 *
 * `tools`: [{ name, description?, inputSchema }]; `handler(name, args)` returns the
 * tool result text (or { text, isError }). Every call is recorded in `calls`.
 * Two ready-made servers mirror the two addressing styles the registry must cover:
 *   idAddressedServer()        like Glazyr: elements have node ids printed in the read output
 *   selectorAddressedServer()  like Playwright MCP: elements addressed by CSS selector / text
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

export function fakeServer({ tools, handler }) {
  const calls = [];
  const transportFactory = () => {
    const server = new Server({ name: 'fake', version: '0.0.0' }, { capabilities: { tools: {} } });
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
    server.setRequestHandler(CallToolRequestSchema, async req => {
      const { name, arguments: args = {} } = req.params;
      calls.push({ name, args });
      const out = await handler(name, args);
      const { text, isError } = typeof out === 'string' ? { text: out, isError: false } : out;
      return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) };
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    server.connect(serverSide);
    return clientSide;
  };
  return { transportFactory, calls };
}

const str = { type: 'string' };
const obj = (properties, required = []) => ({ type: 'object', properties, required });

const FORM_PAGE_URL = 'https://httpbin.org/forms/post';
const ECHO = '{ "args": {}, "form": { "comments": "s1-batch4", "custname": "Mieruka" } }';

/** Glazyr-style: read output lists `[id] input TYPE name='field'`; type/click take node ids. */
export function idAddressedServer({ firstId = 132 } = {}) {
  const typed = {};
  const ids = { custname: firstId, custtel: firstId + 3, custemail: firstId + 6, comments: firstId + 36 };
  const labels = { custname: 'Customer name:', custtel: 'Telephone:', custemail: 'E-mail address:', comments: 'Delivery instructions:' };
  const submitId = firstId + 96;
  let page = 'start';
  const footer = n => `\n# glazyr seq=1 level=standard read_ms=1 tokens_this_read=${n} tokens_served_total=${n}`;
  return fakeServer({
    tools: [
      { name: 'glazyr_navigate', inputSchema: obj({ url: str, level: str, full: { type: 'boolean' } }, ['url']) },
      { name: 'glazyr_peek', inputSchema: obj({ level: str, force: { type: 'boolean' } }) },
      { name: 'glazyr_click', inputSchema: obj({ node_id: { type: 'integer' }, level: str }, ['node_id']) },
      { name: 'glazyr_type', inputSchema: obj({ node_id: { type: 'integer' }, text: str }, ['node_id', 'text']) },
    ],
    handler(name, a) {
      if (name === 'glazyr_navigate') { page = 'form'; return `# url: ${a.url} | title: Form${footer(72)}`; }
      if (name === 'glazyr_peek') {
        const lines = Object.entries(ids).map(([f, id]) => `      [${id}] input INPUT_TEXT name='${f}' label='${labels[f]}'`);
        return `# url: ${FORM_PAGE_URL}\nroot\n  form action='/post'\n${lines.join('\n')}\n      [${submitId}] input BUTTON_SUBMIT name=''\n        text 'Submit order'${footer(378)}`;
      }
      if (name === 'glazyr_type') {
        const field = Object.keys(ids).find(f => ids[f] === a.node_id);
        if (!field) return { text: `Glazyr: no element with id ${a.node_id}`, isError: true };
        typed[field] = a.text;
        return `Glazyr: typed ${a.text.length} chars into [${a.node_id}] '${field}'${footer(40)}`;
      }
      if (name === 'glazyr_click') {
        if (a.node_id !== submitId) return `Glazyr: clicked [${a.node_id}]. No navigation followed${footer(36)}`;
        page = 'post';
        return `# url: https://httpbin.org/post\nroot\n  text '${ECHO}'${footer(228)}`;
      }
      return { text: `unknown tool ${name}`, isError: true };
    },
  });
}

/** Playwright-style: addressed by CSS selector / text; the click response does not include the new page. */
export function selectorAddressedServer({ pageText } = {}) {
  let page = 'form';
  return fakeServer({
    tools: [
      { name: 'browser_navigate', inputSchema: obj({ url: str }, ['url']) },
      { name: 'browser_snapshot', inputSchema: obj({ target: str, filename: str }) },
      { name: 'browser_click', inputSchema: obj({ element: str, target: str }, ['target']) },
      { name: 'browser_type', inputSchema: obj({ element: str, target: str, text: str }, ['target', 'text']) },
    ],
    handler(name, a) {
      if (name === 'browser_navigate') { page = a.url.includes('Plain_text') ? 'article' : 'form'; return `### Ran Playwright code\n### Page\n- Page URL: ${a.url}`; }
      if (name === 'browser_type') return `### Ran Playwright code\nawait page.locator('${a.target}').fill('${a.text}');`;
      if (name === 'browser_click') { page = 'post'; return '### Ran Playwright code\n### Page\n- Page URL: https://httpbin.org/post\n### Snapshot\n- [Snapshot](x.yml)'; }
      if (name === 'browser_snapshot') {
        if (page === 'post') return '### Page\n- Page URL: https://httpbin.org/post\n### Snapshot\n```yaml\n- generic [ref=f1e1]: "{ \\"args\\": {}, \\"form\\": { \\"custname\\": \\"Mieruka\\" } }"\n```';
        if (page === 'article') return pageText ?? '### Page\n- Page URL: https://en.wikipedia.org/wiki/Plain_text\n- text: ", plain text is a loose term for unformatted text or nontextual data represented as text (e.g. file contents) using"';
        return '### Page\n- Page URL: https://httpbin.org/forms/post\n### Snapshot\n- textbox "Customer name:" [ref=e5]';
      }
      return { text: `unknown tool ${name}`, isError: true };
    },
  });
}
