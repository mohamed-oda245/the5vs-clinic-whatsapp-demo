// GET/POST /api/token -> { token } — a short-lived Gemini Live token.
//
// The Gemini API key stays on the server, in the Vercel environment variable
// GEMINI_API_KEY. The browser never sees it: it gets an ephemeral token that
// only works for the Live API, only on v1beta, and only for one session.
// Free tier, no card. If the env var is missing the route says so plainly.

const MODEL = 'gemini-4-live';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/auth_tokens';

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'method' });
    return;
  }
  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    res.status(501).json({ error: 'no_key', hint: 'set GEMINI_API_KEY in the project environment' });
    return;
  }
  const now = Date.now();
  /* No liveConnectConstraints: locking the session config made the Live API
     answer "Permission denied on the service". The token stays single-use and
     short-lived, which is the part that matters. */
  const wantConstraints = String((req.query && req.query.constraints) || '') === '1';
  const body = {
    uses: 1,
    expireTime: new Date(now + 30 * 60 * 1000).toISOString(),
    newSessionExpireTime: new Date(now + 2 * 60 * 1000).toISOString()
  };
  if (wantConstraints) {
    body.liveConnectConstraints = {
      model: 'models/' + MODEL,
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: { languageCode: 'ar-EG', voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Achird' } } }
      }
    };
  }
  try {
    const r = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body)
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) {
      res.status(502).json({
        error: 'token_failed',
        status: r.status,
        detail: (data && data.error && data.error.message) || ''
      });
      return;
    }
    res.status(200).json({ token: data.name || null, expires: data.expireTime || null });
  } catch (e) {
    res.status(502).json({ error: 'token_error', detail: String((e && e.message) || e) });
  }
};
