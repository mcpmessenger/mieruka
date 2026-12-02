/**
 * registry-verbs.test.js â€” the six verbs through real preset toolMaps, against in-memory fake servers
 * (one id-addressed like Glazyr, one selector-addressed like Playwright MCP).
 */

import { readFileSync } from 'fs';
import { toolMapIssues, createVerbSession, VERBS, VerbError } from '../registry/verbs.js';
import { getPresets } from '../registry/presets.js';
import { connectStack } from '../registry/connect.js';
import { createCounter, freeEncoder } from '../counter.js';
import { verify } from '../verifier.js';
import { VERB_SCENARIOS, UNSUPPORTED_SCENARIOS, scenarioProblem, S1_FORM_VALUES, S1_LEGACY_FIELD } from '../registry/scenarios.js';
import { idAddressedServer, selectorAddressedServer } from '../test-support/fake-mcp.js';

afterAll(() => freeEncoder());

const preset = id => getPresets().find(p => p.id === id);
async function open(stackId, server, over = {}) {
  const stack = { ...preset(stackId), ...over };
  const client = await connectStack(stack, { transportFactory: server.transportFactory });
  const counter = createCounter();
  return { stack, client, counter, v: createVerbSession({ stack, client, counter }) };
}

describe('toolMapIssues', () => {
  const good = () => preset('playwright').toolMap;

  test('both preset toolMaps are well-formed', () => {
    expect(toolMapIssues(preset('glazyr').toolMap)).toEqual([]);
    expect(toolMapIssues(preset('playwright').toolMap)).toEqual([]);
  });

  test('an unmapped verb is named', () => {
    const tm = good(); delete tm.submit;
    expect(toolMapIssues(tm)).toEqual([{ code: 'verb-unmapped', verb: 'submit', message: 'verb "submit" is not mapped' }]);
  });

  test('every canonical verb is required; an unknown verb is rejected', () => {
    expect(toolMapIssues({}).map(i => i.verb)).toEqual(VERBS);
    expect(toolMapIssues({ ...good(), scroll: { tool: 'x' } })).toEqual([expect.objectContaining({ code: 'unknown-verb', verb: 'scroll' })]);
    expect(toolMapIssues(null)[0].code).toBe('toolmap-missing');
  });

  test('a placeholder the verb does not provide is rejected', () => {
    const tm = good(); tm.read = { tool: 'browser_snapshot', args: { q: '{{url}}' } };
    expect(toolMapIssues(tm)).toEqual([expect.objectContaining({ code: 'unknown-placeholder', verb: 'read' })]);
    const tm2 = good(); tm2.type.args.text = '{{value}}';
    expect(toolMapIssues(tm2)[0]).toMatchObject({ code: 'unknown-placeholder', verb: 'type' });
  });

  test('bind rules are checked: source, capture group, pattern validity, unknown bind reference', () => {
    const g = () => preset('glazyr').toolMap;
    let tm = g(); tm.type.bind.node.from = 'page';
    expect(toolMapIssues(tm)[0]).toMatchObject({ code: 'bad-bind', verb: 'type' });
    tm = g(); tm.type.bind.node.pattern = "name='{{field}}'";
    expect(toolMapIssues(tm)[0]).toMatchObject({ code: 'bad-bind', verb: 'type' });
    expect(toolMapIssues(tm)[0].message).toMatch(/capture group/);
    tm = g(); tm.type.bind.node.pattern = '([unclosed';
    expect(toolMapIssues(tm)[0].message).toMatch(/not a valid regular expression/);
    tm = g(); tm.type.args.node_id = '{{bind.other|int}}';
    expect(toolMapIssues(tm)[0]).toMatchObject({ code: 'unknown-placeholder', verb: 'type' });
  });

  test('filters: unknown filter and filter inside a longer string', () => {
    const tm = good(); tm.navigate.args.url = '{{url|upper}}';
    expect(toolMapIssues(tm)[0]).toMatchObject({ code: 'unknown-filter', verb: 'navigate' });
    const tm2 = good(); tm2.navigate.args.url = 'x{{url|int}}';
    expect(toolMapIssues(tm2).map(i => i.code)).toContain('bad-filter');
  });

  test('extract: only {"from":"read"} or a tool mapping', () => {
    const tm = good(); tm.extract = { from: 'click' };
    expect(toolMapIssues(tm)[0]).toMatchObject({ code: 'bad-mapping', verb: 'extract' });
    const tm2 = good(); tm2.extract = { tool: 'browser_find', args: { text: '{{query}}' } };
    expect(toolMapIssues(tm2)).toEqual([]);
  });

  test('other malformed mappings', () => {
    const tm = good(); tm.read = { tool: '' };
    expect(toolMapIssues(tm)[0]).toMatchObject({ code: 'missing-tool', verb: 'read' });
    const tm2 = good(); tm2.read = { tool: 't', command: 'rm -rf /' };
    expect(toolMapIssues(tm2)[0]).toMatchObject({ code: 'unknown-field', verb: 'read' });
    const tm3 = good(); tm3.read = 'browser_snapshot';
    expect(toolMapIssues(tm3)[0]).toMatchObject({ code: 'bad-mapping', verb: 'read' });
  });
});

