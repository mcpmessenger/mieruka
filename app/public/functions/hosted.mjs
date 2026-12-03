// hosted.mjs — GET /receipts/<id> for hosted runs (committed receipts are static files and match first)
// and GET /hosted (the hosted runs index). Read-only: it fetches records from the job intake and renders them.
import { renderHostedReceipt, renderHostedIndex, renderHostedNotFound } from './render-hosted.js';

const API = (process.env.MIERUKA_API_URL || '').replace(/\/+$/, '');
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;
const SEC = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' };

function html(res, status, body) {
  res.statusCode = status;
  for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(body);
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; res.setHeader('allow', 'GET, HEAD'); return res.end(); }
  const id = new URL(req.url, 'http://x').searchParams.get('id');
  try {
    if (!id) {
      const r = await fetch(`${API}/receipts`, { signal: AbortSignal.timeout(10_000) });
      const j = r.ok ? await r.json() : { receipts: [] };
      return html(res, 200, renderHostedIndex(j.receipts ?? []));
    }
    if (!ID_RE.test(id)) return html(res, 404, renderHostedNotFound(id));
    const r = await fetch(`${API}/receipts/${id}`, { signal: AbortSignal.timeout(10_000) });
    if (r.status === 404) return html(res, 404, renderHostedNotFound(id));
    if (!r.ok) return html(res, 502, renderHostedNotFound(id));
    return html(res, 200, renderHostedReceipt(await r.json(), id));
  } catch {
    return html(res, 502, renderHostedNotFound(id ?? ''));
  }
}
