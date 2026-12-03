/**
 * axtree.js — AX-tree-only baseline (expansion set #1).
 *
 * Mieruka is a measuring instrument. This adapter measures what an agent spends when the
 * ONLY page representation it ever receives is Chrome's accessibility tree, and the only
 * way it finds an element is by that tree.
 *
 * ── Perception format (the definition of what the agent receives) ───────────────
 * Source: CDP Accessibility.getFullAXTree for the current page, preceded by two metadata header
 * lines (see "Change 2026-12-02" below):
 *
 *     # url: <the page URL>
 *     # title: "<the page title>"
 *
 * Both come from Page.getNavigationHistory (the current entry). The title is a JSON string; an
 * untitled page is written as "". The header is part of the snapshot text and is counted in the
 * snapshot's tokens like all other content. After the header, the tree is serialized as plain
 * text, one node per line, in tree order (depth-first, children in the order the tree lists them):
 *
 *     <indent><index>. <role> "<name>"[ value="<value>"][ [flag]...]
 *
 *   indent  two spaces per level of depth. Depth counts INCLUDED ancestors only.
 *   index   1-based, assigned in tree order over the included nodes. Stable within one
 *           snapshot (the same tree always yields the same indexes); a new snapshot
 *           numbers again from 1.
 *   role    the node's AX role (RootWebArea, heading, link, textbox, StaticText, ...).
 *   name    the node's accessible name, written as a JSON string (quotes and control
 *           characters escaped). An unnamed node is written as "".
 *   value   present only when the node has a non-empty value.
 *   flags   state flags in a fixed order: focused disabled required readonly checked
 *           pressed expanded selected invalid multiline, then level=N for headings.
 *           A boolean-true property is written [flag]; a tristate "mixed" as [flag=mixed].
 *
 *   Nodes the browser flags as ignored are EXCLUDED. An ignored node's own line is omitted;
 *   its children are still visited and keep the depth the ignored node would have had.
 *   InlineTextBox nodes are EXCLUDED (v3). Consecutive StaticText siblings under the same
 *   included parent are JOINED onto one line (v3), and an inline wrapper among them joins the
 *   run too (v4); see buildAxTree for the exact rule.
 *   Nothing else is added: no DOM, no page script output.
 *
 * Format versions (stamped on every AX receipt as perceptionFormat "axtree/<version>"):
 *   v1  (until 2026-12-02)  tree lines only; InlineTextBox lines included; no URL anywhere.
 *   v2  (2026-12-02)        + the url and title header lines.
 *   v3  (2026-12-02)        + InlineTextBox nodes dropped; consecutive StaticText siblings under the
 *                             same parent joined onto one line.
 *   v4  (2026-12-02)        + an inline wrapper (an unnamed `generic` whose children are only
 *                             StaticText, e.g. a <b> or <span> around a word) joins the surrounding
 *                             StaticText run, so a sentence with an emphasised word stays on one line.
 *                             v4 is the last revision of this baseline for this round.
 *   Receipts made under v1, v2 and v3 stay as they are in app/state/expansion-runs.json; v1/v2
 *   receipts carry no stamp (the stamp was introduced with v3).
 *
 * Change 2026-12-02 (v2): the two header lines (url, title) were added to the format. Before this date
 * the snapshot was the tree lines only, with no URL anywhere in it. S1 asks for the page's domain;
 * the first AX S1 run under the label-named script (receipt 707a6c63-7053-459e-b8eb-27f506f7bfb2)
 * failed because the tree carries no URL. That receipt is kept as a failed run under the earlier
 * format. Receipts from before this date were produced without the header.
 *
 * Token counting: every serialized snapshot is counted through counter.recordCdp(), the same
 * path the raw CDP adapter uses (tiktoken cl100k_base). Each click / type / submit is one more
 * recorded action: the command sent and the one-line result the agent receives. A failed verb
 * is recorded as an error action.
 *
 * ── Verbs (the six canonical verbs, same scenario scripts as every other stack) ──
 *   navigate  Page.navigate, wait for load, then snapshot.
 *   read      a fresh snapshot.
 *   click     find the target by NAME in the last snapshot (first match in tree order, name
 *             contains the target, case-insensitive), take its backendDOMNodeId, read its box
 *             with DOM.getBoxModel, and press/release the left mouse button at the box center
 *             with Input.dispatchMouseEvent. No box: the verb fails. There is no fallback.
 *   type      find the field by name among text-entry roles (textbox, searchbox, combobox,
 *             spinbutton), DOM.focus its backendDOMNodeId, then Input.insertText. Values are
 *             never set by running script in the page.
 *   submit    find the first `button` whose name contains "submit" and click it as above.
 *   extract   a pattern match over the text the last read returned (no call, no tokens).
 *
 * ── HARD RULE ────────────────────────────────────────────────────────────────────
 * Elements are found ONLY in the AX tree. This file runs no script in the page, issues no
 * selector queries and does no text search over the DOM. The DOM domain is used for exactly
 * two things, both on an already-resolved backendDOMNodeId: box geometry and focus. A test
 * checks every command this adapter sends against that allow-list. If a verb cannot be said
 * under this rule, it fails and the failure is the measurement.
 */
