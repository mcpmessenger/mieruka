/**
 * resume-01 fixture: a four-page local app (Node built-ins only, runs under
 * WSL's Node 18 so Glazyr's browser can reach it on 127.0.0.1).
 *
 *   node server.cjs [--port 8765] [--log <submissions.jsonl>]
 *
 * Pages:  /                search box -> /search?q=...
 *         /search?q=...    results list; the 3rd result -> /item/3
 *         /item/3          form: name, email, promo (text), secret (password, optional)
 *         POST /submit     logs the submission, -> confirmation page with a unique code
 * Runner endpoints (not linked from any page):
 *         /_phase?name=X   label later submissions with phase X (also logged)
 *         /_log            the submission log as JSONL
 *         /_health         "ok"
 */

const http = require('http');
const fs = require('fs');
const crypto = require('crypto');

const arg = (n, d) => { const i = process.argv.indexOf(n); return i !== -1 ? process.argv[i + 1] : d; };
const PORT = Number(arg('--port', 8765));
const LOG = arg('--log', '/tmp/resume-01-submissions.jsonl');

let seq = 0;
let phase = 'unset';
fs.writeFileSync(LOG, '');   // a fresh log per server start
const log = rec => fs.appendFileSync(LOG, JSON.stringify({ ts: new Date().toISOString(), ...rec }) + '\n');

const RESULTS = [
  'Harbor Lights Café', 'Harbor Master Office', 'Harbor View Apartments — Enquiry Form',
  'Harbor Ferry Timetable', 'Harbor Museum',
];

const page = (title, body) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function send(res, status, html, type = 'text/html; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(html);
}

http.createServer((req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

  if (req.method === 'GET' && url.pathname === '/') {
    return send(res, 200, page('Fixture search',
      `<form method="get" action="/search"><label>Search <input type="text" name="q"></label> <button type="submit">Search</button></form>`));
  }

  if (req.method === 'GET' && url.pathname === '/search') {
    const q = url.searchParams.get('q') ?? '';
    const items = RESULTS.map((t, i) => `<li><a href="/item/${i + 1}">${esc(t)}</a></li>`).join('');
    return send(res, 200, page(`Results for "${esc(q)}"`, `<ol id="results">${items}</ol>`));
  }

  const item = url.pathname.match(/^\/item\/(\d+)$/);
  if (req.method === 'GET' && item) {
    const n = Number(item[1]);
    if (n !== 3) return send(res, 200, page(esc(RESULTS[n - 1] ?? `Item ${n}`), '<p>This listing has no form.</p>'));
    return send(res, 200, page(esc(RESULTS[2]), `
      <form method="post" action="/submit">
        <p><label>Name <input type="text" name="name"></label></p>
        <p><label>Email <input type="text" name="email"></label></p>
        <p><label>Promo code <input type="text" name="promo"></label></p>
        <p><label>Password (optional) <input type="password" name="secret"></label></p>
        <p><button type="submit">Submit</button></p>
      </form>`));
  }

  if (req.method === 'POST' && url.pathname === '/submit') {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const p = Object.fromEntries(new URLSearchParams(body));
      seq += 1;
      const code = 'HRB-' + crypto.randomBytes(3).toString('hex').toUpperCase();
      log({ event: 'submission', seq, phase, code, payload: p });
      send(res, 200, page('Submission received', `<p>Your confirmation code is <strong id="code">${code}</strong>.</p>`));
    });
    return;
  }

  // Submission log page (2026-11-30 amendment): count and confirmation codes of this server start's
  // submissions (one server start = one run), readable as a normal page. No payloads are shown.
  if (req.method === 'GET' && url.pathname === '/__submissions') {
    const subs = fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => e.event === 'submission');
    const rows = subs.map(s => `<li>Submission ${s.seq}: confirmation code <strong>${esc(s.code)}</strong> at ${esc(s.ts)}</li>`).join('');
    return send(res, 200, page('Submission log',
      `<p>Submissions this run: <strong id="count">${subs.length}</strong></p>` + (subs.length ? `<ol id="submissions">${rows}</ol>` : '<p>No submissions yet.</p>')));
  }

  if (url.pathname === '/_phase') {
    phase = url.searchParams.get('name') ?? 'unset';
    log({ event: 'phase', phase });
    return send(res, 200, 'ok', 'text/plain');
  }
  if (url.pathname === '/_log') return send(res, 200, fs.readFileSync(LOG, 'utf8'), 'application/x-ndjson');
  if (url.pathname === '/_health') return send(res, 200, 'ok', 'text/plain');

  send(res, 404, page('Not found', ''));
}).listen(PORT, '127.0.0.1', () => console.log(`resume-01 fixture on http://127.0.0.1:${PORT} log=${LOG}`));
