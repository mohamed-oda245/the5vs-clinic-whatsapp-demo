// GET /api/ticket/verify?t=&s= -> { ok: true|false }
//
// Called by the relay Worker, server to server. It only ever checks a
// signature: it cannot mint one, so a stranger hammering it learns nothing.

const crypto = require('crypto');

const SECRET = process.env.RELAY_SECRET;
const TTL = 120;

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  const url = new URL(req.url, 'http://localhost');
  const t = url.searchParams.get('t');
  const s = url.searchParams.get('s');
  const no = () => res.status(200).json({ ok: false });

  if (!SECRET || !t || !s) return no();
  const ts = Number(t);
  if (!Number.isFinite(ts)) return no();
  if (Math.abs(Math.floor(Date.now() / 1000) - ts) > TTL) return no();

  const want = crypto.createHmac('sha256', SECRET).update(String(t)).digest('hex');
  const a = Buffer.from(want);
  const b = Buffer.from(String(s));
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  return res.status(200).json({ ok });
};
