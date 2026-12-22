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
  const body = {
    uses: 1,
    expireTime: iso(30 * 60),
    newSessionExpireTime: iso(60),
    bidiGenerateContentSetup: {
      model: 'models/gemini-live-1',
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          languageCode: 'ar-EG',
          voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Achird' } },
        },
      },
      realtimeInputConfig: {
        automaticActivityDetection: {
          disabled: false,
          startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
          endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
          prefixPaddingMs: 120,
          silenceDurationMs: 600,
        },
      },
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