import puppeteer from 'puppeteer-core';
import path from 'path';
import os from 'os';
import { existsSync, readdirSync } from 'fs';
import { createCounter } from '../counter.js';

export const STACK_ID = 'axtree';

/** The perception format version. Stamped on every AX result and receipt. */
export const FORMAT_VERSION = 'v4';
export const FORMAT_DATE = '2026-12-02';

/** Every CDP method this adapter is allowed to send. */
export const ALLOWED_CDP_METHODS = [
  'Page.enable', 'Accessibility.enable',
  'Page.navigate', 'Page.getNavigationHistory', 'Accessibility.getFullAXTree',
  'DOM.getBoxModel', 'DOM.focus',
  'Input.dispatchMouseEvent', 'Input.insertText',
];

const FLAG_ORDER = ['focused', 'disabled', 'required', 'readonly', 'checked', 'pressed', 'expanded', 'selected', 'invalid', 'multiline'];
const TEXT_ENTRY_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
const BUTTON_ROLES = new Set(['button']);

export class AxError extends Error {
  constructor(verb, message) {
    super(`verb "${verb}": ${message}`);
    this.name = 'AxError';
    this.verb = verb;
  }
}

// ── perception: serialize ────────────────────────────────────────────────────

const axValue = v => (v && typeof v === 'object' ? v.value : v);

function flagsOf(node) {
  const props = new Map();
  for (const p of node.properties ?? []) props.set(p.name, axValue(p.value));
  const out = [];
  for (const name of FLAG_ORDER) {
    if (!props.has(name)) continue;
    const v = props.get(name);
    if (v === true || v === 'true') out.push(`[${name}]`);
    else if (typeof v === 'string' && v !== '' && v !== 'false') out.push(`[${name}=${v}]`);
  }
  if (props.has('level') && Number.isFinite(Number(props.get('level')))) out.push(`level=${Number(props.get('level'))}`);
  return out;
}

/**
 * Turn the nodes of Accessibility.getFullAXTree into the tree lines of the snapshot (format v4).
 * Pure and deterministic: the same tree always gives the same text and indexes.
 *
 *   - ignored nodes: no line; their children are visited at the ignored node's depth and count
 *     as children of the nearest included ancestor (so "same parent" means same included parent).
 *   - InlineTextBox nodes: dropped with their subtree (they repeat their StaticText parent's text).
 *   - a text run is a maximal sequence of consecutive siblings (same included parent), each of
 *     which is a StaticText or an inline wrapper: an unnamed `generic` whose children (after the
 *     rules above) are one or more StaticText and nothing else (v4).
 *   - a run that contains at least one StaticText sibling becomes ONE StaticText line whose name
 *     is the concatenation, in order, of the StaticText names and the wrappers' text. The line takes
 *     the run's first node (and its backendDOMNodeId). A run made only of wrappers is written as
 *     ordinary lines (it has no surrounding text to join).
 *
 * @param {object[]} rawNodes  the `nodes` array of Accessibility.getFullAXTree
 * @returns {{ text: string, entries: { index: number, depth: number, role: string, name: string, value: string, flags: string[], backendDOMNodeId: number|undefined, nodeId: string, joined?: number }[] }}
 */
