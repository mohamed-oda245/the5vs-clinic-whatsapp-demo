// POST /api/live-token -> { token, expireTime, newSessionExpireTime }
//
// An ephemeral token for the /me/ voice page, so the browser can connect straight to
// Gemini Live and the API key never leaves the server. The token is single-use (it
// starts one session), it has one minute to start that session and thirty minutes to
// keep sending on it, and it is useless for anything else.
//
// This route mints a token; it never proxies audio. The page connects to Gemini
// directly, which is the point: the key stays here and the audio does not come back
// through us.
//
// Origin-checked and rate limited per IP. A request without an allowed origin gets
// 403, and a flood gets 429.

const { MODEL, LANGUAGE, VOICE, VAD, buildInstruction } = require('./assistant.js');

const STATUS_URL = 'https://raw.githubusercontent.com/mohamed-oda245/the5vs-voice/main/status.json';
let statusCache = { at: 0, value: null };

/* the same status the page used to fetch; it now goes into the instruction, so the
   model is told where the work stands without the browser supplying anything */
async function loadStatus() {
  if (Date.now() - statusCache.at < 60 * 1000) return statusCache.value;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 3000);
    const r = await fetch(STATUS_URL, { signal: ctl.signal, headers: { 'cache-control': 'no-store' } });
    clearTimeout(t);
    if (!r.ok) return statusCache.value;
    const d = await r.json();
    if (!d || !d.generated_at) return statusCache.value;
    statusCache = { at: Date.now(), value: d };
    return d;
  } catch (e) { return statusCache.value; }
}

const ALLOWED_ORIGINS = [
  'https://the5vs-clinic-app.vercel.app',
  'https://throbbing-wind-e6f8.mohamed-sayedoda.workers.dev',
];
const WINDOW_MS = 60 * 1000;
const PER_WINDOW = 20;
const seen = new Map();

function iso(secondsFromNow) {
  return new Date(Date.now() + secondsFromNow * 1000).toISOString().replace(/\.\d+Z$/, 'Z');
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');

  if (req.method !== 'POST') {
    res.status(405).json({ error: 'post_only' });
    return;
  }

  /* An origin is required, not merely checked when present: a server-side script
     with no Origin header must not be able to mint a token. Browsers always send
     Origin on a POST fetch, including same-origin. */
  const origin = String(req.headers.origin || '');
  if (!origin || ALLOWED_ORIGINS.indexOf(origin) === -1) {
    res.status(403).json({ error: 'origin' });
    return;
  }

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const arr = (seen.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (arr.length >= PER_WINDOW) {
    res.status(429).json({ error: 'slow_down' });
    return;
  }
  arr.push(now);
  seen.set(ip, arr);

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    res.status(501).json({ error: 'not_configured' });
    return;
  }

  /* The token carries the model and the generation config, locked at mint time.
     A bare token is refused on the socket with 1008 Permission denied, which is why
     the page cannot simply swap the key for a token. */
  const status = await loadStatus();
  const body = {
    uses: 1,
    expireTime: iso(30 * 60),
    newSessionExpireTime: iso(60),
    bidiGenerateContentSetup: {
      model: MODEL,
      generationConfig: {
        responseModalities: ['AUDIO'],
        temperature: 0.75,
        speechConfig: {
          languageCode: LANGUAGE,
          voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } },
        },
      },
      systemInstruction: { parts: [{ text: buildInstruction(status) }] },
      realtimeInputConfig: {
        automaticActivityDetection: {
          disabled: false,
          startOfSpeechSensitivity: VAD.startSensitivity,
          endOfSpeechSensitivity: VAD.endSensitivity,
          prefixPaddingMs: VAD.prefixPaddingMs,
          silenceDurationMs: VAD.silenceDurationMs,
        },
      },
      inputAudioTranscription: { languageCodes: [LANGUAGE] },
      outputAudioTranscription: {},
      sessionResumption: {},
    },
  };

  try {
    const r = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/auth_tokens?key=' + encodeURIComponent(key),
      { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
    );
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d || !d.name) {
      console.log('[live-token] mint failed status=' + r.status + ' body=' + JSON.stringify(d).slice(0, 300));
      res.status(502).json({ error: 'mint_failed', status: r.status });
      return;
    }
    res.status(200).json({
      token: d.name,
      expireTime: d.expireTime || body.expireTime,
      newSessionExpireTime: d.newSessionExpireTime || body.newSessionExpireTime,
    });
  } catch (e) {
    console.log('[live-token] mint threw ' + String((e && e.message) || e).slice(0, 200));
    res.status(502).json({ error: 'mint_failed' });
  }
};
