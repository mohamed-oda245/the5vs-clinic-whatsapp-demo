/* the5vs voice relay (gated) — Cloudflare Worker that proxies the Gemini Live
   websocket so the key never reaches the browser, and so a stranger who finds
   this URL cannot spend the quota.

   Gate, in order:
     1. Origin must be one of ALLOWED_ORIGINS exactly.
     2. ?t=<unix seconds>&s=<hex hmac> — s = HMAC_SHA256(RELAY_SECRET, t),
        minted by our own Vercel function /api/ticket from the same secret,
        valid for 120 seconds.
     3. Per-IP session budget (in-memory, best effort inside one isolate).
   Every refusal is logged with the reason and the caller's IP.

   Secrets (Worker > Settings > Variables, type Secret):
     GEMINI_API_KEY   the Gemini key
     RELAY_SECRET     shared with the Vercel /api/ticket route
*/

const ALLOWED_ORIGINS = [
  'https://the5vs-clinic-app.vercel.app'
];
const TICKET_TTL = 120;          // seconds
const SESSIONS_PER_HOUR = 6;     // per IP

const hits = new Map();          // ip -> [timestamps]

function budgetOk(ip, now) {
  const arr = (hits.get(ip) || []).filter((t) => now - t < 3600);
  if (arr.length >= SESSIONS_PER_HOUR) { hits.set(ip, arr); return false; }
  arr.push(now); hits.set(ip, arr);
  return true;
}

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function ticketOk(secret, t, s) {
  if (!t || !s) return false;
  const ts = Number(t);
  if (!Number.isFinite(ts)) return false;
  const now = Math.floor(Date.now() / 1000);
  if (Math.abs(now - ts) > TICKET_TTL) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(ts))));
  if (sig.length !== String(s).length) return false;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ String(s).charCodeAt(i);
  return diff === 0;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const origin = request.headers.get('Origin') || '';

    if (url.pathname !== '/live') {
      return new Response('the5vs voice relay: connect a websocket to /live with a ticket', { status: 200 });
    }

    if (!env || !env.GEMINI_API_KEY || !env.RELAY_SECRET) {
      console.log('[refuse] not-configured ip=' + ip);
      return new Response('relay is not configured', { status: 501 });
    }

    if (ALLOWED_ORIGINS.indexOf(origin) === -1) {
      console.log('[refuse] origin ip=' + ip + ' origin=' + origin);
      return new Response('origin not allowed', { status: 403 });
    }

    if (!(await ticketOk(env.RELAY_SECRET, url.searchParams.get('t'), url.searchParams.get('s')))) {
      console.log('[refuse] ticket ip=' + ip + ' origin=' + origin);
      return new Response('ticket missing, stale or invalid', { status: 403 });
    }

    if (!budgetOk(ip, Math.floor(Date.now() / 1000))) {
      console.log('[refuse] budget ip=' + ip);
      return new Response('too many sessions from this address this hour', { status: 429 });
    }

    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('expected a websocket upgrade', { status: 426 });
    }

    const upstream = 'https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' +
      encodeURIComponent(env.GEMINI_API_KEY);

    console.log('[allow] ip=' + ip);
    return fetch(new Request(upstream, { headers: request.headers }));
  }
};
