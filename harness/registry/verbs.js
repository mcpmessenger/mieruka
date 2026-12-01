/**
 * verbs.js — the six canonical verbs and the engine that runs them through a
 * stack's toolMap.
 *
 * A scenario speaks only these verbs. The toolMap translates each one to that
 * server's tool name plus a JSON argument template. Every tool call is counted
 * with the same counter the built-in adapters use (counter.recordMcp).
 */

import { extractResponseText } from '../counter.js';
import { fillTemplate, parsePlaceholders, resolveBind, fillPattern, FILTERS, MAX_PATTERN_CHARS } from './template.js';

export const VERBS = ['navigate', 'read', 'click', 'type', 'submit', 'extract'];

/** Placeholders a verb's template may use (plus bind.<name> for binds the mapping declares). */
export const VERB_PLACEHOLDERS = {
  navigate: ['url'],
  read: [],
  click: ['target'],
  type: ['field', 'text'],
  submit: [],
  extract: ['query'],
};

export const MAX_RESPONSE_CHARS = 8_000_000;

export class VerbError extends Error {
  constructor(verb, tool, message) {
    super(`verb "${verb}"${tool ? ` (tool "${tool}")` : ''}: ${message}`);
    this.name = 'VerbError';
    this.verb = verb;
    this.tool = tool ?? null;
  }
}

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

// ── structural check of a toolMap ────────────────────────────────────────────

/** @returns {{ code: string, verb?: string, message: string }[]} empty when the toolMap is well-formed */
export function toolMapIssues(toolMap) {
  const issues = [];
  const add = (code, verb, message) => issues.push({ code, ...(verb ? { verb } : {}), message });

  if (!isPlainObject(toolMap)) return [{ code: 'toolmap-missing', message: 'toolMap must be an object mapping each canonical verb to a tool' }];
  for (const k of Object.keys(toolMap)) if (!VERBS.includes(k)) add('unknown-verb', k, `"${k}" is not a canonical verb (expected: ${VERBS.join(', ')})`);

  for (const verb of VERBS) {
    const m = toolMap[verb];
    if (m === undefined) { add('verb-unmapped', verb, `verb "${verb}" is not mapped`); continue; }
    if (!isPlainObject(m)) { add('bad-mapping', verb, `verb "${verb}": mapping must be an object`); continue; }

    if (verb === 'extract' && m.from !== undefined) {
      if (m.from !== 'read' || Object.keys(m).length !== 1) add('bad-mapping', verb, 'verb "extract": the from form is exactly {"from":"read"}');
      continue;
    }

    for (const k of Object.keys(m)) if (!['tool', 'args', 'bind'].includes(k)) add('unknown-field', verb, `verb "${verb}": unknown field "${k}" (allowed: tool, args, bind)`);
    if (typeof m.tool !== 'string' || !m.tool.trim()) { add('missing-tool', verb, `verb "${verb}": "tool" must be the server's tool name`); continue; }
    if (m.args !== undefined && !isPlainObject(m.args)) { add('bad-args', verb, `verb "${verb}": "args" must be a JSON object template`); continue; }

    const binds = m.bind ?? {};
    if (!isPlainObject(binds)) { add('bad-bind', verb, `verb "${verb}": "bind" must be an object`); continue; }
    const allowed = new Set(VERB_PLACEHOLDERS[verb]);
    for (const [name, rule] of Object.entries(binds)) {
      if (!/^[A-Za-z_]\w*$/.test(name)) { add('bad-bind', verb, `verb "${verb}": bind name "${name}" is not an identifier`); continue; }
      if (!isPlainObject(rule) || rule.from !== 'read' || typeof rule.pattern !== 'string') { add('bad-bind', verb, `verb "${verb}": bind "${name}" must be {"from":"read","pattern":"<regex with one capture group>"}`); continue; }
      if (rule.pattern.length > MAX_PATTERN_CHARS) { add('bad-bind', verb, `verb "${verb}": bind "${name}" pattern is longer than ${MAX_PATTERN_CHARS} characters`); continue; }
      for (const p of parsePlaceholders(rule.pattern)) {
        if (!allowed.has(p.name)) add('unknown-placeholder', verb, `verb "${verb}": bind "${name}" uses {{${p.name}}}, which this verb does not provide (provides: ${[...allowed].join(', ') || 'nothing'})`);
      }
      try {
        const sample = fillPattern(rule.pattern, Object.fromEntries([...allowed].map(a => [a, 'x'])));
        if (new RegExp(`${sample}|`).exec('').length < 2) add('bad-bind', verb, `verb "${verb}": bind "${name}" pattern needs a capture group (the captured text becomes the value)`);
      } catch (e) { add('bad-bind', verb, `verb "${verb}": bind "${name}" pattern is not a valid regular expression (${e.message})`); }
    }

    const bindNames = new Set(Object.keys(binds).map(n => `bind.${n}`));
    for (const p of parsePlaceholders(m.args ?? {})) {
      if (!allowed.has(p.name) && !bindNames.has(p.name)) {
        add('unknown-placeholder', verb, `verb "${verb}": args use {{${p.name}}}, which this verb does not provide (provides: ${[...allowed, ...bindNames].join(', ') || 'nothing'})`);
      }
      if (p.filter && !FILTERS.includes(p.filter)) add('unknown-filter', verb, `verb "${verb}": unknown filter "${p.filter}" on {{${p.name}}} (supported: ${FILTERS.join(', ')})`);
      if (p.filter && !p.exact) add('bad-filter', verb, `verb "${verb}": filter "${p.filter}" on {{${p.name}}} needs the placeholder to be the whole value`);
    }
  }
  return issues;
}

