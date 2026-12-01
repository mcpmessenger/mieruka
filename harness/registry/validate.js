/**
 * validate.js — registration validation against the server's real tool list.
 *
 * Checks, in order: the toolMap is well-formed; the endpoint is allowed; the server
 * connects; every canonical verb maps to a tool the server offers; the template
 * supplies each of that tool's required arguments. Failures name the verb, tool
 * and argument. Arguments the tool does not declare are warnings, not failures
 * (some servers accept and ignore extras).
 */

import { connectStack } from './connect.js';
import { toolMapIssues, VERBS } from './verbs.js';
import { assertUrlAllowed } from './security.js';

/**
 * @returns {Promise<{ ok: true, tools: string[], warnings: string[], note?: string } | { ok: false, warnings: string[], error: { code: string, message: string, verb?: string, tool?: string, argument?: string, issues?: object[] } }>}
 */
export async function validateStack(stack, { connect = connectStack, connectOpts = {}, lookup } = {}) {
  const warnings = [];
  const fail = (code, message, extra = {}) => ({ ok: false, warnings, error: { code, message, ...extra } });

  if (stack.transport === 'builtin') return { ok: true, tools: [], warnings, note: 'built-in driver (not an MCP server): runs on the legacy engine' };

  const issues = toolMapIssues(stack.toolMap);
  if (issues.length) return fail(issues[0].code, issues[0].message, { ...(issues[0].verb ? { verb: issues[0].verb } : {}), issues });

  if (stack.transport === 'http') {
    try { await assertUrlAllowed(stack.url, { lookup }); } catch (e) { return fail(e.code ?? 'blocked', e.message); }
  }

  let client;
  try { client = await connect(stack, { ...connectOpts, lookup }); } catch (e) { return fail(e.code ?? 'connect-failed', e.message); }

  try {
    let tools;
    try { tools = await client.listTools(); } catch (e) { return fail('list-tools-failed', `connected, but listing the server's tools failed: ${e.message}`); }
    const byName = new Map(tools.map(t => [t.name, t]));
    const offered = [...byName.keys()];

    for (const verb of VERBS) {
      const m = stack.toolMap[verb];
      if (m.from === 'read') continue;                                     // extract served by read output
      const tool = byName.get(m.tool);
      if (!tool) {
        return fail('tool-not-found', `verb "${verb}" maps to tool "${m.tool}", which the server does not offer (it offers: ${offered.slice(0, 25).join(', ') || 'no tools'}${offered.length > 25 ? ', ...' : ''})`, { verb, tool: m.tool });
      }
      const given = new Set(Object.keys(m.args ?? {}));
      for (const req of tool.inputSchema?.required ?? []) {
        if (!given.has(req)) return fail('missing-required-argument', `verb "${verb}" maps to tool "${m.tool}", which requires argument "${req}", but the template does not supply it`, { verb, tool: m.tool, argument: req });
      }
      const declared = tool.inputSchema?.properties ? new Set(Object.keys(tool.inputSchema.properties)) : null;
      if (declared) for (const k of given) if (!declared.has(k)) warnings.push(`verb "${verb}": argument "${k}" is not declared by tool "${m.tool}" (sent anyway)`);
    }
    return { ok: true, tools: offered, warnings };
  } finally {
    await client.close();
  }
}
