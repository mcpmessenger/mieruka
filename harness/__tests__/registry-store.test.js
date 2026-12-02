import fs from 'fs';
import os from 'os';
import path from 'path';
import { shapeIssues, loadStacks, loadUserStacks, saveUserStacks, getStack, normalizeInput, StoreError, STACKS_FILE } from '../registry/store.js';
import { getPresets, PRESET_IDS } from '../registry/presets.js';
import { chooseEngine } from '../registry-run.js';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mieruka-')), 'stacks.json');
const toolMap = getPresets().find(p => p.id === 'playwright').toolMap;
const good = () => ({ name: 'My Stack', transport: 'http', url: 'http://localhost:8931/mcp', toolMap });
const codes = i => shapeIssues(i).map(x => x.code);

describe('shapeIssues', () => {
  test('accepts a good http stack', () => expect(shapeIssues(good())).toEqual([]));
  test('rejects a preset id', () => expect(codes({ ...good(), id: 'glazyr' })).toContain('id-reserved'));
  test('rejects unknown fields', () => expect(codes({ ...good(), extra: 1 })).toContain('unknown-field'));
  test('rejects a raw header value', () => {
    expect(codes({ ...good(), headers: [{ name: 'Authorization', value: 'x' }] })).toContain('raw-secret');
  });
  test('accepts header by env name', () => {
    expect(shapeIssues({ ...good(), headers: [{ name: 'Authorization', env: 'MY_TOKEN', prefix: 'Bearer ' }] })).toEqual([]);
  });
  test('rejects a key-like string', () => {
    expect(codes({ ...good(), name: 'sk-' + 'a'.repeat(40) })).toContain('raw-secret');
  });
  test('stdio is disabled unless allowed', () => {
    const s = { name: 'x1', transport: 'stdio', command: 'node', toolMap };
    expect(codes(s)).toContain('stdio-disabled');
    expect(shapeIssues(s, { allowStdio: true })).toEqual([]);
  });
  test('rejects bad transport and missing url', () => {
    expect(codes({ name: 'ab', transport: 'ftp', toolMap })).toContain('bad-transport');
    expect(codes({ name: 'ab', transport: 'http', toolMap })).toContain('missing-url');
  });
});

describe('store', () => {
  test('presets first, then user stacks; file cannot alter presets', () => {
    const f = tmp();
    saveUserStacks([normalizeInput(good())], { file: f });
    const doc = JSON.parse(fs.readFileSync(f, 'utf8'));
    doc.stacks[0].name = 'tampered';
    fs.writeFileSync(f, JSON.stringify(doc));
    const all = loadStacks({ file: f });
    expect(all.slice(0, PRESET_IDS.length).map(s => s.id)).toEqual(PRESET_IDS);
    expect(all[0]).toEqual(getPresets()[0]);
    expect(loadUserStacks({ file: f }).map(s => s.id)).toEqual(['my-stack']);
    expect(getStack('my-stack', { file: f }).url).toBe('http://localhost:8931/mcp');
    expect(getStack('nope', { file: f })).toBeNull();
  });
  test('refuses to save presets or secrets', () => {
    const f = tmp();
    expect(() => saveUserStacks([{ id: 'glazyr' }], { file: f })).toThrow(StoreError);
    expect(() => saveUserStacks([{ id: 'zz', note: 'sk-' + 'b'.repeat(40) }], { file: f })).toThrow(StoreError);
  });
  test('committed stacks.json holds the code presets and no user stacks', () => {
    const doc = JSON.parse(fs.readFileSync(STACKS_FILE, 'utf8'));
    expect(doc.stacks).toEqual(JSON.parse(JSON.stringify(getPresets())));
  });
});

describe('presets', () => {
  test('built-ins are marked and raw CDP runs on the legacy engine', () => {
    const p = getPresets();
    expect(p.map(s => s.id)).toEqual(['glazyr', 'playwright', 'cdp', 'axtree']);
    expect(p.every(s => s.builtin === true)).toBe(true);
    expect(p[2].transport).toBe('builtin');
  });
  test('chooseEngine', () => {
    const [g, , c] = getPresets();
    expect(chooseEngine(g, undefined)).toEqual({ engine: 'legacy' });
    expect(chooseEngine(g, 'verbs')).toEqual({ engine: 'verbs' });
    expect(chooseEngine(c, undefined)).toEqual({ engine: 'legacy' });
    expect(chooseEngine(c, 'verbs').error).toMatch(/only run on the legacy engine/);
    expect(chooseEngine({ id: 'u', transport: 'http' }, undefined)).toEqual({ engine: 'verbs' });
    expect(chooseEngine({ id: 'u', transport: 'http' }, 'legacy').error).toMatch(/user stack/);
  });
});