// ── the engine ───────────────────────────────────────────────────────────────

/**
 * @param {{ stack: object, client: { callTool: Function }, counter: ReturnType<typeof import('../counter.js').createCounter>, maxResponseChars?: number }} p
 */
export function createVerbSession({ stack, client, counter, maxResponseChars = MAX_RESPONSE_CHARS }) {
  const state = { lastRead: '', lastResponse: '' };

  async function callMapped(verb, vars, mapping) {
    // bind rules read the last `read` output
    const all = { ...vars };
    for (const [name, rule] of Object.entries(mapping.bind ?? {})) {
      try { all[`bind.${name}`] = resolveBind(name, rule, vars, state.lastRead); }
      catch (e) { throw new VerbError(verb, mapping.tool, e.message); }
    }
    let args;
    try { args = fillTemplate(mapping.args ?? {}, all); }
    catch (e) { throw new VerbError(verb, mapping.tool, e.message); }

    const startMs = Date.now();
    let response;
    try { response = await client.callTool(mapping.tool, args); }
    catch (e) { throw new VerbError(verb, mapping.tool, `the call failed: ${e.message}`); }
    counter.recordMcp({ response, tool: mapping.tool, argsStr: JSON.stringify(args), startMs });

    const text = extractResponseText(response);
    if (text.length > maxResponseChars) throw new VerbError(verb, mapping.tool, `response of ${text.length} characters exceeds the ${maxResponseChars} character limit`);
    if (response?.isError === true) throw new VerbError(verb, mapping.tool, `the server reported an error: ${text.replace(/\s+/g, ' ').slice(0, 200)}`);
    state.lastResponse = text;
    if (verb === 'read') state.lastRead = text;
    return text;
  }

  const mapping = verb => {
    const m = stack.toolMap?.[verb];
    if (!m) throw new VerbError(verb, null, 'is not mapped for this stack');
    return m;
  };

  return {
    get lastRead() { return state.lastRead; },
    get lastResponse() { return state.lastResponse; },

    navigate: url => callMapped('navigate', { url }, mapping('navigate')),
    read: () => callMapped('read', {}, mapping('read')),
    click: target => callMapped('click', { target }, mapping('click')),
    type: (field, text) => callMapped('type', { field, text }, mapping('type')),
    submit: () => callMapped('submit', {}, mapping('submit')),

    /**
     * Pull a value out of page text with the scenario's regular expression.
     * { from: "read" } mapping: from text the stack already returned (no server call, no tokens).
     * Tool mapping: calls that tool with {{query}} and extracts from its output.
     * Returns the first capture group, else the whole match, else "" (the verifier then fails honestly).
     */
    async extract(name, { pattern, query = name, source = 'read' }) {
      const m = mapping('extract');
      const text = m.from === 'read' ? (source === 'last' ? state.lastResponse : state.lastRead) : await callMapped('extract', { query }, m);
      const hit = pattern.exec(text);
      return hit ? (hit[1] ?? hit[0]) : '';
    },
  };
}
