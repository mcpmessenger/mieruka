/**
 * build-script.js — pure helpers for infra/build-image.mjs (kept separate so they are unit-tested).
 */

/** Fill the build script's assignment lines. Every placeholder must be filled; comments are left alone. */
export function fillBuildScript(template, { archiveUrl, gitCommit }) {
  const fill = (text, name, value) => {
    if (/['\n\r]/.test(value)) throw new Error(`${name} must not contain quotes or newlines`);
    const re = new RegExp(`^${name}='__${name}__'$`, 'm');
    if (!re.test(text)) throw new Error(`the build script has no line ${name}='__${name}__'`);
    return text.replace(re, () => `${name}='${value}'`);
  };
  let out = fill(template, 'ARCHIVE_URL', archiveUrl);
  out = fill(out, 'GIT_COMMIT', gitCommit);
  if (/^[A-Z_]+='__[A-Z_]+__'$/m.test(out)) throw new Error('an assignment placeholder was left unfilled');
  return out;
}

/** The console text from `aws ec2 get-console-output` (the CLI returns it decoded; decode only if it is not). */
export function consoleText(output) {
  const o = String(output ?? '');
  if (o.includes('\n') || o.includes('MIERUKA')) return o;
  return /^[A-Za-z0-9+/=]+$/.test(o) ? Buffer.from(o, 'base64').toString('utf8') : o;
}

/** The manifest from MIERUKA-BUILD-MANIFEST-PART lines, or null if absent or incomplete (never a guess). */
export function manifestFromConsole(text) {
  const parts = [...String(text).matchAll(/MIERUKA-BUILD-MANIFEST-PART (\d+) ([A-Za-z0-9+/=]+)/g)].map(m => [Number(m[1]), m[2]]);
  if (!parts.length) return null;
  parts.sort((a, b) => a[0] - b[0]);
  if (parts.some(([n], i) => n !== i + 1)) return null;           // a missing chunk
  try { return JSON.parse(Buffer.from(parts.map(p => p[1]).join(''), 'base64').toString('utf8')); } catch { return null; }
}

/** The build result in console text: 'ok', 'failed' or null (still running), plus the steps seen. */
export function buildStatus(text) {
  const steps = [...text.matchAll(/MIERUKA-BUILD-STEP ([^\r\n]+)/g)].map(m => m[1]);
  const failed = text.match(/MIERUKA-BUILD-FAILED[^\r\n]*/);
  if (failed) return { result: 'failed', steps, line: failed[0] };
  if (/MIERUKA-BUILD-OK/.test(text)) return { result: 'ok', steps };
  return { result: null, steps };
}