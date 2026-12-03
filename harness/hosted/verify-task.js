/**
 * verify-task.js — the independent verifier for visitor tasks.
 *
 * After the agent stops, the harness itself takes a fresh read of the final page through the same
 * stack (this read is recorded as verification, not counted in the run's served tokens), and this
 * deterministic check compares it with the visitor's expected end-state:
 *   expected.text  must appear in the final page text (case-insensitive, whitespace collapsed)
 *   expected.url   the final URL must equal it, or start with it (query and fragment ignored when
 *                  the expectation has none)
 * Both may be given; then both must hold. The agent's claim is never an input.
 */

// Stacks quote page text in their reads (Playwright's YAML and the AX tree's JSON strings escape " and \),
// so the comparison undoes those escapes first: the verdict is about the page, not a stack's quoting.
const unescape = s => String(s ?? '').replace(/\\(["\\/])/g, '$1').replace(/\\[nt]/g, ' ');
const norm = s => unescape(s).replace(/\s+/g, ' ').trim().toLowerCase();

/** The page URL a stack prints at the top of its read. */
export function urlFromRead(text) {
  const t = String(text ?? '');
  const m = t.match(/^# url: (\S+)/m) || t.match(/^- Page URL: (\S+)/m) || t.match(/Page URL: (\S+)/);
  return m ? m[1] : null;
}

function urlMatches(actual, expected) {
  if (!actual) return false;
  let a, e;
  try { a = new URL(actual); e = new URL(expected); } catch { return actual === expected; }
  if (a.protocol !== e.protocol || a.host !== e.host) return false;
  const strip = p => p.replace(/\/+$/, '') || '/';
  if (!e.search && !e.hash) return strip(a.pathname) === strip(e.pathname) || strip(a.pathname).startsWith(strip(e.pathname) + '/') || strip(e.pathname) === '/' && a.pathname === '/';
  return a.href.startsWith(e.href);
}

/**
 * @param {{ finalRead: string, expected: { text?: string, url?: string } }} p
 * @returns {{ verdict: 'PASS'|'FAIL', reason: string, evidence: object }}
 */
export function verifyEndState({ finalRead, expected }) {
  const finalUrl = urlFromRead(finalRead);
  const checks = [];
  if (expected?.text) {
    const hay = norm(finalRead), needle = norm(expected.text);
    const i = needle ? hay.indexOf(needle) : -1;
    checks.push({ kind: 'text', expected: expected.text, found: i >= 0, excerpt: i >= 0 ? hay.slice(Math.max(0, i - 80), i + needle.length + 80) : null });
  }
  if (expected?.url) checks.push({ kind: 'url', expected: expected.url, actual: finalUrl, found: urlMatches(finalUrl, expected.url) });
  if (!checks.length) return { verdict: 'FAIL', reason: 'no expected end-state was given', evidence: { finalUrl, checks } };
  const ok = checks.every(c => c.found);
  const reason = ok ? 'the final page shows the expected end-state'
    : checks.filter(c => !c.found).map(c => c.kind === 'text' ? `the final page does not contain "${c.expected}"` : `the final URL is ${c.actual ?? 'unknown'}, expected ${c.expected}`).join('; ');
  return { verdict: ok ? 'PASS' : 'FAIL', reason, evidence: { finalUrl, checks, finalReadChars: String(finalRead ?? '').length } };
}
