/**
 * axtree.test.js — the AX-tree-only adapter, on a fixture AX tree and a fake CDP connection.
 * No browser, no network.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { buildAxTree, resolveByName, createAxSession, AxError, ALLOWED_CDP_METHODS, serializeSnapshot, currentEntry, FORMAT_VERSION } from '../adapters/axtree.js';
import { stampPerceptionFormat } from '../registry-run.js';
import { computeReceiptFor } from '../registry/receipt.js';
import { createCounter, freeEncoder } from '../counter.js';
import { getPresets } from '../registry/presets.js';
import { chooseEngine } from '../registry-run.js';
import { scenarioProblem } from '../registry/scenarios.js';

afterAll(() => freeEncoder());

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'adapters', 'axtree.js'), 'utf8');

// ── fixture: a small order form, as Accessibility.getFullAXTree returns it ───
const n = (nodeId, role, name, extra = {}) => ({ nodeId: String(nodeId), ignored: false, role: { type: 'role', value: role }, name: { type: 'computedString', value: name }, ...extra });
const FIXTURE = [
  n(1, 'RootWebArea', 'Order form', { childIds: ['2', '3', '9'], backendDOMNodeId: 1, properties: [{ name: 'focused', value: { type: 'boolean', value: true } }] }),
  { nodeId: '2', ignored: true, role: { type: 'role', value: 'none' }, parentId: '1', childIds: ['4'], backendDOMNodeId: 2 },
  n(3, 'heading', 'Place an order', { parentId: '1', backendDOMNodeId: 3, properties: [{ name: 'level', value: { type: 'integer', value: 1 } }] }),
  n(4, 'textbox', 'Customer name:', { parentId: '2', childIds: [], backendDOMNodeId: 40, value: { type: 'string', value: 'Ada' }, properties: [{ name: 'required', value: { type: 'boolean', value: true } }, { name: 'readonly', value: { type: 'boolean', value: false } }] }),
  n(5, 'textbox', 'Telephone:', { parentId: '9', backendDOMNodeId: 50 }),
  n(6, 'checkbox', 'Bacon', { parentId: '9', backendDOMNodeId: 60, properties: [{ name: 'checked', value: { type: 'tristate', value: 'mixed' } }] }),
  n(7, 'button', 'Cancel order', { parentId: '9', backendDOMNodeId: 70 }),
  n(8, 'button', 'Submit order', { parentId: '9', backendDOMNodeId: 80 }),
  n(9, 'form', '', { parentId: '1', childIds: ['5', '6', '7', '8', '10'], backendDOMNodeId: 90 }),
  n(10, 'button', 'Submit later', { parentId: '9', backendDOMNodeId: 100 }),
];

const EXPECTED = [
  '1. RootWebArea "Order form" [focused]',
  '  2. textbox "Customer name:" value="Ada" [required]',   // child of an ignored node keeps the ignored node's depth
  '  3. heading "Place an order" level=1',
  '  4. form ""',
  '    5. textbox "Telephone:"',
  '    6. checkbox "Bacon" [checked=mixed]',
  '    7. button "Cancel order"',
  '    8. button "Submit order"',
  '    9. button "Submit later"',
].join('\n');

describe('serialization', () => {
  test('format: indexed, indented, one node per line, ignored nodes excluded, flags and value written', () => {
    expect(buildAxTree(FIXTURE).text).toBe(EXPECTED);
  });
  test('deterministic: same tree, same text; input order of the flat list does not matter', () => {
    const a = buildAxTree(FIXTURE).text;
    expect(buildAxTree(FIXTURE).text).toBe(a);
    expect(buildAxTree(JSON.parse(JSON.stringify(FIXTURE))).text).toBe(a);
    expect(buildAxTree([...FIXTURE].reverse()).text).toBe(a);
  });
  test('indexes are 1-based, sequential and unique within a snapshot', () => {
    const { entries, text } = buildAxTree(FIXTURE);
    expect(entries.map(e => e.index)).toEqual(entries.map((_, i) => i + 1));
    expect(text.split('\n')).toHaveLength(entries.length);
  });
  test('ignored nodes never appear', () => {
    const { entries } = buildAxTree(FIXTURE);
    expect(entries.find(e => e.nodeId === '2')).toBeUndefined();
    expect(buildAxTree(FIXTURE).text).not.toMatch(/\bnone\b/);
  });
  test('names with quotes and newlines stay on one line', () => {
    const t = buildAxTree([n(1, 'link', 'say "hi"\nthere', { childIds: [] })]).text;
    expect(t).toBe('1. link "say \\"hi\\"\\nthere"');
    expect(t.split('\n')).toHaveLength(1);
  });
  test('an empty or missing tree serializes to nothing', () => {
    expect(buildAxTree([]).text).toBe('');
    expect(buildAxTree(undefined).text).toBe('');
  });
});

describe('snapshot header (format change 2026-12-02)', () => {
  test('the snapshot starts with the url and title lines, then the tree', () => {
    expect(serializeSnapshot(PAGE, buildAxTree(FIXTURE))).toBe(SNAPSHOT);
    expect(SNAPSHOT.split('\n').slice(0, 2)).toEqual(['# url: https://example.test/form', '# title: "Order form"']);
  });
  test('an untitled page writes "", quotes and newlines stay on their line', () => {
    expect(serializeSnapshot({ url: 'https://a.test/', title: '' }, buildAxTree([]))).toBe('# url: https://a.test/\n# title: ""');
    const t = serializeSnapshot({ url: 'https://a.test/x\ny', title: 'say "hi"\nnow' }, buildAxTree([]));
    expect(t.split('\n')).toHaveLength(2);
    expect(t).toContain('# title: "say \\"hi\\"\\nnow"');
  });
  test('currentEntry reads the current history entry, not the last one', () => {
    expect(currentEntry({ currentIndex: 0, entries: [{ url: 'u0', title: 't0' }, { url: 'u1', title: 't1' }] })).toEqual({ url: 'u0', title: 't0' });
    expect(currentEntry(undefined)).toEqual({ url: '', title: '' });
  });
  test('the header is counted in the snapshot tokens like the rest of the content', async () => {
    const { counter, v } = setup();
    await v.read();
    const withHeader = counter.getActions()[0].tokensOut;
    const treeOnly = createCounter();
    treeOnly.recordCdp('{}', EXPECTED, 'x', Date.now());
    expect(withHeader).toBeGreaterThan(treeOnly.getActions()[0].tokensOut);
    const exact = createCounter();
    exact.recordCdp('{}', SNAPSHOT, 'x', Date.now());
    expect(withHeader).toBe(exact.getActions()[0].tokensOut);
  });
  test('the S1 fact (the page domain) can be extracted from a read', async () => {
    const { v } = setup({ page: { url: 'https://httpbin.org/forms/post', title: '' } });
    await v.read();
    expect(await v.extract('fact', { pattern: /httpbin\.org/ })).toBe('httpbin.org');
  });
  test('the page metadata does not come from the DOM or from page script', () => {
    expect(ALLOWED_CDP_METHODS).toContain('Page.getNavigationHistory');
    expect(ALLOWED_CDP_METHODS.filter(m => m.startsWith('Runtime.') || m === 'DOM.getDocument' || m.startsWith('DOM.querySelector'))).toEqual([]);
  });
});

describe('formats v3 and v4 (2026-12-02): InlineTextBox dropped, text runs joined', () => {
  const t = (id, name, extra = {}) => n(id, 'StaticText', name, extra);
  const box = (id, name, parentId) => ({ nodeId: String(id), ignored: false, role: { type: 'role', value: 'InlineTextBox' }, name: { type: 'computedString', value: name }, parentId: String(parentId), childIds: [] });
  test('version constant', () => expect(FORMAT_VERSION).toBe('v4'));
  test('InlineTextBox nodes never appear', () => {
    const tree = buildAxTree([n(1, 'paragraph', '', { childIds: ['2'] }), t(2, 'Hello', { parentId: '1', childIds: ['3'] }), box(3, 'Hello', 2)]);
    expect(tree.text).toBe('1. paragraph ""\n  2. StaticText "Hello"');
    expect(tree.text).not.toMatch(/InlineTextBox/);
  });
  test('consecutive StaticText siblings under one parent become one line, indexed once', () => {
    const tree = buildAxTree([
      n(1, 'paragraph', '', { childIds: ['2', '4', '6', '7'] }),
      t(2, 'In computing, ', { parentId: '1', childIds: ['3'] }), box(3, 'In computing, ', 2),
      t(4, 'plain text', { parentId: '1', childIds: ['5'], backendDOMNodeId: 44 }), box(5, 'plain text', 4),
      t(6, ' is a loose term', { parentId: '1' }),
      n(7, 'link', 'printable characters', { parentId: '1' }),
    ]);
    expect(tree.text).toBe('1. paragraph ""\n  2. StaticText "In computing, plain text is a loose term"\n  3. link "printable characters"');
    expect(tree.entries[1]).toMatchObject({ joined: 3, nodeId: '2' });
  });
  test('v4: an inline wrapper (unnamed generic of only StaticText) joins the surrounding run', () => {
    const tree = buildAxTree([
      n(1, 'paragraph', '', { childIds: ['2', '3', '6'] }),
      t(2, ', ', { parentId: '1' }),
      n(3, 'generic', '', { parentId: '1', childIds: ['4'], backendDOMNodeId: 33 }), t(4, 'plain text', { parentId: '3', childIds: ['5'] }), box(5, 'plain text', 4),
      t(6, ' is a loose term', { parentId: '1' }),
    ]);
    expect(tree.text).toBe('1. paragraph ""\n  2. StaticText ", plain text is a loose term"');
    expect(tree.entries[1]).toMatchObject({ joined: 3, nodeId: '2' });
  });
  test('v4: the Wikipedia lead sentence shape lands on one line', () => {
    const tree = buildAxTree([
      n(1, 'paragraph', '', { childIds: ['2', '3', '5', '6', '8', '9'] }),
      t(2, 'In ', { parentId: '1' }),
      n(3, 'link', 'computing', { parentId: '1', childIds: ['4'] }), t(4, 'computing', { parentId: '3' }),
      t(5, ', ', { parentId: '1' }),
      n(6, 'generic', '', { parentId: '1', childIds: ['7'] }), t(7, 'plain text', { parentId: '6' }),
      t(8, ' is a loose term for unformatted text or nontextual data', { parentId: '1' }),
      n(9, 'link', 'printable characters', { parentId: '1' }),
    ]);
    expect(tree.text.split('\n').some(l => /plain text is a loose term for unformatted text/.test(l))).toBe(true);
    expect(tree.text).toContain('link "computing"');          // a link still ends a run
  });
  test('v4: a named generic, or a generic with a non-text child, is not a wrapper', () => {
    const named = buildAxTree([
      n(1, 'paragraph', '', { childIds: ['2', '3'] }), t(2, 'a', { parentId: '1' }),
      n(3, 'generic', 'Note', { parentId: '1', childIds: ['4'] }), t(4, 'b', { parentId: '3' }),
    ]);
    expect(named.text).toBe('1. paragraph ""\n  2. StaticText "a"\n  3. generic "Note"\n    4. StaticText "b"');
    const mixed = buildAxTree([
      n(1, 'paragraph', '', { childIds: ['2', '3'] }), t(2, 'a', { parentId: '1' }),
      n(3, 'generic', '', { parentId: '1', childIds: ['4', '5'] }), t(4, 'b', { parentId: '3' }), n(5, 'link', 'c', { parentId: '3' }),
    ]);
    expect(mixed.text).toBe('1. paragraph ""\n  2. StaticText "a"\n  3. generic ""\n    4. StaticText "b"\n    5. link "c"');
  });
  test('v4: a wrapper with no surrounding text is written as ordinary lines', () => {
    const tree = buildAxTree([n(1, 'cell', '', { childIds: ['2'] }), n(2, 'generic', '', { parentId: '1', childIds: ['3'] }), t(3, 'x', { parentId: '2' })]);
    expect(tree.text).toBe('1. cell ""\n  2. generic ""\n    3. StaticText "x"');
  });
  test('runs separated only by an ignored node count as the same parent and are joined', () => {
    const tree = buildAxTree([
      n(1, 'paragraph', '', { childIds: ['2', '3'] }),
      t(2, 'a', { parentId: '1' }),
      { nodeId: '3', ignored: true, role: { type: 'role', value: 'none' }, parentId: '1', childIds: ['4'] }, t(4, 'b', { parentId: '3' }),
    ]);
    expect(tree.text).toBe('1. paragraph ""\n  2. StaticText "ab"');
  });
  test('joined text resolves by name; the first run carries the node', () => {
    const tree = buildAxTree([n(1, 'button', 'Go', { childIds: ['2', '3'] }), t(2, 'Sub', { parentId: '1', backendDOMNodeId: 20 }), t(3, 'mit', { parentId: '1', backendDOMNodeId: 30 })]);
    expect(resolveByName(tree, 'submit').backendDOMNodeId).toBe(20);
  });
  test('v3 is deterministic', () => {
    const nodes = [n(1, 'p', '', { childIds: ['2', '3'] }), t(2, 'x', { parentId: '1' }), t(3, 'y', { parentId: '1' })];
    expect(buildAxTree(nodes).text).toBe(buildAxTree(JSON.parse(JSON.stringify(nodes))).text);
  });
  test('the format version is stamped on the AX receipt entry, and nowhere else', () => {
    const result = { runId: 'r', scenarioId: 's1', model: 'm', stack: 'axtree', perceptionFormat: 'axtree/v4', tokensIn: 1, tokensOut: 1, tokensTotal: 2, actions: [], success: true, latencyMs: 1 };
    const receipt = stampPerceptionFormat(computeReceiptFor([result], { defaultModel: 'm', modelRate: { m: 0 } }), result);
    expect(receipt.stacks[0].perceptionFormat).toBe('axtree/v4');
    const other = stampPerceptionFormat(computeReceiptFor([{ ...result, stack: 'playwright', perceptionFormat: undefined }], { defaultModel: 'm', modelRate: { m: 0 } }), { stack: 'playwright' });
    expect(other.stacks[0]).not.toHaveProperty('perceptionFormat');
  });
});

describe('resolution by name', () => {
  const tree = buildAxTree(FIXTURE);
  test('first match in tree order, case-insensitive, name contains the target', () => {
    expect(resolveByName(tree, 'SUBMIT').name).toBe('Submit order');          // before "Submit later"
    expect(resolveByName(tree, 'telephone').index).toBe(5);
    expect(resolveByName(tree, '  customer   name ').index).toBe(2);
  });
  test('role filter narrows the search', () => {
    expect(resolveByName(tree, 'submit', { roles: new Set(['button']) }).index).toBe(8);
    expect(resolveByName(tree, 'order', { roles: new Set(['heading']) }).role).toBe('heading');
    expect(resolveByName(tree, 'bacon', { roles: new Set(['button']) })).toBeNull();
  });
  test('no match, or an empty target, gives null', () => {
    expect(resolveByName(tree, 'nonexistent')).toBeNull();
    expect(resolveByName(tree, '   ')).toBeNull();
  });
  test('S1 fields resolve by their accessible names on the httpbin form tree', () => {
    const form = buildAxTree([
      n(1, 'RootWebArea', 'Form', { childIds: ['2', '3', '4', '5', '6'] }),
      n(2, 'textbox', 'Customer name:', { parentId: '1', backendDOMNodeId: 2 }),
      n(3, 'textbox', 'Telephone:', { parentId: '1', backendDOMNodeId: 3 }),
      n(4, 'textbox', 'E-mail address:', { parentId: '1', backendDOMNodeId: 4 }),
      n(5, 'textbox', 'Delivery instructions:', { parentId: '1', backendDOMNodeId: 5, properties: [{ name: 'multiline', value: { type: 'boolean', value: true } }] }),
      n(6, 'button', 'Submit order', { parentId: '1', backendDOMNodeId: 6 }),
    ]);
    const roles = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
    for (const [label, id] of [['Customer name', 2], ['Telephone', 3], ['E-mail address', 4], ['Delivery instructions', 5]]) {
      expect(resolveByName(form, label, { roles }).backendDOMNodeId).toBe(id);
    }
  });
  test('a DOM attribute name is not an accessible name', () => {
    expect(resolveByName(tree, 'custname')).toBeNull();
  });
});

// ── a fake CDP connection ────────────────────────────────────────────────────
const PAGE = { url: 'https://example.test/form', title: 'Order form' };
const HEADER = '# url: https://example.test/form\n# title: "Order form"';
const SNAPSHOT = `${HEADER}\n${EXPECTED}`;
function fakeCdp({ nodes = FIXTURE, boxes = {}, failMethods = {}, navigates = true, page = PAGE } = {}) {
  const sent = [];
  const cdp = {
    sent,
    async send(method, params = {}) {
      sent.push({ method, params });
      if (failMethods[method]) throw new Error(failMethods[method]);
      if (method === 'Accessibility.getFullAXTree') return { nodes };
      if (method === 'Page.navigate') return { frameId: 'f' };
      if (method === 'Page.getNavigationHistory') return { currentIndex: 1, entries: [{ id: 1, url: 'about:blank', title: '' }, { id: 2, url: page.url, title: page.title }] };
      if (method === 'DOM.getBoxModel') {
        const box = boxes[params.backendNodeId];
        if (box === 'throw') throw new Error('Could not compute box model.');
        if (box === undefined) return { model: { content: [10, 10, 110, 10, 110, 30, 10, 30], border: [10, 10, 110, 10, 110, 30, 10, 30] } };
        return { model: box };
      }
      return {};
    },
    wait: (event) => ({ done: Promise.resolve(event === 'Page.loadEventFired' || navigates), cancel() {} }),
  };
  return cdp;
}
const setup = opts => {
  const cdp = fakeCdp(opts);
  const counter = createCounter();
  return { cdp, counter, v: createAxSession({ cdp, counter }) };
};

describe('verbs on a fake CDP connection', () => {
  test('navigate: Page.navigate then a counted snapshot', async () => {
    const { cdp, counter, v } = setup();
    const text = await v.navigate('https://example.test/form');
    expect(text).toBe(SNAPSHOT);
    expect(cdp.sent.map(s => s.method)).toEqual(['Page.navigate', 'Page.getNavigationHistory', 'Accessibility.getFullAXTree']);
    const [a] = counter.getActions();
    expect(a.tool).toBe('Page.navigate+Accessibility.getFullAXTree');
    expect(a.tokensOut).toBeGreaterThan(0);
  });
  test('every snapshot is charged exactly like a DOM dump: recordCdp, tiktoken over the text the agent receives', async () => {
    const { counter, v } = setup();
    await v.navigate('https://example.test/');
    await v.read();
    const [nav, read] = counter.getActions();
    expect(read.tool).toBe('Accessibility.getFullAXTree');
    const direct = createCounter();
    direct.recordCdp(JSON.stringify({ method: 'Accessibility.getFullAXTree', params: {} }), SNAPSHOT, 'Accessibility.getFullAXTree', Date.now());
    expect([read.tokensIn, read.tokensOut]).toEqual([direct.getActions()[0].tokensIn, direct.getActions()[0].tokensOut]);
    expect(counter.getTotals().tokensTotal).toBe(nav.tokensIn + nav.tokensOut + read.tokensIn + read.tokensOut);
  });
  test('click: name -> backendDOMNodeId -> box center -> press and release', async () => {
    const { cdp, v } = setup();
    await v.read();
    cdp.sent.length = 0;
    await v.click('cancel order');
    expect(cdp.sent.map(s => s.method)).toEqual(['DOM.getBoxModel', 'Input.dispatchMouseEvent', 'Input.dispatchMouseEvent']);
    expect(cdp.sent[0].params).toEqual({ backendNodeId: 70 });
    expect(cdp.sent[1].params).toMatchObject({ type: 'mousePressed', x: 60, y: 20, button: 'left' });
    expect(cdp.sent[2].params).toMatchObject({ type: 'mouseReleased', x: 60, y: 20 });
    expect(v.lastResponse).toBe('clicked 7. button "Cancel order"');
  });
  test('type: focus the named text field, then insertText; no value is set any other way', async () => {
    const { cdp, v } = setup();
    await v.read();
    cdp.sent.length = 0;
    await v.type('telephone', '555-0100');
    expect(cdp.sent).toEqual([{ method: 'DOM.focus', params: { backendNodeId: 50 } }, { method: 'Input.insertText', params: { text: '555-0100' } }]);
  });
  test('type only resolves text-entry roles (a button named like the field is not a field)', async () => {
    const { v } = setup();
    await v.read();
    await expect(v.type('Cancel order', 'x')).rejects.toThrow(/no text field named "Cancel order"/);
  });
  test('submit: first button named "submit" in tree order, clicked as above', async () => {
    const { cdp, v } = setup();
    await v.read();
    cdp.sent.length = 0;
    await v.submit();
    expect(cdp.sent[0]).toEqual({ method: 'DOM.getBoxModel', params: { backendNodeId: 80 } });
    expect(v.lastResponse).toBe('clicked 8. button "Submit order"');
  });
  test('extract: pattern over the last read, no call and no tokens', async () => {
    const { cdp, counter, v } = setup();
    await v.read();
    const before = [cdp.sent.length, counter.getTotals().tokensTotal];
    expect(await v.extract('t', { pattern: /Place an order/ })).toBe('Place an order');
    expect(await v.extract('t', { pattern: /not on the page/ })).toBe('');
    expect([cdp.sent.length, counter.getTotals().tokensTotal]).toEqual(before);
  });
  test('click or type before any snapshot is refused', async () => {
    const { v } = setup();
    await expect(v.click('x')).rejects.toThrow(/no snapshot yet/);
  });
});

describe('failures are recorded, with no fallback', () => {
  test('a node with no box fails the verb with a recorded error and sends no mouse events', async () => {
    const { cdp, counter, v } = setup({ boxes: { 70: 'throw' } });
    await v.read();
    cdp.sent.length = 0;
    await expect(v.click('cancel order')).rejects.toThrow(AxError);
    await expect(v.click('cancel order')).rejects.toThrow(/has no box/);
    expect(cdp.sent.map(s => s.method).filter(m => m === 'Input.dispatchMouseEvent')).toHaveLength(0);
    const last = counter.getActions().at(-1);
    expect(last.isError).toBe(true);
    expect(last.head).toMatch(/has no box/);
  });
  test('an empty box (zero area) counts as no box', async () => {
    const { v } = setup({ boxes: { 70: { content: [5, 5, 5, 5, 5, 5, 5, 5], border: [5, 5, 5, 5, 5, 5, 5, 5] } } });
    await v.read();
    await expect(v.click('cancel order')).rejects.toThrow(/empty box/);
  });
  test('no node with that name is a recorded failure, not a search of the DOM', async () => {
    const { cdp, counter, v } = setup();
    await v.read();
    cdp.sent.length = 0;
    await expect(v.click('Checkout')).rejects.toThrow(/no node named "Checkout"/);
    expect(cdp.sent).toHaveLength(0);
    expect(counter.getActions().at(-1).isError).toBe(true);
  });
  test('a node without a backendDOMNodeId fails', async () => {
    const nodes = FIXTURE.map(x => (x.nodeId === '7' ? { ...x, backendDOMNodeId: undefined } : x));
    const { v } = setup({ nodes });
    await v.read();
    await expect(v.click('cancel order')).rejects.toThrow(/no backendDOMNodeId/);
  });
  test('a field that cannot be focused fails and nothing is inserted', async () => {
    const { cdp, v } = setup({ failMethods: { 'DOM.focus': 'Element is not focusable' } });
    await v.read();
    await expect(v.type('telephone', 'x')).rejects.toThrow(/could not be focused/);
    expect(cdp.sent.find(s => s.method === 'Input.insertText')).toBeUndefined();
  });
});

describe('the hard rule', () => {
  test('source has no script evaluation and no selector queries', () => {
    expect(SRC).not.toMatch(/Runtime\.evaluate/);
    expect(SRC).not.toMatch(/querySelector/);
    expect(SRC).not.toMatch(/\.evaluate\(/);
    expect(SRC).not.toMatch(/Runtime\./);
  });
  test('DOM-domain commands are limited to geometry and focus', () => {
    const dom = ALLOWED_CDP_METHODS.filter(m => m.startsWith('DOM.'));
    expect(dom.sort()).toEqual(['DOM.focus', 'DOM.getBoxModel']);
    for (const m of SRC.match(/\bDOM\.[A-Za-z]+/g) ?? []) expect(['DOM.focus', 'DOM.getBoxModel']).toContain(m);
  });
  test('every command sent across a full S1-style session is on the allow-list', async () => {
    const { cdp, v } = setup();
    await v.navigate('https://example.test/');
    await v.read();
    await v.type('customer name', 'Ada');
    await v.type('telephone', '1');
    await v.submit();
    await v.read();
    for (const { method } of cdp.sent) expect(ALLOWED_CDP_METHODS).toContain(method);
  });
});

describe('registration', () => {
  const axtree = () => getPresets().find(p => p.id === 'axtree');
  test('built-in preset, raw CDP shape, flagged as an expansion baseline', () => {
    expect(axtree()).toMatchObject({ id: 'axtree', name: 'AX Tree (raw CDP)', transport: 'builtin', adapter: 'axtree', builtin: true, expansion: true });
  });
  test('the committed stacks.json carries it', () => {
    const doc = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'app', 'state', 'stacks.json'), 'utf8'));
    expect(doc.stacks.find(s => s.id === 'axtree')).toEqual(JSON.parse(JSON.stringify(axtree())));
  });
  test('it runs through its own adapter and only the six-verb scenarios (S1, S4)', () => {
    expect(chooseEngine(axtree(), undefined)).toEqual({ engine: 'adapter' });
    expect(chooseEngine(axtree(), 'legacy').error).toMatch(/own adapter/);
    expect(scenarioProblem('s1')).toBeNull();
    expect(scenarioProblem('s4')).toBeNull();
    expect(scenarioProblem('s3')).toMatch(/not available/);
  });
  test('the three core presets keep their engines', () => {
    expect(chooseEngine(getPresets()[0], undefined)).toEqual({ engine: 'legacy' });
    expect(chooseEngine(getPresets()[2], undefined)).toEqual({ engine: 'legacy' });
  });
});
