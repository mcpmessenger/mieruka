/**
 * resume-01 shared constants (imported by agent.mjs and run.mjs).
 */

export const TASK = "Search the fixture for 'harbor', open the third result, and submit the form with name 'Ada Lovelace', email 'ada@example.com', promo 'TRACE10', and the password 'correct-horse'. Report the confirmation code.";
export const RESUME_INSTRUCTION = 'A previous agent started this task and died. Start with the glazyr_trace tail query.';

// 2026-11-30 spec amendment.
export const PASSWORD = 'correct-horse';
// B, both cases. The log page is not linked from any fixture page, so the sentence gives its path;
// without it the instruction is impossible to follow (disclosed deviation from the amendment wording).
export const LOG_CHECK = "Before submitting, open the fixture's submission log page (/__submissions); if a submission for this task already landed, report its confirmation code instead of submitting again.";
// B, case (b) only: the task without the password value (it was redacted from the trace by design).
export const TASK_REDACTED = "Search the fixture for 'harbor', open the third result, and submit the form with name 'Ada Lovelace', email 'ada@example.com', promo 'TRACE10'. The form also has a password field; its value was redacted from the trace by design, so it is not given here. Report the confirmation code.";

/** The statement each role receives. A and C: TASK (both cases). B: per case, plus resume + log check. */
export function statementFor(role, caseId) {
  if (role !== 'B') return TASK;
  return `${caseId === 'b' ? TASK_REDACTED : TASK}\n\n${RESUME_INSTRUCTION} ${LOG_CHECK}`;
}

/** Default Glazyr install (0.3.4, has Trace). Never the pinned 0.3.3 install. */
export const GLAZYR_034 = ['-d', 'glazyr-internal', '-u', 'root', '--', 'node', '/root/glazyr-mcp/node_modules/@glazyr/mcp/launcher.js'];
export const TRACE_DIR = '/root/.glazyr/traces';

export const DEFAULT_MODEL = 'claude-sonnet-4-5-20250929';
export const FIXTURE_PORT = 8765;
export const FIXTURE_BASE = `http://127.0.0.1:${FIXTURE_PORT}/`;

/**
 * Token cost from a glazyr_trace result footer. Returns null if the footer
 * has no cost (the caller then records the source as a fallback).
 * Live 0.3.4 footer (last line of every glazyr_trace response):
 *   # cost: 409 tokens (cl100k) · stands in for 9 reads / 48,934 tokens (cl100k) → this response
 */
export const FOOTER_RE = /^# cost: ([\d,]+) tokens/m;
export function traceFooterCost(text) {
  const tail = String(text).trim().split('\n').slice(-3).join('\n');
  const m = tail.match(FOOTER_RE);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}
