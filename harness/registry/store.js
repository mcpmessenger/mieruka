/**
 * store.js — app/state/stacks.json: presets (owned by code) plus user stacks.
 *
 * Secrets: a stack never holds a secret value. Headers carry the NAME of an
 * environment variable; the value is read from the environment when connecting.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { getPresets, PRESET_IDS } from './presets.js';
import { findSecret } from './security.js';

export const STACKS_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'app', 'state', 'stacks.json');
export const MAX_USER_STACKS = 25;

const ID_RE = /^[a-z0-9][a-z0-9-]{1,38}$/;
const ENV_RE = /^[A-Z_][A-Z0-9_]*$/;
const HEADER_NAME_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const INPUT_KEYS = new Set(['id', 'name', 'transport', 'url', 'command', 'args', 'headers', 'toolMap']);

export class StoreError extends Error {
  constructor(message) { super(message); this.name = 'StoreError'; }
}

export function slugify(name) {
  return String(name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 38);
}

/**
 * Shape check of a registration request (no network). toolMap structure is checked
 * separately (verbs.toolMapIssues).
 * @returns {{ code: string, field?: string, message: string }[]}
 */
export function shapeIssues(input, { allowStdio = false } = {}) {
  const issues = [];
  const add = (code, field, message) => issues.push({ code, ...(field ? { field } : {}), message });
  if (!input || typeof input !== 'object' || Array.isArray(input)) return [{ code: 'bad-body', message: 'request body must be a JSON object' }];

  for (const k of Object.keys(input)) if (!INPUT_KEYS.has(k)) add('unknown-field', k, `unknown field "${k}" (allowed: ${[...INPUT_KEYS].join(', ')})`);

  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > 60) add('bad-name', 'name', 'name is required (1-60 characters)');
  const id = input.id ?? slugify(name);
  if (!ID_RE.test(id)) add('bad-id', 'id', `id "${id}" must be 2-39 characters of a-z, 0-9 and "-", starting with a letter or digit`);
  if (PRESET_IDS.includes(id)) add('id-reserved', 'id', `id "${id}" belongs to a built-in stack`);

  if (!['http', 'stdio'].includes(input.transport)) add('bad-transport', 'transport', 'transport must be "http" or "stdio"');
  if (input.transport === 'http') {
    if (typeof input.url !== 'string' || !input.url.trim()) add('missing-url', 'url', 'an http stack needs "url"');
    if (input.command !== undefined || input.args !== undefined) add('unknown-field', 'command', 'an http stack takes "url", not "command"/"args"');
  }
  if (input.transport === 'stdio') {
    if (!allowStdio) add('stdio-disabled', 'transport', 'stdio stacks run a local command and are disabled; set MIERUKA_ALLOW_STDIO_STACKS=1 on the server (and register from the same machine) to enable them');
    if (typeof input.command !== 'string' || !input.command.trim()) add('missing-command', 'command', 'a stdio stack needs "command"');
    if (input.args !== undefined && !(Array.isArray(input.args) && input.args.every(a => typeof a === 'string'))) add('bad-args', 'args', '"args" must be an array of strings');
    if (input.url !== undefined) add('unknown-field', 'url', 'a stdio stack takes "command"/"args", not "url"');
  }

  if (input.headers !== undefined) {
    if (!Array.isArray(input.headers)) add('bad-headers', 'headers', '"headers" must be an array of {name, env, prefix?}');
    else input.headers.forEach((h, i) => {
      const where = `headers[${i}]`;
      if (!h || typeof h !== 'object' || Array.isArray(h)) return add('bad-headers', where, 'each header must be an object {name, env, prefix?}');
      for (const k of Object.keys(h)) {
        if (!['name', 'env', 'prefix'].includes(k)) {
          add(k === 'value' ? 'raw-secret' : 'unknown-field', `${where}.${k}`,
            k === 'value' ? `${where} has a raw "value"; secrets are never stored. Give the NAME of an environment variable in "env" instead` : `unknown header field "${k}"`);
        }
      }
      if (typeof h.name !== 'string' || !HEADER_NAME_RE.test(h.name)) add('bad-headers', `${where}.name`, 'header "name" must be a valid HTTP header name');
      if (typeof h.env !== 'string' || !ENV_RE.test(h.env)) add('bad-headers', `${where}.env`, 'header "env" must be the NAME of an environment variable (A-Z, 0-9, underscore)');
      if (h.prefix !== undefined && (typeof h.prefix !== 'string' || h.prefix.length > 20)) add('bad-headers', `${where}.prefix`, 'header "prefix" must be a short string such as "Bearer "');
    });
  }

  const secret = findSecret(input);
  if (secret) add('raw-secret', secret.path, `${secret.path} contains what looks like a ${secret.kind}; secrets are never stored. Reference an environment variable by name in "headers[].env"`);
  return issues;
}

/** Normalised copy of an accepted input (only whitelisted fields, id filled in). */
export function normalizeInput(input) {
  const out = { id: input.id ?? slugify(input.name), name: String(input.name).trim(), transport: input.transport };
  if (input.transport === 'http') out.url = input.url.trim();
  if (input.transport === 'stdio') { out.command = input.command.trim(); out.args = input.args ?? []; }
  out.headers = (input.headers ?? []).map(h => ({ name: h.name, env: h.env, ...(h.prefix ? { prefix: h.prefix } : {}) }));
  out.toolMap = input.toolMap;
  return out;
}

function readFile(file) {
  if (!fs.existsSync(file)) return { version: 1, stacks: [] };
  let doc;
  try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new StoreError(`${path.basename(file)} is not valid JSON (${e.message})`); }
  if (!doc || !Array.isArray(doc.stacks)) throw new StoreError(`${path.basename(file)} has no "stacks" array`);
  return doc;
}

/** User stacks only (never presets), from the file. */
export function loadUserStacks({ file = STACKS_FILE } = {}) {
  return readFile(file).stacks.filter(s => s && s.builtin !== true && !PRESET_IDS.includes(s.id));
}

/** Presets (from code) first, then user stacks (from the file). */
export function loadStacks({ file = STACKS_FILE } = {}) {
  return [...getPresets(), ...loadUserStacks({ file })];
}

export function getStack(id, opts) {
  return loadStacks(opts).find(s => s.id === id) ?? null;
}

/** Write presets (from code) + the given user stacks. Refuses to write anything key-like. */
export function saveUserStacks(userStacks, { file = STACKS_FILE } = {}) {
  const secret = findSecret(userStacks);
  if (secret) throw new StoreError(`refusing to write ${secret.path}: it looks like a ${secret.kind}`);
  for (const s of userStacks) if (s.builtin === true || PRESET_IDS.includes(s.id)) throw new StoreError(`"${s.id}" is a preset and cannot be stored as a user stack`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, stacks: [...getPresets(), ...userStacks] }, null, 2) + '\n');
  fs.renameSync(tmp, file);
}
