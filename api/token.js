// GET /api/token -> 410 Gone.
//
// This route used to mint a short-lived Gemini token for the browser, which meant the page
// could talk to Gemini directly and the key had to be reachable from a public endpoint. That
// is no longer how the voice demo works: the relay Worker holds the Gemini key server-side and
// hands the page a single-use pass at /api/ticket, which it verifies itself. Nothing calls this
// route any more, and leaving a minting endpoint alive on a public host is a hole, not a
// convenience.
//
// The deployed Vercel project is firewalled to deny /api/token for the same reason. This file
// makes the repository say the same thing the deployment does, so the next person to read the
// code does not wire it back up.
module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.status(410).json({ error: 'gone', use: '/api/ticket' });
};
