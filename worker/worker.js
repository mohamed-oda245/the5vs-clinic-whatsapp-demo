/* the5vs voice relay - Cloudflare Worker.
   One origin does three jobs, so the gate has no server-to-server hop:
     1. serves the clinic demo page at /negm/ (proxied from the repo's main branch,
        so what you see is what the repo says)
     2. mints a single-use pass at /api/ticket, same origin as the page
     3. gates and proxies the Gemini Live websocket at /live, so the key never
        reaches the browser and a stranger who finds this URL cannot spend quota.

   Budget model: one pass, one session. A pass is unique per page load and dies
   after TICKET_TTL_S seconds, so ten people behind one clinic NAT each carry
   their own pass and never collide. Minting is capped per IP to stop bulk.
   Passes minted by the Vercel origin (the older pages) still verify through
   /api/ticket/verify and keep the old per-IP budget, because those passes carry
   no per-user uniqueness: they are HMAC(epoch second) only. */

const ALLOWED_ORIGINS = [
  'https://the5vs-clinic-app.vercel.app',
  'https://throbbing-wind-e6f8.mohamed-sayedoda.workers.dev',
];
const VERIFY_URL = 'https://the5vs-clinic-app.vercel.app/api/ticket/verify';
const PAGE_URL = 'https://raw.githubusercontent.com/mohamed-oda245/the5vs-clinic-whatsapp-demo/main/negm/index.html';
const TICKET_TTL_S = 180;
const MINTS_PER_IP_HOUR = 60;
const OWN_SESSIONS_PER_IP_HOUR = 12;
const MAX_SESSION_S = 300;
const LEGACY_SESSIONS_PER_IP_HOUR = 30;

const mints = new Map();
const usedPasses = new Map();
const legacyHits = new Map();
const ownHits = new Map();

function under(map, key, cap, now) {
  const arr = (map.get(key) || []).filter(function (t) { return now - t < 3600; });
  if (arr.length >= cap) { map.set(key, arr); return false; }
  arr.push(now); map.set(key, arr);
  return true;
}

function hex(buf) {
  const b = new Uint8Array(buf); let s = '';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s;
}

async function sign(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function page() {
  try {
    const r = await fetch(PAGE_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!r.ok) return new Response('page unavailable: ' + r.status, { status: 502 });
    return new Response(r.body, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    });
  } catch (e) {
    return new Response('page unavailable', { status: 502 });
  }
}

