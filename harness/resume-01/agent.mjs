/**
 * resume-01 agent: one LLM agent process driving the browser only through the
 * Glazyr 0.3.4 MCP tools (Anthropic Messages API tool-use loop).
 *
 *   node agent.mjs --role A|B|C --log <tools.jsonl> --out <result.json>
 *                  [--model claude-sonnet-4-5-20250929] [--base http://127.0.0.1:8765/]
 *
 * Every tool call is appended to --log synchronously, right after the response
 * arrives and before the model sees it, so the log survives a SIGKILL.
 *
 * Token counting (Mieruka method): tokensOut = Glazyr's tokens_this_read; for
 * glazyr_trace, the cost printed in the result footer; tokensIn = tiktoken on
 * the tool name + arguments. LLM API usage is recorded separately, for reference.
 */

import { appendFileSync, writeFileSync } from 'fs';
import { createMcpClient } from '../adapters/mcp-client.js';
import { countTokens, extractMcpUsage, extractResponseText, freeEncoder } from '../counter.js';
import { TASK, RESUME_INSTRUCTION, GLAZYR_034, DEFAULT_MODEL, FIXTURE_BASE, traceFooterCost } from './task.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i !== -1 ? process.argv[i + 1] : d; };
const ROLE  = arg('--role');
const LOG   = arg('--log');
const OUT   = arg('--out');
const MODEL = arg('--model', DEFAULT_MODEL);
const BASE  = arg('--base', FIXTURE_BASE);
const MAX_TURNS = 40;
const PACE_MS = Number(arg('--pace-ms', 1500));

const SYSTEM = `You control a web browser only through the provided Glazyr tools. The fixture web app is at ${BASE}`;

function costOf(tool, response, text) {
  if (tool === 'glazyr_trace') {
    const c = traceFooterCost(text);
    if (c !== null) return { tokensOut: c, source: 'trace-footer' };
  }
  const u = extractMcpUsage(response);
  if (u.source === 'glazyr') return { tokensOut: u.tokensOut, source: 'tokens_this_read' };
  return { tokensOut: countTokens(text), source: 'tiktoken-fallback' };
}

async function anthropic(body) {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
    });
    if (r.ok) return r.json();
    if ((r.status === 429 || r.status >= 500) && attempt < 4) { await new Promise(s => setTimeout(s, 2000 * attempt)); continue; }
    throw new Error(`Anthropic API ${r.status}: ${(await r.text()).slice(0, 300)}`);
  }
}

async function main() {
  if (!ROLE || !LOG || !OUT) throw new Error('usage: agent.mjs --role A|B|C --log <file> --out <file>');
  writeFileSync(LOG, '');
  const log = rec => appendFileSync(LOG, JSON.stringify({ t: Date.now(), role: ROLE, ...rec }) + '\n');
  log({ event: 'start', pid: process.pid, model: MODEL });

  const client = await createMcpClient({ command: 'wsl.exe', args: GLAZYR_034 });
  const mcpTools = await client.listTools();
  if (!mcpTools.some(t => t.name === 'glazyr_trace')) throw new Error('glazyr_trace not served: not Glazyr 0.3.4');
  const tools = mcpTools.map(t => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));

  const userText = ROLE === 'B' ? `${TASK}\n\n${RESUME_INSTRUCTION}` : TASK;
  const messages = [{ role: 'user', content: userText }];
  const totals = { tokensIn: 0, tokensOut: 0, llmInput: 0, llmOutput: 0, toolCalls: 0 };
  let seq = 0, finalText = '', stop = null;

  for (let turn = 1; turn <= MAX_TURNS; turn++) {
    const resp = await anthropic({ model: MODEL, max_tokens: 1024, temperature: 0, system: SYSTEM, tools, messages });
    totals.llmInput += resp.usage?.input_tokens ?? 0;
    totals.llmOutput += resp.usage?.output_tokens ?? 0;
    messages.push({ role: 'assistant', content: resp.content });
    const text = resp.content.filter(b => b.type === 'text').map(b => b.text).join('\n');
    log({ event: 'llm', turn, stop: resp.stop_reason, usage: resp.usage, text });
    if (resp.stop_reason !== 'tool_use') { finalText = text; stop = resp.stop_reason; break; }

    const results = [];
    for (const b of resp.content.filter(x => x.type === 'tool_use')) {
      seq += 1;
      log({ event: 'tool_call', seq, tool: b.name, args: b.input });
      const t0 = Date.now();
      let response, isError = false;
      try { response = await client.callTool(b.name, b.input); isError = response?.isError === true; }
      catch (e) { response = { content: [{ type: 'text', text: `tool error: ${e.message}` }] }; isError = true; }
      const out = extractResponseText(response);
      const tokensIn = countTokens(b.name + ' ' + JSON.stringify(b.input));
      const { tokensOut, source } = costOf(b.name, response, out);
      totals.tokensIn += tokensIn; totals.tokensOut += tokensOut; totals.toolCalls += 1;
      log({ event: 'tool_result', seq, tool: b.name, args: b.input, ms: Date.now() - t0, isError, tokensIn, tokensOut, costSource: source, text: out });
      results.push({ type: 'tool_result', tool_use_id: b.id, content: out || '(empty)', is_error: isError });
      // Pacing (all roles, latency only): lets the runner's trace watcher see an
      // outcome before the next tool call in the same turn is sent.
      await new Promise(r => setTimeout(r, PACE_MS));
    }
    messages.push({ role: 'user', content: results });
  }

  const result = { role: ROLE, model: MODEL, finalText, stop: stop ?? 'max_turns', totals: { ...totals, tokensTotal: totals.tokensIn + totals.tokensOut } };
  writeFileSync(OUT, JSON.stringify(result, null, 2));
  log({ event: 'end', ...result });
  await client.close().catch(() => {});
  freeEncoder();
}

main().catch(e => { try { appendFileSync(LOG, JSON.stringify({ t: Date.now(), role: ROLE, event: 'error', message: e.message }) + '\n'); } catch {} console.error(e); process.exit(1); });