describe('tool-map translation: Glazyr preset (id-addressed, uses bind)', () => {
  test('each verb becomes that tool with that exact argument object', async () => {
    const server = idAddressedServer();
    const { v, client, counter } = await open('glazyr', server);
    await v.navigate('https://httpbin.org/forms/post');
    await v.read();
    await v.type('Customer name', 'Mieruka');
    await v.type('E-mail address', 'test@mieruka.dev');
    await v.submit();
    await client.close();

    expect(server.calls.map(c => c.name)).toEqual(['glazyr_navigate', 'glazyr_peek', 'glazyr_type', 'glazyr_type', 'glazyr_click']);
    expect(server.calls[0].args).toEqual({ url: 'https://httpbin.org/forms/post' });
    expect(server.calls[1].args).toEqual({ full: true });
    expect(server.calls[2].args).toEqual({ node_id: 132, text: 'Mieruka' });
    expect(server.calls[3].args).toEqual({ node_id: 138, text: 'test@mieruka.dev' });
    expect(server.calls[4].args).toEqual({ node_id: 228 });
    expect(typeof server.calls[2].args.node_id).toBe('number');
    expect(JSON.stringify(server.calls[2].args)).toBe('{"node_id":132,"text":"Mieruka"}');   // same serialisation as the legacy adapter path
    expect(counter.getActions().map(a => a.tool)).toEqual(server.calls.map(c => c.name));
  });

  test('tokens use the existing counting method (Glazyr tokens_this_read as tokensOut)', async () => {
    const server = idAddressedServer();
    const { v, client, counter } = await open('glazyr', server);
    await v.navigate('https://httpbin.org/forms/post');
    await v.read();
    await client.close();
    expect(counter.getActions().map(a => a.tokensOut)).toEqual([72, 378]);
    expect(counter.getTotals().tokensOut).toBe(450);
    expect(counter.getTotals().tokensIn).toBeGreaterThan(0);
  });

  test('click binds by visible label from the read output', async () => {
    const server = idAddressedServer();
    server.calls.length = 0;
    const stack = { ...preset('glazyr') };
    const { v, client } = await open('glazyr', server);
    // add a labelled link to the fake read output by reading through a custom handler is not needed:
    // exercise the bind pattern directly against a Glazyr-style line.
    const { resolveBind } = await import('../registry/template.js');
    const line = "  [479] link 'Jump to content' -> /wiki/Plain_text#bodyContent\n  [399] link '' -> /wiki/Main_Page";
    expect(resolveBind('node', stack.toolMap.click.bind.node, { target: 'Jump to content' }, line)).toBe('479');
    await client.close();
    void v;
  });

  test('typing into a field that is not in the last read fails with the specific reason, before any call', async () => {
    const server = idAddressedServer();
    const { v, client } = await open('glazyr', server);
    await v.navigate('https://httpbin.org/forms/post');
    await v.read();
    const before = server.calls.length;
    await expect(v.type('no_such_field', 'x')).rejects.toThrow(/verb "type" \(tool "glazyr_type"\): bind "node" found no match/);
    expect(server.calls.length).toBe(before);
    await client.close();
  });

  test('typing before any read fails the same way', async () => {
    const { v, client } = await open('glazyr', idAddressedServer());
    await expect(v.type('Customer name', 'x')).rejects.toBeInstanceOf(VerbError);
    await client.close();
  });
});

