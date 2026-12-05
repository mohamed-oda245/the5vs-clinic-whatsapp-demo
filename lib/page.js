const fs = require('fs'), path = require('path');
const M = require('./meta.js');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
module.exports = (req, res) => {
  const slug = String((req.query && req.query.slug) || '').replace(/[^\w-]/g, '');
  const m = M[slug];
  let html = fs.readFileSync(path.join(process.cwd(), 'public', 'index.html'), 'utf8');
  const host = req.headers['x-forwarded-host'] || req.headers.host || 'the5vs-demo-bot.vercel.app';
  const title = m ? m[0] + ' - WhatsApp Demo' : 'the5vs Clinic Assistant - live demo';
  const desc = m ? m[1] : 'Interactive WhatsApp chatbot demo built by the5vs.';
  const img = 'https://' + host + '/og/' + (m ? slug : 'default') + '.png';
  const url = 'https://' + host + '/demo/' + slug;
  const tags = `<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}" />
<meta property="og:type" content="website" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(desc)}" />
<meta property="og:image" content="${esc(img)}" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:url" content="${esc(url)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${esc(title)}" />
<meta name="twitter:description" content="${esc(desc)}" />
<meta name="twitter:image" content="${esc(img)}" />`;
  html = html.replace(/<title>[^<]*<\/title>/, tags);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=300');
  res.status(200).send(html);
};
