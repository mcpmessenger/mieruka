/**
 * providers.js — one model call, normalised, for the hosted task agent.
 *
 * Fixed default model per provider in this phase (named on every receipt). The visitor's key is a
 * parameter of each call, held by the caller in memory; it is never logged, stored or returned, and
 * any error text is passed through redact() before it leaves this module.
 */
export const DEFAULT_MODELS = { anthropic: 'claude-sonnet-5-5', openai: 'gpt-4.1-mini' };
export const MODEL_API_HOSTS = { anthropic: 'api.anthropic.com', openai: 'api.openai.com' };
export const PROVIDERS = Object.keys(DEFAULT_MODELS);

/** Remove every occurrence of the key (and any 12+ character slice of it) from a string. */
export function redact(text, key) {
  let s = String(text ?? '');
  if (!key) return s;
  s = s.split(key).join('[redacted]');
  for (let i = 0; i + 12 <= key.length; i += 6) s = s.split(key.slice(i, i + 12)).join('[redacted]');
  return s;
}

/** A provider key's shape, checked at intake (no network). */
export function keyShapeProblem(provider, key) {
  if (!PROVIDERS.includes(provider)) return `provider must be one of ${PROVIDERS.join(', ')}`;
  if (typeof key !== 'string' || key.length < 20 || key.length > 400 || /\s/.test(key)) return 'the API key is missing or malformed';
  if (provider === 'anthropic' && !key.startsWith('sk-ant-')) return 'an Anthropic key starts with sk-ant-';
  if (provider === 'openai' && !key.startsWith('sk-')) return 'an OpenAI key starts with sk-';
  return null;
}

/**
 * @param {{ provider: string, model: string, apiKey: string, system: string, messages: object[], tools: object[], maxTokens?: number, fetchImpl?: Function }} p
 *   messages / tools use the neutral shape below; tool results are { role:'tool', id, content }.
 * @returns {Promise<{ text: string, toolCalls: { id: string, name: string, input: object }[], usage: { input: number, output: number }, stop: string, assistant: object }>}
 */
export async function callModel({ provider, model, apiKey, system, messages, tools, maxTokens = 1024, fetchImpl = fetch }) {
  if (provider === 'anthropic') return callAnthropic({ model, apiKey, system, messages, tools, maxTokens, fetchImpl });
  if (provider === 'openai') return callOpenAI({ model, apiKey, system, messages, tools, maxTokens, fetchImpl });
  throw new Error(`unknown provider ${provider}`);
}

async function post(fetchImpl, url, headers, body, apiKey) {
  let r;
  try { r = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(120_000) }); }
  catch (e) { throw new Error(redact(`model API unreachable: ${e.message}`, apiKey)); }
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = null; }
  if (!r.ok) {
    const msg = json?.error?.message ?? text.slice(0, 300);
    throw Object.assign(new Error(redact(`model API error ${r.status}: ${msg}`, apiKey)), { status: r.status });
  }
  return json;
}

// ── Anthropic Messages API ──────────────────────────────────────────────────
async function callAnthropic({ model, apiKey, system, messages, tools, maxTokens, fetchImpl }) {
  const toAnthropic = m => {
    if (m.role === 'tool') return { role: 'user', content: [{ type: 'tool_result', tool_use_id: m.id, content: m.content, ...(m.isError ? { is_error: true } : {}) }] };
    if (m.role === 'assistant') return m.raw;
    return { role: 'user', content: m.content };
  };
  // consecutive tool results must be one user turn
  const out = [];
  for (const m of messages.map(toAnthropic)) {
    const last = out[out.length - 1];
    if (last && last.role === 'user' && Array.isArray(last.content) && Array.isArray(m.content) && m.content[0]?.type === 'tool_result' && last.content[0]?.type === 'tool_result') last.content.push(...m.content);
    else out.push(m);
  }
  const j = await post(fetchImpl, 'https://api.anthropic.com/v1/messages', { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, {
    model, max_tokens: maxTokens, system,   // no temperature: current models reject it
    tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.parameters })),
    messages: out,
  }, apiKey);
  const text = (j.content ?? []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  const toolCalls = (j.content ?? []).filter(b => b.type === 'tool_use').map(b => ({ id: b.id, name: b.name, input: b.input ?? {} }));
  return { text, toolCalls, usage: { input: j.usage?.input_tokens ?? 0, output: j.usage?.output_tokens ?? 0 }, stop: j.stop_reason ?? 'unknown', assistant: { role: 'assistant', raw: { role: 'assistant', content: j.content ?? [] } } };
}

// ── OpenAI Chat Completions API ─────────────────────────────────────────────
async function callOpenAI({ model, apiKey, system, messages, tools, maxTokens, fetchImpl }) {
  const msgs = [{ role: 'system', content: system }, ...messages.map(m => {
    if (m.role === 'tool') return { role: 'tool', tool_call_id: m.id, content: m.content };
    if (m.role === 'assistant') return m.raw;
    return { role: 'user', content: m.content };
  })];
  const j = await post(fetchImpl, 'https://api.openai.com/v1/chat/completions', { authorization: `Bearer ${apiKey}` }, {
    model, max_tokens: maxTokens, messages: msgs,
    tools: tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } })),
  }, apiKey);
  const msg = j.choices?.[0]?.message ?? {};
  const toolCalls = (msg.tool_calls ?? []).map(c => { let input = {}; try { input = JSON.parse(c.function?.arguments || '{}'); } catch { /* bad JSON from the model */ } return { id: c.id, name: c.function?.name, input }; });
  return { text: msg.content ?? '', toolCalls, usage: { input: j.usage?.prompt_tokens ?? 0, output: j.usage?.completion_tokens ?? 0 }, stop: j.choices?.[0]?.finish_reason ?? 'unknown', assistant: { role: 'assistant', raw: { role: 'assistant', content: msg.content ?? null, ...(msg.tool_calls ? { tool_calls: msg.tool_calls } : {}) } } };
}