describe('tool-map translation: Playwright preset (selector-addressed, plain templates, no bind)', () => {
  test('the preset uses no bind at all', () => {
    for (const verb of VERBS) expect(preset('playwright').toolMap[verb].bind).toBeUndefined();
  });

  test('each verb becomes that tool with that exact argument object', async () => {
    const server = selectorAddressedServer();
    const { v, client } = await open('playwright', server);
    await v.navigate('https://httpbin.org/forms/post');
    await v.read();
    await v.type('Customer name', 'Mieruka');
    await v.click('Submit order');
    await v.submit();
    await client.close();
    expect(server.calls).toEqual([
      { name: 'browser_navigate', args: { url: 'https://httpbin.org/forms/post' } },
      { name: 'browser_snapshot', args: {} },
      { name: 'browser_type', args: { element: 'Customer name input', target: 'internal:label="Customer name"i', text: 'Mieruka' } },
      { name: 'browser_click', args: { element: 'Submit order', target: 'text=Submit order' } },
      { name: 'browser_click', args: { element: 'Submit button', target: 'button[type=submit], input[type=submit], button:not([type])' } },
    ]);
  });
});

describe('engine behaviour', () => {
  test('a tool that reports an error fails the verb, naming the tool and the server message', async () => {
    const server = idAddressedServer();
    const { v, client } = await open('glazyr', server);
    await v.navigate('https://httpbin.org/forms/post');
    await v.read();
    // node 999 does not exist on the fake server: force it through a stack whose type binds a fixed id
    const stack = { ...preset('glazyr'), toolMap: { ...preset('glazyr').toolMap, type: { tool: 'glazyr_type', args: { node_id: 999, text: '{{text}}' } } } };
    const v2 = createVerbSession({ stack, client, counter: createCounter() });
    await expect(v2.type('Customer name', 'x')).rejects.toThrow(/verb "type" \(tool "glazyr_type"\): the server reported an error: Glazyr: no element with id 999/);
    await client.close();
  });

  test('a response over the size limit fails the run', async () => {
    const stack = preset('glazyr');
    const client = await connectStack(stack, { transportFactory: idAddressedServer().transportFactory });
    const v = createVerbSession({ stack, client, counter: createCounter(), maxResponseChars: 200 });
    await expect(v.navigate('https://httpbin.org/forms/post')).resolves.toBeDefined();   // short enough
    await expect(v.read()).rejects.toThrow(/exceeds the 200 character limit/);
    await client.close();
  });

  test('extract from read makes no server call and costs no tokens; no match gives ""', async () => {
    const server = selectorAddressedServer();
    const { v, client, counter } = await open('playwright', server);
    await v.navigate('https://httpbin.org/forms/post');
    await v.read();
    const calls = server.calls.length, tokens = counter.getTotals().tokensTotal;
    expect(await v.extract('fact', { pattern: /httpbin\.org/ })).toBe('httpbin.org');
    expect(await v.extract('group', { pattern: /Page URL: (\S+)/ })).toBe('https://httpbin.org/forms/post');
    expect(await v.extract('nothing', { pattern: /zzz-not-there/ })).toBe('');
    expect(server.calls.length).toBe(calls);
    expect(counter.getTotals().tokensTotal).toBe(tokens);
    await client.close();
  });

  test('an extract mapped to a tool calls it with {{query}} and extracts from its output', async () => {
    const server = selectorAddressedServer();
    const stack = { ...preset('playwright'), toolMap: { ...preset('playwright').toolMap, extract: { tool: 'browser_snapshot', args: { target: '{{query}}' } } } };
    const client = await connectStack(stack, { transportFactory: server.transportFactory });
    const v = createVerbSession({ stack, client, counter: createCounter() });
    await v.navigate('https://httpbin.org/forms/post');
    expect(await v.extract('x', { pattern: /Page URL: (\S+)/, query: '#main' })).toBe('https://httpbin.org/forms/post');
    expect(server.calls.at(-1)).toEqual({ name: 'browser_snapshot', args: { target: '#main' } });
    await client.close();
  });
});

