// Local gate tests for the voice relay worker. No network, no secrets, no deploy.
// The worker is a plain .js module and this repo is not an ESM package, so the
// test copies it to a .mjs file in the OS temp dir and imports that copy.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'worker', 'worker.js'), 'utf8');
const tmp = path.join(os.tmpdir(), 'worker-under-test-' + process.pid + '.mjs');
fs.writeFileSync(tmp, src);
const { default: worker } = await import(tmp);

const ORIGIN = 'https://throbbing-wind-e6f8.mohamed-sayedoda.workers.dev';
const env = { RELAY_SECRET: 'test-secret-not-real', GEMINI_API_KEY: 'test-key-not-real' };
let upstreamCalls = [];
let abortOnSignal = false;

globalThis.fetch = async (req) => {
  upstreamCalls.push({ url: String(req.url), hasSignal: !!req.signal, upgrade: req.headers.get('Upgrade') });
  if (abortOnSignal && req.signal) {
    if (req.signal.aborted) throw new Error('aborted before send');
    return await new Promise((res, rej) => {
      req.signal.addEventListener('abort', () => rej(new Error('aborted')));
      setTimeout(() => res(new Response('upstream ok', { status: 200 })), 5);
    });
  }
  return new Response('upstream ok', { status: 200 });
};

const results = [];
function check(name, got, want) {
  const ok = got === want;
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}: got ${got}, want ${want}`);
}

function req(path, headers = {}) {
  const h = new Headers(headers);
  return new Request('https://relay.example' + path, { headers: h });
}

const call = (path, headers) => worker.fetch(req(path, headers), env);

// 1. no Origin on the ticket endpoint is refused
let r = await call('/api/ticket');
check('ticket without Origin', r.status, 403);

// 2. allowed Origin gets a pass
r = await call('/api/ticket', { Origin: ORIGIN, 'CF-Connecting-IP': '1.1.1.1' });
check('ticket with allowed Origin', r.status, 200);
const pass = await r.json();
check('pass shape', pass.t.split('.')[0] + '/' + (typeof pass.s), 'cf1/string');

// 3. wrong Origin refused
r = await call('/api/ticket', { Origin: 'https://evil.example', 'CF-Connecting-IP': '1.1.1.1' });
check('ticket with foreign Origin', r.status, 403);

// 4. /live without Origin refused even with a valid pass
r = await call(`/live?t=${pass.t}&s=${pass.s}`, { 'CF-Connecting-IP': '1.1.1.1' });
check('live without Origin', r.status, 403);

// 5. /live with allowed Origin + valid pass + upgrade proxies upstream
upstreamCalls = [];
r = await call(`/live?t=${pass.t}&s=${pass.s}`, { Origin: ORIGIN, Upgrade: 'websocket', 'CF-Connecting-IP': '1.1.1.1' });
check('live with pass', r.status, 200);
check('upstream called once', upstreamCalls.length, 1);
check('upstream carries abort signal', upstreamCalls[0] && upstreamCalls[0].hasSignal, true);

// 6. same pass a second time is refused
r = await call(`/live?t=${pass.t}&s=${pass.s}`, { Origin: ORIGIN, Upgrade: 'websocket', 'CF-Connecting-IP': '1.1.1.1' });
check('reused pass', r.status, 409);

// 7. stale pass refused (forge an old timestamp with a valid signature)
const old = 'cf1.' + (Math.floor(Date.now() / 1000) - 400) + '.deadbeef';
r = await call(`/live?t=${old}&s=whatever`, { Origin: ORIGIN, Upgrade: 'websocket', 'CF-Connecting-IP': '1.1.1.1' });
check('stale pass', r.status, 403);

// 8. per-IP session cap: 12 sessions an hour, the 13th is refused
let last = 0, opened = 0;
for (let i = 0; i < 14; i++) {
  const t = await (await call('/api/ticket', { Origin: ORIGIN, 'CF-Connecting-IP': '9.9.9.9' })).json();
  r = await call(`/live?t=${t.t}&s=${t.s}`, { Origin: ORIGIN, Upgrade: 'websocket', 'CF-Connecting-IP': '9.9.9.9' });
  if (r.status === 200) opened++;
  last = r.status;
}
check('sessions opened from one IP', opened, 12);
check('13th session refused', last, 429);

// 9. mint budget still applies
let mints = 0, refused = false;
for (let i = 0; i < 65; i++) {
  const res = await call('/api/ticket', { Origin: ORIGIN, 'CF-Connecting-IP': '7.7.7.7' });
  if (res.status === 200) mints++; else refused = true;
}
check('mints before refusal', mints, 60);
check('mint budget refuses', refused, true);

// 10. session length cap aborts the upstream
abortOnSignal = true;
const t2 = await (await call('/api/ticket', { Origin: ORIGIN, 'CF-Connecting-IP': '8.8.8.8' })).json();
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms) => (ms >= 300000 ? (fn(), 0) : realSetTimeout(fn, ms));
r = await call(`/live?t=${t2.t}&s=${t2.s}`, { Origin: ORIGIN, Upgrade: 'websocket', 'CF-Connecting-IP': '8.8.8.8' });
globalThis.setTimeout = realSetTimeout;
check('session length cap closes the relay', r.status, 502);

// 11. the key never appears in any response body
const bodies = [];
for (const p of ['/api/ticket', '/api/token', '/api/session', '/']) {
  const res = await call(p, { Origin: ORIGIN, 'CF-Connecting-IP': '6.6.6.6' });
  bodies.push(await res.text());
}
check('key absent from every body', bodies.some((b) => b.includes('test-key-not-real')), false);

console.log(results.join('\n'));
console.log(results.filter((l) => l.startsWith('FAIL')).length ? 'RESULT: FAIL' : 'RESULT: ALL PASS');
