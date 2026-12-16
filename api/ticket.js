// GET /api/ticket -> { t, s } — a 120-second pass for the voice relay.
//
// The relay Worker holds no secret at all: it sends t and s to
// /api/ticket/verify, which recomputes this signature. So RELAY_SECRET lives
// only here, in the Vercel environment, and never in the browser or the Worker.
// Rate limited per IP so nobody can mint passes in bulk.

const crypto = require('crypto');

const SECRET = process.env.RELAY_SECRET;
const WINDOW_MS = 60 * 1000;
const PER_WINDOW = 20;
const seen = new Map();

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  const now = Date.now();
  const arr = (seen.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  if (arr.length >= PER_WINDOW) {
    res.status(429).json({ error: 'slow_down' });
    return;
  }
  arr.push(now);
  seen.set(ip, arr);

  if (!SECRET) {
    res.status(501).json({ error: 'no_secret' });
    return;
  }
  const t = Math.floor(now / 1000);
  const s = crypto.createHmac('sha256', SECRET).update(String(t)).digest('hex');
  res.status(200).json({ t, s });
};