describe('verb-level scenarios', () => {
  async function run(stackId, scenarioId, server) {
    const { stack, client, counter, v } = await open(stackId, server);
    const ctx = {};
    await VERB_SCENARIOS[scenarioId].run(v, ctx);
    await client.close();
    const result = { stack: stack.id, scenarioId, ...counter.getTotals(), actions: counter.getActions(), success: false };
    return { ctx, result, vr: verify(result, ctx), calls: server.calls.map(c => c.name) };
  }

  test('S1 on the id-addressed stack: 7 calls, no extra read, passes the existing verifier', async () => {
    const { vr, calls, result, ctx } = await run('glazyr', 's1', idAddressedServer());
    expect(calls).toEqual(['glazyr_navigate', 'glazyr_peek', 'glazyr_type', 'glazyr_type', 'glazyr_type', 'glazyr_type', 'glazyr_click']);
    expect(vr.success).toBe(true);
    expect(ctx).toMatchObject({ expectedFact: 'httpbin.org', extractedFact: 'httpbin.org', formSubmitStatus: 'ok' });
    expect(result.tokensOut).toBe(72 + 378 + 40 * 4 + 228);
  });

  test('S1 on the selector-addressed stack: reads again after submit, because the click response has no page', async () => {
    const { vr, calls } = await run('playwright', 's1', selectorAddressedServer());
    expect(calls).toEqual(['browser_navigate', 'browser_snapshot', 'browser_type', 'browser_type', 'browser_type', 'browser_type', 'browser_click', 'browser_snapshot']);
    expect(vr.success).toBe(true);
  });

  test('S4 passes when the stack\'s read output contains the lead sentence, and fails when it does not', async () => {
    const ok = await run('playwright', 's4', selectorAddressedServer());
    expect(ok.vr.success).toBe(true);
    expect(ok.ctx.extractedText.toLowerCase()).toContain('plain text is a loose term for unformatted text');
    const bad = await run('playwright', 's4', selectorAddressedServer({ pageText: '### Page\n- Page URL: https://en.wikipedia.org/wiki/Plain_text\n- text: a different article body' }));
    expect(bad.vr.success).toBe(false);
  });

  test('S2 and S3 are refused for registry runs, with the reason', () => {
    expect(scenarioProblem('s2')).toBe(UNSUPPORTED_SCENARIOS.s2);
    expect(scenarioProblem('s3')).toMatch(/kills and restarts/);
    expect(scenarioProblem('s9')).toMatch(/unknown scenario "s9" \(available: s1, s4\)/);
    expect(scenarioProblem('s1')).toBeNull();
  });

  test('S1 form values match the legacy scenario file (same values, fields named by label)', () => {
    const legacy = readFileSync(new URL('../scenarios/s1.js', import.meta.url), 'utf8');
    expect(Object.keys(S1_LEGACY_FIELD).sort()).toEqual(Object.keys(S1_FORM_VALUES).sort());
    for (const [label, v] of Object.entries(S1_FORM_VALUES)) expect(legacy).toMatch(new RegExp(`${S1_LEGACY_FIELD[label]}:\\s*'${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}'`));
  });
  test('S1 names fields by accessible name only: no DOM attribute names', () => {
    for (const label of Object.keys(S1_FORM_VALUES)) {
      expect(label).toMatch(/^[A-Z][A-Za-z -]+$/);
      expect(Object.values(S1_LEGACY_FIELD)).not.toContain(label);
    }
  });
});
