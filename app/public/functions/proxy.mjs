// proxy.mjs — the site's only write path: POST /api/jobs (and GET /api/jobs/<id> for status), forwarded
// to the job intake with the proxy secret and the visitor's IP. The request body (which carries the
// visitor's key) is forwarded as is and never logged or stored here.
const API = (process.env.MIERUKA_API_URL || '').replace(/\/+$/, '');
const SECRET = process.env.MIERUKA_PROXY_SECRET || '';
const MAX_BODY = 32 * 1024;
const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

function send(res, status, obj) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > MAX_BODY) { reject(Object.assign(new Error('too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export default async function handler(req, res) {
  if (!API || !SECRET) return send(res, 503, { error: 'hosted runs are not configured' });
  const url = new URL(req.url, 'http://x');
  const id = url.searchParams.get('id');
  const clientIp = String(req.headers['x-real-ip'] || req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const headers = { 'content-type': 'application/json', 'x-mieruka-proxy': SECRET, 'x-mieruka-client-ip': clientIp };
  // an operator launch carries its token; the intake checks it against its stored hash (the site never does)
  if (typeof req.headers['x-mieruka-operator'] === 'string') headers['x-mieruka-operator'] = req.headers['x-mieruka-operator'];
  try {
    if (req.method === 'POST' && !id) {
      const body = await readBody(req);
      const r = await fetch(`${API}/jobs`, { method: 'POST', headers, body, signal: AbortSignal.timeout(25_000) });
      return send(res, r.status, await r.json().catch(() => ({ error: 'bad response from the intake' })));
    }
    // the models each provider offers (the intake's list, the same one it validates jobs against)
    if ((req.method === 'GET' || req.method === 'HEAD') && !id && url.searchParams.get('models') === '1') {
      const r = await fetch(`${API}/models`, { headers, signal: AbortSignal.timeout(10_000) });
      return send(res, r.status, await r.json().catch(() => ({ error: 'bad response from the intake' })));
    }
    // the visitor's own runs-left count: the intake reads the same counter the daily cap enforces
    if ((req.method === 'GET' || req.method === 'HEAD') && !id && url.searchParams.get('quota') === '1') {
      const r = await fetch(`${API}/quota`, { headers, signal: AbortSignal.timeout(10_000) });
      return send(res, r.status, await r.json().catch(() => ({ error: 'bad response from the intake' })));
    }
    if ((req.method === 'GET' || req.method === 'HEAD') && id && ID_RE.test(id)) {
      const r = await fetch(`${API}/jobs/${id}`, { headers, signal: AbortSignal.timeout(10_000) });
      return send(res, r.status, await r.json().catch(() => ({ error: 'bad response from the intake' })));
    }
    res.setHeader('allow', 'POST');
    return send(res, 405, { error: 'method not allowed' });
  } catch (e) {
    return send(res, e.status ?? 502, { error: e.status === 413 ? 'request too large' : 'the intake is unreachable' });
  }
}