export function buildAxTree(rawNodes) {
  const nodes = Array.isArray(rawNodes) ? rawNodes : [];
  const byId = new Map(nodes.map(n => [String(n.nodeId), n]));
  const roots = nodes.filter(n => n.parentId === undefined || !byId.has(String(n.parentId)));
  const seen = new Set();
  const roleOf = n => String(axValue(n.role) ?? '');

  // The included children of a node, in order, with ignored nodes replaced by their own
  // included children and InlineTextBox nodes removed.
  function effectiveChildren(n, { mark = true } = {}) {
    const out = [];
    const walk = list => {
      for (const c of list) {
        const id = String(c.nodeId);
        if (seen.has(id)) continue;
        if (roleOf(c) === 'InlineTextBox') { if (mark) seen.add(id); continue; }
        if (c.ignored === true) { if (mark) seen.add(id); walk((c.childIds ?? []).map(k => byId.get(String(k))).filter(Boolean)); continue; }
        out.push(c);
      }
    };
    walk((n.childIds ?? []).map(k => byId.get(String(k))).filter(Boolean));
    return out;
  }

  const isText = c => roleOf(c) === 'StaticText';
  // v4: an inline wrapper is an unnamed generic whose effective children are only StaticText
  const isWrapper = c => {
    if (roleOf(c) !== 'generic' || String(axValue(c.name) ?? '') !== '') return false;
    const kids = effectiveChildren(c, { mark: false });
    return kids.length > 0 && kids.every(isText);
  };
  const entries = [];
  const entryOf = (n, depth) => {
    const rawValue = axValue(n.value);
    return { index: 0, depth, role: roleOf(n), name: String(axValue(n.name) ?? ''), value: rawValue === undefined || rawValue === null ? '' : String(rawValue), flags: flagsOf(n), backendDOMNodeId: n.backendDOMNodeId, nodeId: String(n.nodeId) };
  };
  // explicit stack of sibling lists: [{ list, i, depth }]
  const rootList = [];
  for (const r of roots) {
    const id = String(r.nodeId);
    if (r.ignored === true || roleOf(r) === 'InlineTextBox') { seen.add(id); if (r.ignored === true) rootList.push(...effectiveChildren(r)); }
    else rootList.push(r);
  }
  const stack = [{ list: rootList, i: 0, depth: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    if (frame.i >= frame.list.length) { stack.pop(); continue; }
    const n = frame.list[frame.i++];
    const id = String(n.nodeId);
    if (seen.has(id)) continue;
    seen.add(id);
    const e = entryOf(n, frame.depth);
    if (isText(n) || isWrapper(n)) {
      // collect the text run that starts here
      const run = [n];
      let j = frame.i;
      while (j < frame.list.length && !seen.has(String(frame.list[j].nodeId)) && (isText(frame.list[j]) || isWrapper(frame.list[j]))) run.push(frame.list[j++]);
      if (run.some(isText)) {
        frame.i = j;
        let name = '';
        for (const m of run) {
          seen.add(String(m.nodeId));
          if (isText(m)) { name += String(axValue(m.name) ?? ''); effectiveChildren(m); }
          else for (const c of effectiveChildren(m)) { seen.add(String(c.nodeId)); effectiveChildren(c); name += String(axValue(c.name) ?? ''); }
        }
        e.role = 'StaticText';
        e.name = name;
        if (run.length > 1) e.joined = run.length;
        e.index = entries.length + 1;
        entries.push(e);
        continue;
      }
    }
    e.index = entries.length + 1;
    entries.push(e);
    const kids = effectiveChildren(n);
    if (kids.length) stack.push({ list: kids, i: 0, depth: frame.depth + 1 });
  }
  const lines = entries.map(e => {
    const value = e.value === '' ? '' : ` value=${JSON.stringify(e.value)}`;
    const flags = e.flags.length ? ` ${e.flags.join(' ')}` : '';
    return `${'  '.repeat(e.depth)}${e.index}. ${e.role} ${JSON.stringify(e.name)}${value}${flags}`;
  });
  return { text: lines.join('\n'), entries };
}

/**
 * The snapshot text the agent receives: the metadata header, then the tree lines.
 * @param {{ url?: string, title?: string }} meta
 * @param {{ text: string }} tree  from buildAxTree
 */
export function serializeSnapshot(meta, tree) {
  const header = `# url: ${String(meta?.url ?? '').replace(/[\r\n]+/g, ' ')}\n# title: ${JSON.stringify(String(meta?.title ?? ''))}`;
  return tree.text ? `${header}\n${tree.text}` : header;
}

/** The current entry of Page.getNavigationHistory, as { url, title }. */
export function currentEntry(history) {
  const e = history?.entries?.[history?.currentIndex ?? -1];
  return { url: e?.url ?? '', title: e?.title ?? '' };
}

// ── finding elements: by name, in the tree ──────────────────────────────────

export const normalizeName = s => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * First included node, in tree order, whose accessible name contains `target`.
 * @param {{ entries: object[] }} tree
 * @param {string} target
 * @param {{ roles?: Set<string> }} [opts]  restrict to these roles
 */
export function resolveByName(tree, target, { roles } = {}) {
  const want = normalizeName(target);
  if (!want) return null;
  return tree.entries.find(e => (!roles || roles.has(e.role)) && normalizeName(e.name).includes(want)) ?? null;
}

// ── the session: six verbs over a CDP connection ────────────────────────────

/**
 * @param {{ cdp: { send: Function, wait: Function }, counter: ReturnType<typeof createCounter> }} p
 *   cdp.send(method, params) -> result; cdp.wait(event, ms, predicate?) -> { done: Promise<boolean>, cancel() }
 */
export function createAxSession({ cdp, counter }) {
  const state = { tree: null, lastRead: '', lastResponse: '' };

  const fail = (verb, tool, request, message, startMs) => {
    counter.recordMcp({ response: { isError: true, content: [{ type: 'text', text: message }] }, tool, argsStr: JSON.stringify(request), startMs });
    throw new AxError(verb, message);
  };
  const record = (tool, request, resultText, startMs) => {
    counter.recordCdp(JSON.stringify(request), resultText, tool, startMs);
    state.lastResponse = resultText;
  };

  async function snapshot(tool, request, startMs) {
    const meta = currentEntry(await cdp.send('Page.getNavigationHistory', {}));
    const { nodes } = await cdp.send('Accessibility.getFullAXTree', {});
    const tree = buildAxTree(nodes);
    const text = serializeSnapshot(meta, tree);
    state.tree = tree;
    state.lastRead = text;
    record(tool, request, text, startMs);
    return text;
  }

  const needTree = verb => {
    if (!state.tree) throw new AxError(verb, 'no snapshot yet: navigate or read first');
    return state.tree;
  };

  /** Box center of an already-resolved node, or a recorded failure. */
  async function boxCenter(verb, node, request, startMs) {
    const tool = 'Input.dispatchMouseEvent';
    if (node.backendDOMNodeId === undefined) fail(verb, tool, request, `node ${node.index} (${node.role} ${JSON.stringify(node.name)}) has no backendDOMNodeId`, startMs);
    let model;
    try { ({ model } = await cdp.send('DOM.getBoxModel', { backendNodeId: node.backendDOMNodeId })); }
    catch (e) { fail(verb, tool, request, `node ${node.index} (${node.role} ${JSON.stringify(node.name)}) has no box: ${e.message}`, startMs); }
    const quad = model?.border ?? model?.content;
    if (!Array.isArray(quad) || quad.length < 8) fail(verb, tool, request, `node ${node.index} (${node.role} ${JSON.stringify(node.name)}) has no box`, startMs);
    const xs = [quad[0], quad[2], quad[4], quad[6]];
    const ys = [quad[1], quad[3], quad[5], quad[7]];
    const width = Math.max(...xs) - Math.min(...xs);
    const height = Math.max(...ys) - Math.min(...ys);
    if (!(width > 0 && height > 0)) fail(verb, tool, request, `node ${node.index} (${node.role} ${JSON.stringify(node.name)}) has an empty box (${width}x${height})`, startMs);
    return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
  }

  async function clickNode(verb, node, startMs) {
    const request = { method: 'Input.dispatchMouseEvent', params: { node: node.index } };
    const { x, y } = await boxCenter(verb, node, request, startMs);
    const navigated = cdp.wait('Page.frameNavigated', 1500, p => !p?.frame?.parentId);
    const loaded = cdp.wait('Page.loadEventFired', 16_000);
    try {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    } catch (e) {
      navigated.cancel(); loaded.cancel();
      fail(verb, 'Input.dispatchMouseEvent', request, `the mouse event failed: ${e.message}`, startMs);
    }
    if (await navigated.done) await loaded.done; else loaded.cancel();
    record('Input.dispatchMouseEvent', { method: 'Input.dispatchMouseEvent', params: { type: 'mousePressed', x, y, button: 'left', clickCount: 1 } },
      `clicked ${node.index}. ${node.role} ${JSON.stringify(node.name)}`, startMs);
    return state.lastResponse;
  }

  return {
    get lastRead() { return state.lastRead; },
    get lastResponse() { return state.lastResponse; },
    get tree() { return state.tree; },

    async navigate(url) {
      const startMs = Date.now();
      const request = { method: 'Page.navigate+Accessibility.getFullAXTree', params: { url } };
      const loaded = cdp.wait('Page.loadEventFired', 30_000);
      let nav;
      try { nav = await cdp.send('Page.navigate', { url }); }
      catch (e) { loaded.cancel(); fail('navigate', request.method, request, `Page.navigate failed: ${e.message}`, startMs); }
      if (nav?.errorText) { loaded.cancel(); fail('navigate', request.method, request, `Page.navigate: ${nav.errorText}`, startMs); }
      if (!(await loaded.done)) fail('navigate', request.method, request, 'the page did not finish loading within 30000 ms', startMs);
      return snapshot(request.method, request, startMs);
    },

    async read() {
      const startMs = Date.now();
      return snapshot('Accessibility.getFullAXTree', { method: 'Accessibility.getFullAXTree', params: {} }, startMs);
    },

    async click(target) {
      const startMs = Date.now();
      const tree = needTree('click');
      const node = resolveByName(tree, target);
      if (!node) fail('click', 'Input.dispatchMouseEvent', { target }, `no node named ${JSON.stringify(target)} in the last snapshot`, startMs);
      return clickNode('click', node, startMs);
    },

    async type(field, text) {
      const startMs = Date.now();
      const tree = needTree('type');
      const request = { method: 'Input.insertText', params: { field, text } };
      const node = resolveByName(tree, field, { roles: TEXT_ENTRY_ROLES });
      if (!node) fail('type', 'Input.insertText', request, `no text field named ${JSON.stringify(field)} in the last snapshot (searched roles: ${[...TEXT_ENTRY_ROLES].join(', ')})`, startMs);
      if (node.backendDOMNodeId === undefined) fail('type', 'Input.insertText', request, `node ${node.index} (${node.role} ${JSON.stringify(node.name)}) has no backendDOMNodeId`, startMs);
      try { await cdp.send('DOM.focus', { backendNodeId: node.backendDOMNodeId }); }
      catch (e) { fail('type', 'Input.insertText', request, `node ${node.index} (${node.role} ${JSON.stringify(node.name)}) could not be focused: ${e.message}`, startMs); }
      try { await cdp.send('Input.insertText', { text }); }
      catch (e) { fail('type', 'Input.insertText', request, `insertText failed: ${e.message}`, startMs); }
      record('Input.insertText', { method: 'Input.insertText', params: { text } }, `typed ${text.length} characters into ${node.index}. ${node.role} ${JSON.stringify(node.name)}`, startMs);
      return state.lastResponse;
    },

    async submit() {
      const startMs = Date.now();
      const tree = needTree('submit');
      const node = resolveByName(tree, 'submit', { roles: BUTTON_ROLES });
      if (!node) fail('submit', 'Input.dispatchMouseEvent', { target: 'submit' }, 'no button named "submit" in the last snapshot', startMs);
      return clickNode('submit', node, startMs);
    },

    /** A pattern match over text the last read already returned. No call, no tokens. */
    async extract(_name, { pattern, source = 'read' }) {
      const text = source === 'last' ? state.lastResponse : state.lastRead;
      const hit = pattern.exec(text);
      return hit ? (hit[1] ?? hit[0]) : '';
    },
  };
}

// ── the browser ──────────────────────────────────────────────────────────────

function resolveChromiumPath() {
  if (process.env.CDP_CHROME_PATH) return process.env.CDP_CHROME_PATH;
  const base = process.env.PLAYWRIGHT_BROWSERS_PATH ?? path.join(os.homedir(), 'AppData', 'Local', 'ms-playwright');
  const builds = existsSync(base)
    ? readdirSync(base).map(d => d.match(/^chromium-(\d+)$/)).filter(Boolean).sort((a, b) => Number(b[1]) - Number(a[1])).map(m => path.join(base, m[0], 'chrome-win64', 'chrome.exe'))
    : [];
  for (const p of builds) if (existsSync(p)) return p;
  throw new Error(`No Chromium executable found under ${base}. Run "npx playwright install chromium" or set CDP_CHROME_PATH.`);
}

function wrapCdpSession(session) {
  return {
    send: (method, params = {}) => session.send(method, params),
    wait(event, ms, predicate = () => true) {
      let settle;
      const done = new Promise(resolve => {
        const onEvent = p => { if (predicate(p)) { cleanup(); resolve(true); } };
        const timer = setTimeout(() => { cleanup(); resolve(false); }, ms);
        function cleanup() { clearTimeout(timer); session.off(event, onEvent); }
        session.on(event, onEvent);
        settle = () => { cleanup(); resolve(false); };
      });
      return { done, cancel: () => settle() };
    },
  };
}

/**
 * Launch headless Chromium, open a CDP session, hand a verb session to `run(session, { page })`, close
 * the browser. The caller owns the counter, so a partial run can still be reported.
 */
export async function runAxtreeSession({ counter, run }) {
  const browser = await puppeteer.launch({ executablePath: resolveChromiumPath(), headless: true, args: ['--no-sandbox', '--disable-setuid-sandbox'] });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    const cdp = wrapCdpSession(await page.createCDPSession());
    await cdp.send('Page.enable');
    await cdp.send('Accessibility.enable');
    // `page` is handed to the caller for the hosted verifier's own page-state read (harness/hosted/page-state.js);
    // the AX session itself never runs page script.
    return await run(createAxSession({ cdp, counter }), { page });
  } finally {
    await browser.close().catch(() => {});
  }
}

/**
 * Legacy-shaped entry point: returns an AdapterResult like runCdp(). A failed verb does not throw;
 * it is recorded on the result (`_error`) and the run is not successful.
 * @param {{ scenarioId: string, runScenario: (session: object) => Promise<void> }} opts
 */
export async function runAxtree({ scenarioId, runScenario }) {
  const counter = createCounter();
  const startMs = Date.now();
  let error = null;
  try { await runAxtreeSession({ counter, run: runScenario }); } catch (e) { error = e; }
  const { tokensIn, tokensOut, tokensTotal } = counter.getTotals();
  return {
    stack: STACK_ID, perceptionFormat: `axtree/${FORMAT_VERSION}`, tokensIn, tokensOut, tokensTotal, actions: counter.getActions(),
    success: false, latencyMs: Date.now() - startMs, scenarioId,
    ...(error ? { _error: error.message } : {}),
  };
}