async function ownPassOk(t, s, env) {
  const parts = String(t).split('.');
  if (parts.length !== 3 || parts[0] !== 'cf1') return false;
  const ts = Number(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (!isFinite(ts) || Math.abs(now - ts) > TICKET_TTL_S) return false;
  const expect = await sign(env.RELAY_SECRET, t);
  if (expect.length !== String(s).length) return false;
  let diff = 0;
  for (let i = 0; i < expect.length; i++) diff |= expect.charCodeAt(i) ^ String(s).charCodeAt(i);
  return diff === 0;
}

async function vercelPassOk(t, s) {
  if (!t || !s) return false;
  try {
    const r = await fetch(VERIFY_URL + '?t=' + encodeURIComponent(t) + '&s=' + encodeURIComponent(s),
      { cf: { cacheTtl: 0 } });
    if (!r.ok) return false;
    const j = await r.json();
    return !!(j && j.ok === true);
  } catch (e) { return false; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const origin = request.headers.get('Origin') || '';
    const now = Math.floor(Date.now() / 1000);

    if (url.pathname === '/negm' || url.pathname === '/negm/') return page();

    if (url.pathname === '/') {
      return new Response(
        '<!doctype html><meta charset="utf-8"><title>the5vs voice relay</title>' +
        '<p style="font-family:system-ui;padding:2rem">the5vs voice relay. ' +
        '<a href="/negm/">Clinic demo page</a></p>',
        { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }

    if (url.pathname === '/api/ticket') {
      if (ALLOWED_ORIGINS.indexOf(origin) === -1) {
        console.log('[refuse] ticket-origin ip=' + ip + ' origin=' + origin);
        return json({ error: 'origin' }, 403);
      }
      if (!env || !env.RELAY_SECRET) {
        console.log('[refuse] ticket-unconfigured ip=' + ip);
        return json({ error: 'not_configured' }, 501);
      }
      if (!under(mints, ip, MINTS_PER_IP_HOUR, now)) {
        console.log('[refuse] ticket-mint-budget ip=' + ip);
        return json({ error: 'slow_down' }, 429);
      }
      const t = 'cf1.' + now + '.' + crypto.randomUUID().replace(/-/g, '');
      const s = await sign(env.RELAY_SECRET, t);
      return json({ t: t, s: s });
    }

    if (url.pathname === '/api/token' || url.pathname === '/api/session') {
      return json({ error: 'gone' }, 404);
    }

    if (url.pathname !== '/live') {
      return new Response('the5vs voice relay: nothing here', { status: 404 });
    }

    if (!env || !env.GEMINI_API_KEY) {
      console.log('[refuse] not-configured ip=' + ip);
      return new Response('relay is not configured', { status: 501 });
    }
    if (ALLOWED_ORIGINS.indexOf(origin) === -1) {
      console.log('[refuse] origin ip=' + ip + ' origin=' + origin);
      return new Response('origin not allowed', { status: 403 });
    }

    const t = url.searchParams.get('t') || '';
    const s = url.searchParams.get('s') || '';
    const own = t.indexOf('cf1.') === 0;

    if (own) {
      if (!(await ownPassOk(t, s, env))) {
   One origin does three jobs, so the gate has no server-to-server hop:
     1. serves the clinic demo page at /negm/ (proxied from the repo's main branch,
        so what you see is what the repo says)
     2. mints a single-use pass at /api/ticket, same origin as the page
     3. gates and proxies the Gemini Live websocket at /live, so the key never
        reaches the browser and a stranger who finds this URL cannot spend quota.

   Budget model: one pass, one session. A pass is unique per page load and dies
   after TICKET_TTL_S seconds, so ten people behind one clinic NAT each carry
   their own pass and never collide. Minting is capped per IP to stop bulk.
   Passes minted by the Vercel origin (the older pages) still verify through
   /api/ticket/verify and keep the old per-IP budget, because those passes carry
   no per-user uniqueness: they are HMAC(epoch second) only. */

const ALLOWED_ORIGINS = [
  'https://the5vs-clinic-app.vercel.app',
  'https://throbbing-wind-e6f8.mohamed-sayedoda.workers.dev',
];
const VERIFY_URL = 'https://the5vs-clinic-app.vercel.app/api/ticket/verify';
const PAGE_URL = 'https://raw.githubusercontent.com/mohamed-oda245/the5vs-clinic-whatsapp-demo/main/negm/index.html';
const TICKET_TTL_S = 180;
const MINTS_PER_IP_HOUR = 60;
const OWN_SESSIONS_PER_IP_HOUR = 12;
const MAX_SESSION_S = 300;
const LEGACY_SESSIONS_PER_IP_HOUR = 30;

const mints = new Map();
const usedPasses = new Map();
const legacyHits = new Map();
const ownHits = new Map();

function under(map, key, cap, now) {
  const arr = (map.get(key) || []).filter(function (t) { return now - t < 3600; });
  if (arr.length >= cap) { map.set(key, arr); return false; }
  arr.push(now); map.set(key, arr);
  return true;
}

function hex(buf) {
  const b = new Uint8Array(buf); let s = '';
  for (let i = 0; i < b.length; i++) s += b[i].toString(16).padStart(2, '0');
  return s;
}

async function sign(secret, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
}

function json(obj, status) {
  return new Response(JSON.stringify(obj), {
    status: status || 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function page() {
  try {
    const r = await fetch(PAGE_URL, { cf: { cacheTtl: 300, cacheEverything: true } });
    if (!r.ok) return new Response('page unavailable: ' + r.status, { status: 502 });
    return new Response(r.body, {
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    });
  } catch (e) {
    return new Response('page unavailable', { status: 502 });
  }
}

async function ownPassOk(t, s, env) {
  const parts = String(t).split('.');
  if (parts.length !== 3 || parts[0] !== 'cf1') return false;
  const ts = Number(parts[1]);
  const now = Math.floor(Date.now() / 1000);
  if (!isFinite(ts) || Math.abs(now - ts) > TICKET_TTL_S) return false;
  const expect = await sign(env.RELAY_SECRET, t);
  if (expect.length !== String(s).length) return false;
  let diff = 0;
  for (let i = 0; i < expect.length; i++) diff |= expect.charCodeAt(i) ^ String(s).charCodeAt(i);
  return diff === 0;
}

async function vercelPassOk(t, s) {
  if (!t || !s) return false;
  try {
    const r = await fetch(VERIFY_URL + '?t=' + encodeURIComponent(t) + '&s=' + encodeURIComponent(s),
      { cf: { cacheTtl: 0 } });
    if (!r.ok) return false;
    const j = await r.json();
    return !!(j && j.ok === true);
  } catch (e) { return false; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const origin = request.headers.get('Origin') || '';
    const now = Math.floor(Date.now() / 1000);

    if (url.pathname === '/negm' || url.pathname === '/negm/') return page();

    if (url.pathname === '/') {
      return new Response(
        '<!doctype html><meta charset="utf-8"><title>the5vs voice relay</title>' +
        '<p style="font-family:system-ui;padding:2rem">the5vs voice relay. ' +
        '<a href="/negm/">Clinic demo page</a></p>',
        { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }

    if (url.pathname === '/api/ticket') {
      if (ALLOWED_ORIGINS.indexOf(origin) === -1) {
        console.log('[refuse] ticket-origin ip=' + ip + ' origin=' + origin);
        return json({ error: 'origin' }, 403);
      }
      if (!env || !env.RELAY_SECRET) {
        console.log('[refuse] ticket-unconfigured ip=' + ip);
        return json({ error: 'not_configured' }, 501);
      }
      if (!under(mints, ip, MINTS_PER_IP_HOUR, now)) {
        console.log('[refuse] ticket-mint-budget ip=' + ip);
        return json({ error: 'slow_down' }, 429);
      }
      const t = 'cf1.' + now + '.' + crypto.randomUUID().replace(/-/g, '');
      const s = await sign(env.RELAY_SECRET, t);
      return json({ t: t, s: s });
    }

    if (url.pathname === '/api/token' || url.pathname === '/api/session') {
      return json({ error: 'gone' }, 404);
    }

    if (url.pathname !== '/live') {
      return new Response('the5vs voice relay: nothing here', { status: 404 });
    }

    if (!env || !env.GEMINI_API_KEY) {
      console.log('[refuse] not-configured ip=' + ip);
      return new Response('relay is not configured', { status: 501 });
    }
    if (ALLOWED_ORIGINS.indexOf(origin) === -1) {
      console.log('[refuse] origin ip=' + ip + ' origin=' + origin);
      return new Response('origin not allowed', { status: 403 });
    }

    const t = url.searchParams.get('t') || '';
    const s = url.searchParams.get('s') || '';
    const own = t.indexOf('cf1.') === 0;

    if (own) {
      if (!(await ownPassOk(t, s, env))) {
        console.log('[refuse] pass ip=' + ip);
        return new Response('pass missing, stale or invalid', { status: 403 });
      }
      if (usedPasses.has(t)) {
        console.log('[refuse] pass-reused ip=' + ip);
        return new Response('this pass already opened a session', { status: 409 });
      }
    } else {
      if (!(await vercelPassOk(t, s))) {
        console.log('[refuse] legacy-pass ip=' + ip);
        return new Response('pass missing, stale or invalid', { status: 403 });
      }
      if (!under(legacyHits, ip, LEGACY_SESSIONS_PER_IP_HOUR, now)) {
        console.log('[refuse] legacy-budget ip=' + ip);
        return new Response('too many sessions from this address this hour', { status: 429 });
      }
    }

    if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
      return new Response('expected a websocket upgrade', { status: 426 });
    }

    if (own) {
      if (!under(ownHits, ip, OWN_SESSIONS_PER_IP_HOUR, now)) {
        console.log('[refuse] session-budget ip=' + ip);
        return new Response('too many sessions from this address this hour', { status: 429 });
      }
      usedPasses.set(t, now);
      if (usedPasses.size > 2000) {
        usedPasses.forEach(function (v, k) { if (now - v > TICKET_TTL_S * 4) usedPasses.delete(k); });
      }
    }

    const upstream = 'https://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=' +
      encodeURIComponent(env.GEMINI_API_KEY);
    console.log('[allow] ip=' + ip + ' pass=' + (own ? 'own' : 'legacy'));
    // A session has a ceiling: the upstream socket is aborted when the cap is reached,
    // so a visitor who leaves the tab open cannot hold a paid stream open indefinitely.
    const ctl = new AbortController();
    const timer = setTimeout(function () { ctl.abort(); }, MAX_SESSION_S * 1000);
    try {
      const res = await fetch(new Request(upstream, { headers: request.headers, signal: ctl.signal }));
      clearTimeout(timer);
      return res;
    } catch (e) {
      clearTimeout(timer);
      return new Response('relay closed', { status: 502 });
    }
  },
};
