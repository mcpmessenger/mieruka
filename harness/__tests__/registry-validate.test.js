import { validateStack } from '../registry/validate.js';
import { getPresets } from '../registry/presets.js';
import { idAddressedServer, selectorAddressedServer, fakeServer } from '../test-support/fake-mcp.js';
import { connectStack } from '../registry/connect.js';

const preset = id => getPresets().find(p => p.id === id);
const withServer = server => ({ connect: (s, o) => connectStack(s, { ...o, transportFactory: server.transportFactory }) });

describe('validateStack', () => {
  test('preset glazyr and playwright validate against matching servers', async () => {
    const g = await validateStack(preset('glazyr'), withServer(idAddressedServer()));
    expect(g.ok).toBe(true);
    const p = await validateStack(preset('playwright'), withServer(selectorAddressedServer()));
    expect(p.ok).toBe(true);
  });
  test('tool-not-found names verb and tool', async () => {
    const r = await validateStack(preset('playwright'), withServer(idAddressedServer()));
    expect(r.ok).toBe(false);
    expect(r.error.code).toBe('tool-not-found');
    expect(r.error.verb).toBe('navigate');
    expect(r.error.tool).toBe('browser_navigate');
  });
  test('missing-required-argument names the argument', async () => {
    const stack = { ...preset('playwright'), toolMap: { ...preset('playwright').toolMap, navigate: { tool: 'browser_navigate', args: {} } } };
    const r = await validateStack(stack, withServer(selectorAddressedServer()));
    expect(r.error.code).toBe('missing-required-argument');
    expect(r.error.argument).toBe('url');
  });
  test('an unmapped verb is rejected before connecting', async () => {
    const { submit, ...rest } = preset('playwright').toolMap;
    let connected = false;
    const r = await validateStack({ ...preset('playwright'), toolMap: rest }, { connect: async () => { connected = true; } });
    expect(r.ok).toBe(false);
    expect(r.error.verb).toBe('submit');
    expect(connected).toBe(false);
  });
  test('a metadata URL is rejected without connecting', async () => {
    let connected = false;
    const stack = { id: 'x1', name: 'x', transport: 'http', url: 'http://169.254.169.254/mcp', toolMap: preset('playwright').toolMap };
    const r = await validateStack(stack, { connect: async () => { connected = true; } });
    expect(r.ok).toBe(false);
    expect(connected).toBe(false);
  });
  test('connect failure is reported with a reason', async () => {
    const r = await validateStack(preset('playwright'), { connect: async () => { throw new Error('boom'); } });
    expect(r.ok).toBe(false);
    expect(r.error.message).toMatch(/boom/);
  });
  test('builtin driver validates without connecting', async () => {
    const r = await validateStack(preset('cdp'), { connect: async () => { throw new Error('no'); } });
    expect(r.ok).toBe(true);
  });
});
