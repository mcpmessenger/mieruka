/**
 * template.js — JSON argument templates for toolMap entries.
 *
 *   "{{url}}"            exact placeholder: replaced by the value, keeping its JSON type
 *   "{{bind.node|int}}"  exact placeholder with the int filter: an integer
 *   "text={{target}}"    embedded placeholder: replaced as text
 *
 * `bind` rules capture a value from the most recent read output with a regular
 * expression (group 1), for servers that address elements by ids they hand out.
 */

export class TemplateError extends Error {
  constructor(message) { super(message); this.name = 'TemplateError'; }
}

const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w.]*)\s*(?:\|\s*(\w+)\s*)?\}\}/g;
const EXACT = /^\{\{\s*([A-Za-z_][\w.]*)\s*(?:\|\s*(\w+)\s*)?\}\}$/;
export const FILTERS = ['int'];
export const MAX_PATTERN_CHARS = 500;

/** Every placeholder in a JSON value: [{ name, filter, exact }]. */
export function parsePlaceholders(value, out = []) {
  if (typeof value === 'string') {
    const exact = EXACT.exec(value);
    if (exact) { out.push({ name: exact[1], filter: exact[2] ?? null, exact: true }); return out; }
    for (const m of value.matchAll(PLACEHOLDER)) out.push({ name: m[1], filter: m[2] ?? null, exact: false });
  } else if (Array.isArray(value)) {
    value.forEach(v => parsePlaceholders(v, out));
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach(v => parsePlaceholders(v, out));
  }
  return out;
}

function lookup(vars, name) {
  if (!(name in vars)) throw new TemplateError(`no value for placeholder {{${name}}}`);
  return vars[name];
}

/** Deep-copy a template, substituting placeholders from `vars` (flat object; bind values under "bind.<name>"). */
export function fillTemplate(template, vars) {
  if (typeof template === 'string') {
    const exact = EXACT.exec(template);
    if (exact) {
      const [, name, filter] = exact;
      const v = lookup(vars, name);
      if (!filter) return v;
      if (filter === 'int') {
        const n = typeof v === 'number' ? v : Number(String(v).trim());
        if (!Number.isInteger(n)) throw new TemplateError(`{{${name}|int}}: "${String(v).slice(0, 40)}" is not an integer`);
        return n;
      }
      throw new TemplateError(`unknown filter "${filter}" on {{${name}}}`);
    }
    return template.replace(PLACEHOLDER, (_m, name, filter) => {
      if (filter) throw new TemplateError(`filter "${filter}" on {{${name}}} is only allowed when the placeholder is the whole value`);
      return String(lookup(vars, name));
    });
  }
  if (Array.isArray(template)) return template.map(t => fillTemplate(t, vars));
  if (template && typeof template === 'object') return Object.fromEntries(Object.entries(template).map(([k, t]) => [k, fillTemplate(t, vars)]));
  return template;
}

export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Substitute placeholders in a bind pattern; values are regex-escaped. */
export function fillPattern(pattern, vars) {
  return pattern.replace(PLACEHOLDER, (_m, name) => escapeRegExp(String(lookup(vars, name))));
}

/**
 * Resolve one bind rule against read output. Returns the first capture group.
 * @throws TemplateError with a specific reason when nothing matches.
 */
export function resolveBind(name, rule, vars, readText) {
  if (rule.from !== 'read') throw new TemplateError(`bind "${name}": only from "read" is supported`);
  let re;
  try { re = new RegExp(fillPattern(rule.pattern, vars), 'm'); } catch (e) { throw new TemplateError(`bind "${name}": invalid pattern (${e.message})`); }
  const m = re.exec(readText);
  if (!m || m[1] === undefined) {
    const what = Object.entries(vars).filter(([k]) => !k.startsWith('bind.')).map(([k, v]) => `${k}=${JSON.stringify(String(v).slice(0, 40))}`).join(', ');
    throw new TemplateError(`bind "${name}" found no match in the last read output (${what}); is the element on the page, and was the page read first?`);
  }
  return m[1];
}
