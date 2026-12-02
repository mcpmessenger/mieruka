/**
 * summarize.mjs — turn the resume-01 validation passes into one small committed file.
 *
 *   node harness/resume-01/summarize.mjs [--artifacts <dir>] [--out <file>]
 *
 * Reads harness/resume-01/artifacts/<run>/results.md (never committed: it holds raw traces) and
 * writes app/state/resume-01-summary.json: for every run directory, in order, the case, whether the
 * record marks the run invalid, and each criterion's verdict. Nothing is selected or dropped: a run
 * with no results.md or no scored table is listed as "not scored". The public site reads only this
 * file, so it never touches the artifacts.
 *
 * The `disclosures` block is kept across regeneration (it is edited by hand and cites its sources).
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(n); return i !== -1 ? process.argv[i + 1] : d; };
const ARTIFACTS = arg('--artifacts', path.join(HERE, 'artifacts'));
const OUT = arg('--out', path.join(HERE, '..', '..', 'app', 'state', 'resume-01-summary.json'));

const cell = s => s.trim();

export function parseResults(runId, markdown) {
  const lines = markdown.replace(/\r/g, '').split('\n');
  const find = prefix => lines.find(l => l.startsWith(prefix));
  const row = key => {
    const l = lines.find(x => x.startsWith(`| ${key} |`));
    return l ? cell(l.split('|')[2] ?? '') : null;
  };
  const caseText = row('Case');
  const kase = /^\(a\)/.test(caseText ?? '') ? 'a' : /^\(b\)/.test(caseText ?? '') ? 'b' : null;
  const invalidLine = lines.find(l => /INVALID/.test(l) && l.startsWith('**'));
  const criteria = lines
    .filter(l => /^\| [1-6] \|/.test(l))
    .map(l => {
      const c = l.split('|').map(cell);
      const verdictText = c[3] ?? '';
      return { n: Number(c[1]), criterion: c[2] ?? '', verdict: verdictText.split(/\s+/)[0].toUpperCase(), verdictText, detail: c[4] ?? '' };
    });
  return {
    runId,
    case: kase,
    caseText,
    model: row('Model (A, B, C)'),
    invalid: Boolean(invalidLine),
    invalidReason: invalidLine ? invalidLine.replace(/\*\*/g, '').trim() : null,
    scored: criteria.length > 0,
    criteria: criteria.map(({ n, criterion, verdict, verdictText, detail }) => ({
      n, criterion, verdict,
      // keep the explanatory detail only where a criterion did not pass or was only reported
      ...(verdict === 'PASS' ? {} : { verdictText, detail: detail.slice(0, 240) }),
    })),
  };
}

function main() {
  if (!fs.existsSync(ARTIFACTS)) throw new Error(`no artifacts directory at ${ARTIFACTS}`);
  const runs = fs.readdirSync(ARTIFACTS, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort().map(id => {
    const f = path.join(ARTIFACTS, id, 'results.md');
    return fs.existsSync(f) ? parseResults(id, fs.readFileSync(f, 'utf8')) : { runId: id, case: null, caseText: null, model: null, invalid: false, invalidReason: null, scored: false, criteria: [], note: 'no results.md recorded for this run' };
  });
  let disclosures = [];
  if (fs.existsSync(OUT)) { try { disclosures = JSON.parse(fs.readFileSync(OUT, 'utf8')).disclosures ?? []; } catch { /* regenerate */ } }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ version: 1, source: 'harness/resume-01/artifacts/*/results.md (uncommitted raw artifacts)', runs, disclosures }, null, 2) + '\n');
  console.log(`wrote ${OUT}: ${runs.length} runs, ${runs.filter(r => r.scored).length} scored, ${runs.filter(r => r.invalid).length} marked invalid, ${disclosures.length} disclosures kept`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
