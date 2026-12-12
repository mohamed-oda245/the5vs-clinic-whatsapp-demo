// Web prototype backend: POST /api/chat { sessionId, text } -> { replies: string[] }
// Powers the WhatsApp-style simulation page in /public.
// Session state is in-memory (fine for a demo); see README for the Redis upgrade.

const { handleMessage, newSession } = require('../lib/engine');
const { llmReply } = require('../lib/llm');
const { withClinic, getClinic, defaultClinic } = require('../lib/clinic');

const sessions = global.__demoSessions || (global.__demoSessions = new Map());
const TTL_MS = 60 * 60 * 1000;

function getSession(id) {
  const hit = sessions.get(id);
  if (hit && Date.now() - hit.touched < TTL_MS) {
    hit.touched = Date.now();
    return hit.session;
  }
  const session = newSession();
  sessions.set(id, { session, touched: Date.now() });
  if (sessions.size > 500) {
    for (const [k, v] of sessions) {
      if (Date.now() - v.touched > TTL_MS) sessions.delete(k);
    }
  }
  return session;
}

const SUBS = [
  [/المساعد الذكي للعيادة/g, 'المساعد الذكي للأكاديمية'],
  [/جرب تكتب "بكام التبييض؟" أو "احجز"/g, 'جرب تكتب "الكورسات" أو "احجز اختبار تحديد المستوى"'],
  [/Try "how much is whitening\?" or "book"/g, 'Try "what courses do you have?" or "book a placement test"'],
  [/Of course, little ones are welcome.*?Shall I book it\?/s, 'Good question. The team confirms whether there is a course for that age after the placement test. Shall I book the test?'],
  [/placement test  +/g, 'placement test '],
  [/الفريق بقيادة المدربين\..*?تحب أحجزلك؟/s, 'عندنا أكتر من ٢٥ مدرب، وفي جلسات محادثة مع مدرس أمريكي أصلي. الفريق بيرشحلك المدرب المناسب بعد اختبار تحديد المستوى. أحجزلك الاختبار؟'],
  [/مدير العيادة/g, 'إدارة الأكاديمية'],
  [/العيادة/g, 'الأكاديمية'],
  [/الزيارة|الزياره/g, 'الحصة'],
  [/\bclinic manager\b/gi, 'academy management'],
  [/\bvisits\b/gi, 'sessions'],
  [/\bvisit\b/gi, 'session'],
  [/ألف سلامة عليك\. ده سؤال.*?اسمك الكريم؟/s, 'سؤال مهم، والأحسن الفريق يجاوبك عليه بالتفصيل. هرتبلك مكالمة منهم. الأول: اسمك الكريم؟'],
  [/أكيد، بنرحب بالصغيرين.*?تحب أحجز\؟/s, 'سؤال حلو، والفريق هيأكدلك لو في كورس مناسب للسن ده بعد اختبار تحديد المستوى. أحجزلك الاختبار؟'],
  [/كشف\s*بـ[^.\n]*?(?=\s*في أقرب|\.|\n|$)/g, 'اختبار تحديد المستوى'],
  [/حسب حالتك/g, 'حسب مستواك والكورس اللي هتختاره'],
  [/كشف/g, 'اختبار تحديد المستوى'],
  [/الدكتور/g, 'المدرب'],
  [/consultation/gi, 'placement test'],
  [/\bdoctor\b/gi, 'trainer'],
  [/\bpatients?\b/gi, 'students'],
  [/\bclinic\b/gi, 'academy'],
  [/\b(an? )?placement test placement test/gi, 'placement test'],
];
function applySubs(t) { let o = String(t); for (const [re, to] of SUBS) o = o.replace(re, to); return o; }

const pageHandler = require('../lib/page');
const { objection } = require('../lib/objections');
function leadOf(session){ return { flow: session.flow||null, booking: session.booking||{}, callback: session.callback||{}, handedOff: !!session.handedOff, lang: session.lang||null, turns: session.turns||0 }; }
module.exports = async function handler(req, res) {
  if (req.method === 'GET' && req.query && req.query.page) return pageHandler(req, res);
  if (req.method === 'GET') {
    const slug = String((req.query && req.query.slug) || 'default');
    const c = getClinic(slug) || defaultClinic;
    res.status(200).json({ nameAr: c.nameAr, nameEn: c.nameEn, titleEn: c.titleEn || '', emoji: c.emoji, chips: c.chips, footerEn: c.footerEn, typeEn: c.typeEn || '', dental: c.dental !== false, greetAr: c.greetAr || null, greetEn: c.greetEn || null });
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'POST only' });
    return;
  }
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const sessionId = String(body.sessionId || 'anon').slice(0, 80);
    const text = String(body.text || '').slice(0, 1000);
    const slug = String(body.slug || 'default').slice(0, 40);
    const session = getSession(sessionId + ':' + slug);
    const c0 = getClinic(slug);
    if (c0 && c0.subs && /كورسات|الكورسات|دورات|courses|what do you (teach|offer)|what can i learn|specialt/i.test(text) && !/احجز|book|حجز/i.test(text)) {
      const ar = /[\u0600-\u06FF]/.test(text);
      const list = c0.services.filter((s) => s.id !== 'placement').map((s) => '• ' + (ar ? s.ar : s.en)).join('\n');
      const reply = ar
        ? `عندنا ١٤ كورس لايف في مسارات مختلفة، منها:\n${list}\n\nالفصول لايف أونلاين على Zoom أو في فرع النزهة الجديدة، بمجموعات لحد ٣ طلاب أو برايفت. الفريق بيرشحلك الكورس المناسب بعد اختبار تحديد المستوى (١٠ لـ ١٥ دقيقة). أحجزلك الاختبار؟`
        : `We have 14 live courses across different tracks, including:\n${list}\n\nClasses are live on Zoom or at the Nozha El Gedida branch, in groups of up to 3 students or private. The team recommends the right course after a 10-15 minute placement test. Shall I book the test?`;
      res.status(200).json({ replies: [reply] });
      return;
    }
    const obj = objection(text, c0 || defaultClinic, session);
    if (obj) { res.status(200).json({ replies: obj, lead: leadOf(session) }); return; }
    const source = String(body.source || '');
    let { replies } = await withClinic(slug, () => handleMessage(session, text, llmReply, { source }));
    const cc = getClinic(slug);
    if (cc && cc.subs) replies = replies.map(applySubs);
    res.status(200).json({ replies, lead: leadOf(session) });
  } catch (e) {
    res.status(200).json({ replies: ['عذراً، حصل خطأ. جرب تاني من فضلك. / Sorry, something went wrong, please try again.'] });
  }
};
