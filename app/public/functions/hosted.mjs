// hosted.mjs — GET /receipts/<id> for hosted runs (committed receipts are static files and match first)
// and GET /hosted (the hosted runs index). Read-only: it fetches records from the job intake and renders them.
//
// A receipt address for a job that exists but has not finished shows the job's live status and refreshes
// itself until the receipt lands. "Not found" is only for an ID with neither a receipt nor an unfinished job.
import { renderHostedReceipt, renderHostedIndex, renderHostedNotFound, renderHostedPending, renderHostedEnded, IN_FLIGHT } from './render-hosted.js';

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

const getJson = async (p, fetchImpl) => {
  const r = await fetchImpl(`${API}${p}`, { signal: AbortSignal.timeout(10_000) });
  return { status: r.status, ok: r.ok, body: r.ok ? await r.json() : null };
};

export function createHostedHandler({ fetchImpl = globalThis.fetch } = {}) {
  return async function handler(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.statusCode = 405; res.setHeader('allow', 'GET, HEAD'); return res.end(); }
    const id = new URL(req.url, 'http://x').searchParams.get('id');
    try {
      if (!id) {
        const [rec, act] = await Promise.all([getJson('/receipts', fetchImpl).catch(() => null), getJson('/jobs', fetchImpl).catch(() => null)]);
        return html(res, 200, renderHostedIndex(rec?.body?.receipts ?? [], act?.body?.jobs ?? []));
      }
      if (!ID_RE.test(id)) return html(res, 404, renderHostedNotFound(id));
      const r = await getJson(`/receipts/${id}`, fetchImpl);
      if (r.ok) return html(res, 200, renderHostedReceipt(r.body, id));
      if (r.status !== 404) return html(res, 502, renderHostedNotFound(id));
      const j = await getJson(`/jobs/${id}`, fetchImpl);
      if (j.ok && j.body) {
        if (IN_FLIGHT.includes(j.body.status)) return html(res, 200, renderHostedPending(j.body, id));
        // ended without a receipt but with a stated reason (queue timeout, or the box died): say so
        if (!j.body.receiptId && typeof j.body.error === 'string' && j.body.error) return html(res, 200, renderHostedEnded(j.body, id));
        // a finished job whose receipt is filed under another id (edition runs file by the harness run id)
        if (j.body.receiptId && j.body.receiptId !== id && ID_RE.test(j.body.receiptId)) {
          res.statusCode = 302; res.setHeader('location', `/receipts/${j.body.receiptId}`); res.setHeader('cache-control', 'no-store'); return res.end();
        }
      }
      return html(res, 404, renderHostedNotFound(id));
    } catch {
      return html(res, 502, renderHostedNotFound(id ?? ''));
    }
  };
}

export default createHostedHandler();
