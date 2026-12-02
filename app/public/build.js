/**
 * build.js — the public build: committed state in, static files out.
 *
 *   node app/public/build.js [--state <dir>] [--out <dir>]      (default out: public-dist)
 *
 * Output is plain HTML and CSS. There is no server code, no script and no API in it, so there is
 * nothing in the build that can start a run, register a stack or accept a key. The build reads the
 * state files and never writes to them.
 *
 * Pages: /  /dashboard  /receipts  /receipts/<id>  and a 404 page.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadPublicData } from './data.js';
import { renderHome, renderDashboard, renderReceiptsIndex, renderReceipt, renderNotFound, PUBLIC_CSS } from './render.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
export const DEFAULT_STATE_DIR = path.join(ROOT, 'app', 'state');
export const DEFAULT_OUT_DIR = path.join(ROOT, 'public-dist');
const STYLE_FILE = path.join(ROOT, 'app', 'dashboard', 'style.css');
const PACKAGE_FILE = path.join(ROOT, 'package.json');

const inside = (parent, child) => {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

/**
 * @returns {{ files: string[], data: ReturnType<typeof loadPublicData> }}
 */
export function build({ stateDir = DEFAULT_STATE_DIR, outDir = DEFAULT_OUT_DIR, packageFile = PACKAGE_FILE, styleFile = STYLE_FILE } = {}) {
  if (inside(stateDir, outDir)) throw new Error(`refusing to build into ${outDir}: it is inside the state directory ${stateDir}`);
  if (fs.existsSync(outDir)) {
    const entries = fs.readdirSync(outDir);
    if (entries.length && path.basename(path.resolve(outDir)) !== 'public-dist') {
      throw new Error(`refusing to build into ${outDir}: it is not empty and not named public-dist`);
    }
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  const data = loadPublicData({ stateDir, packageFile });
  const files = [];
  const write = (rel, text) => {
    const target = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
    files.push(rel.split(path.sep).join('/'));
  };
  write('index.html', renderHome(data));
  write('dashboard.html', renderDashboard(data));
  write('receipts.html', renderReceiptsIndex(data));
  for (const r of data.receipts) write(path.join('receipts', `${r.id}.html`), renderReceipt(data, r));
  write('404.html', renderNotFound(data));
  write('style.css', fs.readFileSync(styleFile, 'utf8'));
  write('public.css', PUBLIC_CSS);
  return { files, data };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
  const { files, data } = build({ stateDir: path.resolve(arg('--state', DEFAULT_STATE_DIR)), outDir: path.resolve(arg('--out', DEFAULT_OUT_DIR)) });
  console.log(`public build: ${files.length} files, ${data.receipts.length} receipts -> ${arg('--out', DEFAULT_OUT_DIR)}`);
  for (const t of data.totals) console.log(`  ${t.label}: ${t.tokens.toLocaleString('en-US')} tokens over ${t.runs} runs`);
}
