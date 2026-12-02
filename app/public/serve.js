/**
 * serve.js — a read-only static server for the public build, for local preview and for tests.
 *
 *   node app/public/serve.js [--dir public-dist] [--port 3100]
 *
 * It behaves like the static host: clean URLs (/dashboard serves dashboard.html), GET and HEAD
 * only (anything else is 405), unknown paths are 404. It serves files from one directory and has
 * no other routes, so there is no run, registration or key endpoint to call.
 */
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8' };

function resolveFile(dir, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return null; }
  if (rel.includes('\0') || rel.split('/').includes('..')) return null;
  const clean = rel.replace(/^\/+/, '').replace(/\/+$/, '');
  const candidates = clean === '' ? ['index.html'] : [clean, `${clean}.html`, path.join(clean, 'index.html')];
  for (const c of candidates) {
    const full = path.join(dir, c);
    if (path.relative(dir, full).startsWith('..')) return null;
    if (TYPES[path.extname(full)] && fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  }
  return null;
}

export function createPublicServer({ dir }) {
  const root = path.resolve(dir);
  return http.createServer((req, res) => {
    const headers = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...headers, Allow: 'GET, HEAD', 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('Method Not Allowed');
    }
    const { pathname } = new URL(req.url, 'http://localhost');
    const file = resolveFile(root, pathname);
    const notFound = path.join(root, '404.html');
    const target = file ?? (fs.existsSync(notFound) ? notFound : null);
    const status = file ? 200 : 404;
    if (!target) { res.writeHead(404, { ...headers, 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Not Found'); }
    const body = fs.readFileSync(target);
    res.writeHead(status, { ...headers, 'Content-Type': TYPES[path.extname(target)], 'Content-Length': body.length });
    res.end(req.method === 'HEAD' ? undefined : body);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : d; };
  const dir = path.resolve(arg('--dir', 'public-dist'));
  const port = Number(arg('--port', 3100));
  createPublicServer({ dir }).listen(port, '127.0.0.1', () => console.log(`Mieruka public build (read-only) on http://127.0.0.1:${port}/ from ${dir}`));
}
