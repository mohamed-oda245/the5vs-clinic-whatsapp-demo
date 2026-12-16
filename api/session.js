// GET /api/session -> { key } — the Gemini key, kept in the Vercel environment.
//
// The page asks for it once per call and opens the Live session with it.
// Nothing is stored in the repo and nothing sits in a static file.
// Cache-Control no-store, and only our own origin may ask.

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('Access-Control-Allow-Origin', 'same-origin');

  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
  const origin = String(req.headers.origin || '').toLowerCase();
  const allowed = (u) => u.endsWith('.vercel.app') || u.includes('localhost') || u.includes('127.0.0.1');
  const okOrigin = !origin || allowed(origin.replace(/^https?:\/\//, ''));
  const okHost = !host || allowed(host);
  if (!okOrigin || !okHost) {
    res.status(403).json({ error: 'forbidden' });
    return;
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    res.status(501).json({ error: 'no_key' });
    return;
  }
  res.status(200).json({ key });
};
