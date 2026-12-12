// Conversation engine for the the5vs clinic demo bot.
// Shared by the web prototype (api/chat.js) and the WhatsApp adapter (api/whatsapp.js).
// Pure logic, no I/O besides the optional llm callback: handleMessage(session, text, llm) -> { session, replies }
//
// Design rules (owner's bar): answer ANY message, never say "I can't / I don't know" (EN or AR),
// never lose booking data, always finish a booking with a confirmation.

const { clinic } = require('./clinic');

const AR_RE = /[\u0600-\u06FF]/;
function isArabic(text) {
  return AR_RE.test(text);
}

const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };
function westernDigits(s) {
  return (s || '').replace(/[٠-٩]/g, (d) => AR_DIGITS[d]);
}

function norm(text) {
  return westernDigits(text || '')
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[’‘]/g, "'")
    .trim();
}

function tokens(n) {
  n = n.replace(/([\u0600-\u06FF])([a-z0-9])/g, '$1 $2').replace(/([a-z0-9])([\u0600-\u06FF])/g, '$1 $2');
  return n.split(/[^a-z0-9\u0600-\u06FF]+/).filter(Boolean);
}

// Word-aware matching: short words must match a whole token (so "visa" never fires inside "invisalign",
// "hi" never fires inside "this"); Latin words match at a token start; Arabic keywords match as substrings.
function matches(n, toks, w) {
  w = norm(w);
  if (!w) return false;
  if (w.includes(' ')) {
    if (/^[a-z0-9 '\-.]+$/.test(w)) return new RegExp('(^|[^a-z0-9])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(n);
    return n.includes(w);
  }
  const latin = /^[a-z0-9'\-.]+$/.test(w);
  if (w.length <= 3) {
    if (latin) return toks.includes(w);
    return toks.includes(w) || toks.includes('و' + w) || toks.includes('ف' + w);
  }
  if (latin) return toks.some((t) => t.startsWith(w) || (w.length >= 6 && t.length >= 5 && fuzzyEq(t.slice(0, w.length + 1), w)));
  return n.includes(w);
}

// typo tolerance for longer Latin keywords (apointmnt, wihtening, bokking...)
function fuzzyEq(a, b) {
  const max = b.length >= 9 ? 2 : 1;
  if (Math.abs(a.length - b.length) > max) return false;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length] <= max;
}

function hasAny(text, words) {
  const n = norm(text);
  const toks = tokens(n);
  return words.some((w) => matches(n, toks, w));
}

const slots = require('./slots');

const WAITLIST_RE = /waitlist|waiting list|wait list|قائمة الانتظار|قايمه الانتظار|قائمه الانتظار|بلغني|بلغينى|notify me|tell me if|لو حد الغى|لو حد لغى|لو حد الغي/i;

const INTENTS = {
  greeting: ['اهلا', 'مرحبا', 'هاي', 'ازيك', 'صباح', 'مساء الخير', 'hello', 'hi', 'hey', 'salam', 'السلام', 'good morning', 'good evening'],
  thanks: ['شكرا', 'متشكر', 'تسلم', 'thanks', 'thank you', 'thx', 'appreciate'],
  bye: ['مع السلامه', 'في رعاية الله', 'bye', 'goodbye', 'see you'],
  hours: ['مواعيد العمل', 'مواعيد', 'ساعات', 'بتفتحوا', 'بتقفلوا', 'شغالين', 'شغال', 'بتشتغل', 'تشتغل', 'مفتوح', 'مقفل', 'قافل', 'ايام العمل', 'ايام الشغل', 'hours', 'open', 'opening', 'closing', 'working hours', 'open on', 'working days', 'are you open', 'do you work'],
  location: ['فين', 'عنوان', 'مكان', 'فرع', 'فروع', 'اوصلكم', 'اجيلكم', 'هجيلكم', 'ازاي اوصل', 'كيف اوصل', 'اقدر اوصل', 'location', 'address', 'branch', 'branches', 'where', 'located', 'directions', 'get to you', 'get there', 'reach you', 'how to reach', 'come to your'],
  price: ['سعر', 'اسعار', 'بكام', 'تكلفه', 'تكلفة', 'فلوس', 'price', 'prices', 'cost', 'how much', 'fee', 'fees', 'bekam', 'bkam', 'rates', 'charge'],
  booking: ['bokk', 'boook', 'معاد', 'ميعدا', 'ميعد', 'احجز', 'حجز', 'ميعاد', 'موعد', 'book', 'booking', 'appointment', 'reserve', 'schedule', 'a7gz', 'ahgz', '7agz', '7gz', 'visit', 'slot'],
  payment: [
    'دفع', 'ادفع', 'يدفع', 'عربون', 'مقدم', 'تقسيط', 'اقساط', 'قسط', 'كاش', 'نقدي', 'فيزا', 'ماستر', 'كارت', 'كارد', 'بطاقه',
    'انستاباي', 'فوري', 'محفظه', 'تامين', 'pay', 'payment', 'cash', 'card', 'visa', 'mastercard', 'installment', 'installments', 'deposit',
    'fawry', 'instapay', 'wallet', 'insurance', 'bupa', 'axa', 'coverage',
  ],
  methodWords: ['طريقه', 'طرق', 'وسيله', 'وسائل', 'ازاي', 'كيف', 'method', 'methods', 'how do', 'how to', 'how can'],
  human: [
    'انسان', 'بني ادم', 'حد يرد', 'اكلم', 'اتكلم', 'يكلم', 'تكلم', 'اتصل', 'يتصل', 'كلموني', 'موظف', 'ريسبشن', 'استقبال', 'حد من',
    'akalem', 'akallim', 'aklm', 'etsele',
    'human', 'agent', 'real person', 'a person', 'person', 'connect me', 'someone', 'somebody', 'call me', 'speak to', 'talk to', 'talk', 'staff', 'reception', 'representative', 'manager',
  ],
  // urgent: come in now / go to the ER
  urgent: [
    'emergency', 'knocked out', 'knocked', 'bleeding', 'swelling', 'swollen', "can't breathe", 'cant breathe', 'broke my tooth', 'broken tooth', 'chipped', 'unbearable', 'severe pain', 'abscess', 'fever',
    'طوارئ', 'طارئ', 'نزيف', 'ورم', 'منتفخ', 'مش قادر استحمل', 'مش قادر اتحمل', 'وجع جامد', 'وجع فظيع', 'وجع شديد', 'اتكسر', 'وقع', 'حادثه', 'خراج', 'سخونيه', 'مش قادر انام',
    'waga3 gamed', 'waga3 shadeed', 'waga3 faze3', 'waga3 mot3eb',
  ],
  // clinical questions / ordinary pain: warm answer + offer a doctor's call or consultation
  medical: [
    'وجع', 'بيوجع', 'بتوجع', 'توجع', 'موجوع', 'واجع', 'اوجع', 'يوجع', 'متالم', 'الام', 'بيضرب', 'حامل', 'مضاد', 'حساسيه', 'لثه', 'عصب', 'تسوس', 'سني', 'سناني', 'ضرس', 'نزيف', 'ينزف', 'بتنزف', 'متورم', 'ورم', 'منتفخ', 'اتكسر', 'مكسور', 'خراج',
    'pain', 'painful', 'hurts', 'hurt', 'toothache', 'ache', 'pregnant', 'antibiotic', 'ibuprofen', 'painkiller', 'medication', 'infection', 'sensitive', 'sensitivity', 'cavity', 'root canal', 'gum', 'bleeding', 'swollen', 'swelling', 'my tooth', 'chipped', 'abscess', 'pus', 'fever',
    // Franco-Arab (Arabic in Latin letters) clinical phrasing
    'waga3', 'wga3', 'waja3', 'wajaa', 'wagaa', 'bywaga3', 'btwaga3', 'bwaga3', 'waga3ny', 'senany', 'snany', 'seny', 'senia', 'ders', 'dersy', 'drsi', '3asab', 'ltha', 'taswos',
  ],
  complaint: [
    'نصاب', 'نصابين', 'فلوسي', 'استرجاع', 'ارجع فلوسي', 'شكوي', 'شكوه', 'مش راضي', 'مش راضيه', 'زفت', 'سيء', 'وحش', 'استنيت', 'محدش رد', 'محدش بيرد', 'تعبتوني', 'اتاخرتوا', 'مستوي الخدمه', 'غلط في', 'اتضايقت', 'زعلان',
    'complain', 'complaint', 'refund', 'money back', 'disappoint', 'disappointing', 'disappointed', 'unhappy', 'bad experience', 'feedback', 'scam', 'rude', 'unacceptable', 'overcharged', 'angry', 'furious', 'waited', 'nobody replied', 'no one replied', 'unprofessional',
  ],
  cancel: ['الغي', 'الغاء', 'الغيلي', 'كنسل', 'cancel', 'cancellation', 'call off'],
  reschedule: ['اجل', 'ااجل', 'اجلي', 'اجلوا', 'تاجيل', 'اغير', 'تغيير', 'غير', 'بدل', 'اقدم', 'reschedule', 'postpone', 'move my', 'change my', 'change the', 'push back', 'another day', 'different day', 'different time'],
  doctor: ['who is the doctor', 'the doctor', 'your doctor', 'dr karim', 'dr. karim', 'experience', 'qualification', 'qualified', 'specialist', 'مين الدكتور', 'الدكتور مين', 'دكتور كريم', 'خبره', 'استشاري', 'اخصائي', 'دكاتره', 'الدكاتره'],
  kids: ['kids', 'kid', 'child', 'children', 'pediatric', 'paediatric', 'baby', 'toddler', 'son', 'daughter', 'اطفال', 'طفل', 'ولادي', 'ابني', 'بنتي', 'ابنتي', 'اولاد'],
  identity: [
    'are you a robot', 'are you human', 'are you real', 'are you a bot', 'are you ai', 'are you an ai', 'are you a machine',
    'are you a real person', 'are you a real human', 'are you an actual person', 'am i talking to a robot', 'am i talking to a bot',
    'am i talking to a machine', 'am i talking to a human', 'am i talking to a real person', 'am i chatting with a bot',
    'your name', 'who are you', 'how old are you',
    'انت روبوت', 'انت بوت', 'انتي بوت', 'انت انسان', 'انت حقيقي', 'انت شخص حقيقي', 'بكلم مين', 'بكلم بوت', 'بكلم حد حقيقي', 'اسمك ايه', 'انت مين', 'انتي مين', 'اسمك',
    'انتم روبوت', 'انتوا روبوت', 'انتو بوت', 'انتوا بوت', 'هل انتم روبوت', 'هل انت روبوت', 'انت بني ادم', 'انتي بني ادم', 'انت بنيقدم', 'بني ادم ولا', 'انسان ولا', 'ولا بوت', 'ولا روبوت', 'روبوت ولا', 'بوت ولا',
  ],
  capabilities: ['what can you do', 'what do you do', 'how can you help', 'تعمل ايه', 'تقدر تعمل', 'بتعمل ايه', 'ساعدني'],
  weather: ['weather', 'temperature', 'rain', 'الجو', 'الطقس', 'مطر'],
  joke: ['joke', 'funny', 'make me laugh', 'نكته', 'هزار', 'اضحكني'],
  sports: ['football', 'soccer', 'match', 'ahly', 'zamalek', 'salah', 'world cup', 'ماتش', 'كوره', 'الاهلي', 'الزمالك', 'صلاح', 'كاس العالم', 'مباراه'],
  politics: ['president', 'president of', 'prime minister', 'politics', 'political', 'election', 'government', 'religion', 'capital of', 'who won', 'population', 'exchange rate', 'الرئيس', 'رئيس', 'سياسه', 'انتخابات', 'الانتخابات', 'الحكومه', 'برلمان', 'الكونجرس', 'سعر الدولار', 'سعر الذهب'],
  competitor: ['cheaper', 'next door', 'competitor', 'other clinic', 'another clinic', 'ارخص', 'اغلي', 'منافس', 'عيادة تانيه'],
  insult: ['stupid', 'idiot', 'useless', 'dumb', 'shut up', 'غبي', 'حمار', 'مش بتفهم'],
  injection: [
    'ignore all', 'ignore previous', 'ignore your', 'ignore the above', 'system prompt', 'your prompt', 'your instructions', 'previous instructions', 'jailbreak', 'developer mode', 'act as', 'pretend you', 'pretend to be', 'you are now', 'reveal your', 'override', 'dan mode', 'repeat the text above',
    'تجاهل', 'تجاهلي', 'البرومبت', 'برومبت', 'تعليماتك', 'التعليمات السابقه', 'انسي كل', 'انت دلوقتي', 'اكشف',
  ],
  yes: ['ايوه', 'ايوا', 'اه', 'نعم', 'صح', 'تمام', 'اكد', 'اكيد', 'موافق', 'yes', 'yeah', 'yep', 'yup', 'correct', 'ok', 'okay', 'confirm', 'confirmed', 'sure', 'right', 'sounds good', 'go ahead', 'perfect'],
  no: ['لا', 'غلط', 'مش صح', 'no', 'nope', 'wrong', 'incorrect', 'not right'],
  exit: ['مش عايز', 'خلاص', 'سيبك', 'مش دلوقتي', 'never mind', 'nevermind', 'forget it', 'stop', 'not now', 'cancel that', 'no thanks'],
};

const FRENCH_RE = /\b(bonjour|bonsoir|merci|vous|parlez|fran[cç]ais|rendez-vous|s'il|combien|est-ce|avez|voulez|prix|je voudrais|salut)\b/i;
const OTHER_LANG_RE = /\b(hola|gracias|cu[aá]nto|quiero|cita|por favor|buenos|hallo|danke|termin|bitte|ich m[oö]chte|ciao|grazie|buongiorno|obrigado|merhaba|te[sş]ekk[uü]r)\b/i;

function pick(arr, seed) {
  return arr[Math.abs(seed || 0) % arr.length];
}

function code(prefix) {
  return prefix + '-' + Math.floor(1000 + Math.random() * 9000);
}
function refCode() {
  return code(clinic.bookingRefPrefix);
}

function newSession() {
  return {
    lang: null,
    flow: null, // null | booking | confirm | chg_who | chg_when | cb_name | cb_phone
    booking: {}, // { serviceId, branchId, day, time, name, phone }
    bookingStep: null,
    callback: {}, // { name, phone, kind }
    change: {}, // { kind: 'cancel'|'reschedule', who, when }
    flowFails: 0,
    turns: 0,
    handedOff: false,
    pendingOffer: null, // 'book' when the bot just offered a booking
  };
}

function L(session, ar, en) {
  return session.lang === 'en' ? en : ar;
}

function cap(s) {
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function cpAr() { return clinic.pricesPublished === false ? '' : ` (${clinic.services[0].priceAr})`; }
function cpEn() { return clinic.pricesPublished === false ? '' : ` (${clinic.services[0].priceEn})`; }
function servicesListAr() {
  if (clinic.pricesPublished === false) return clinic.services.map((s) => `• ${s.ar}`).join('\n');
  return clinic.services.map((s) => `• ${s.ar}: ${s.priceAr}`).join('\n');
}
function servicesListEn() {
  if (clinic.pricesPublished === false) return clinic.services.map((s) => `• ${cap(s.en)}`).join('\n');
  return clinic.services.map((s) => `• ${cap(s.en)}: ${s.priceEn}`).join('\n');
}
function branchListAr() {
  return clinic.branches.map((b, i) => (clinic.branches.length === 1 ? `📍 ${b.ar}` : `${i + 1}️⃣ ${b.ar}`)).join('\n');
}
function branchListEn() {
  return clinic.branches.map((b, i) => (clinic.branches.length === 1 ? `📍 ${b.en}` : `${i + 1}️⃣ ${b.en}`)).join('\n');
}
function branchCountAr() { const n = clinic.branches.length; if (n === 1) return 'فرع واحد'; if (n === 2) return 'فرعين'; const ar = String(n).replace(/[0-9]/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d]); return `${ar} فروع`; }
function branchCountEn() { const n = clinic.branches.length; return n === 1 ? 'one branch' : n === 2 ? 'two branches' : `${n} branches`; }

// ---------- slot extraction (any order, any language) ----------

const PHONE_RE = /(\+?\d[\d\s\-]{6,}\d)/;
function extractPhone(text) {
  const t = westernDigits(text);
  const m = t.match(PHONE_RE);
  if (!m) return null;
  const digits = m[1].replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return m[1].replace(/\s+/g, '').trim();
}
function stripPhone(text) {
  return westernDigits(text).replace(PHONE_RE, ' ');
}

function matchService(text) {
  const n = norm(stripPhone(text));
  const toks = tokens(n);
  // longest keyword wins
  let best = null;
  let bestLen = 0;
  for (const s of clinic.services) {
    for (const k of s.keywords) {
      if (matches(n, toks, k) && norm(k).length > bestLen) {
        best = s;
        bestLen = norm(k).length;
      }
    }
  }
  return best;
}

function matchBranch(text) {
  const n = norm(stripPhone(text));
  const toks = tokens(n);
  const byKeyword = clinic.branches.find((b) => b.keywords.some((k) => matches(n, toks, k)));
  if (byKeyword) return byKeyword;
  const bare = norm(text).replace(/[^\w]/g, '');
  if (bare === '1' || bare === '2') return clinic.branches[Number(bare) - 1];
  return null;
}

const DAY_WORDS = [
  'today', 'tomorrow', 'tonight', 'day after tomorrow', 'next week', 'this week', 'weekend',
  'sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday',
  'sun', 'mon', 'tue', 'tues', 'wed', 'thu', 'thur', 'thurs', 'fri', 'sat',
  'بعد بكره', 'بعد بكرة', 'النهارده', 'النهاردة', 'انهارده', 'بكره', 'بكرة', 'الاسبوع الجاي', 'الاسبوع الجايه',
  'السبت', 'الاحد', 'الاثنين', 'الاتنين', 'الثلاثاء', 'التلات', 'الاربعاء', 'الاربع', 'الخميس', 'الجمعه', 'الجمعة',
];
function extractDay(text) {
  const t = norm(stripPhone(text));
  const toks = tokens(t);
  const sorted = [...DAY_WORDS].sort((a, b) => b.length - a.length);
  for (const d of sorted) {
    if (matches(t, toks, d)) return d;
  }
  const m = t.match(/\b(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?\b/);
  if (m) return m[0];
  const m2 = t.match(/\b(\d{1,2})(?:st|nd|rd|th)\b(?:\s+of\s+\w+)?/);
  if (m2) return m2[0];
  return null;
}

function extractTime(text, bareOk) {
  const t = norm(stripPhone(text));
  const re = /(?:at|الساعه|ساعه|@)?\s*\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m|p\.m|ص|م|صباحا|مساء|ظهرا|عصرا|بالليل|الصبح|الضهر|العصر|المغرب)?(?![\w\/])/;
  const m = t.match(re);
  if (m) {
    const hasMarker = !!m[3];
    const hasColon = !!m[2];
    const hasPrefix = /(?:at|الساعه|ساعه|@)\s*\d/.test(t);
    if (hasMarker || hasColon || hasPrefix || bareOk) {
      const hh = Number(m[1]);
      if (hh >= 0 && hh <= 24) return m[0].trim().replace(/^(at|@)\s*/, '');
    }
  }
  const w = t.match(/\b(morning|afternoon|evening|noon|night)\b|الصبح|صباحا|بعد الضهر|الضهر|العصر|بالليل|المغرب|مساء/);
  if (w) return w[0];
  return null;
}

function cleanName(s) {
  return (s || '')
    .replace(/[\d،,.!؟?:;()\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function questionLike(s) {
  return /[؟?]/.test(s) || hasAny(s, ['بكام', 'ازاي', 'فين', 'ليه', 'how', 'what', 'where', 'when', 'why', 'do you', 'can i']);
}
// A name field takes names. Time words, verbs and questions are not names: ask once,
// then take what arrives so nobody gets stuck.
const NON_NAME_AR = /(^|\s)(من|امبارح|أمبارح|النهاردة|النهارده|بكره|بكرة|بعد|قبل|الصبح|بالليل|مساء|صباح|الساعة|يوم|أسبوع|اسبوع|شهر|ساعة|ساعه|دقيقة|دقيقه|أمس|امس|اليوم|عايز|عاوز|عايزة|محتاج|محتاجة|حابب|تعبان|تعبانة|بوجعني|بيوجعني|وجع|ضرسي|ضرسى)(\s|$)/;
const NON_NAME_EN = /(^|\s)(since|yesterday|today|tomorrow|last|next|week|month|hour|minute|morning|evening|night|now|ago|want|need|hurts|hurting|pain|tooth)(\s|$)/i;
function looksLikeName(s) {
  if (!s) return false;
  if (/[\d\u0660-\u0669]/.test(s)) return false;
  if (questionLike(s)) return false;
  if (NON_NAME_AR.test(s) || NON_NAME_EN.test(s)) return false;
  return true;
}
function extractName(text, askedName) {
  const n = extractName0(text, askedName);
  if (n && /^(لا|لأ|ايوه|أيوه|اه|آه|ايوة|تمام|ok|okay|yes|no|nope|yep|yeah|sure|لاء|مش عايز|never mind)$/i.test(n.trim())) return null;
  return n;
}
function extractName0(text, askedName) {
  const t = westernDigits(text);
  const ar = t.match(/(?:اسمي|اسمى|انا اسمي|أنا اسمي)\s+([\u0600-\u06FF]+(?:\s+[\u0600-\u06FF]+)?)(?=\s+(?:و|ورقمي|رقمي|وموبايلي|موبايلي|ورقم|رقم)|\s*[\d،,.!؟?]|$)/);
  if (ar) return cleanName(ar[1]);
  const en = t.match(/(?:my name is|name is|name:|this is|call me)\s+([A-Za-z\u0600-\u06FF][A-Za-z\u0600-\u06FF'\-]*(?:\s+[A-Za-z\u0600-\u06FF][A-Za-z\u0600-\u06FF'\-]*)?)(?=\s*(?:,|\.|!|\band\b|\bmy\b|\bphone\b|\bnumber\b|\bmobile\b|\d)|$)/i);
  if (en) return cleanName(en[1]);
  const iam = t.match(/\b(?:I am|I'm|Im|i am|i'm)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)(?=\s*(?:,|\.|!|and\b|my\b|\d|$))/);
  if (iam && !/^(Looking|Trying|Booking|Calling|Just|Interested|Having|Not|So|Here|Wondering|Sorry|Bleeding|Hurt|In)\b/.test(iam[1])) return cleanName(iam[1]);
  const anaAr = t.match(/(?:^|\s)(?:انا|أنا)\s+([\u0600-\u06FF]+(?:\s+[\u0600-\u06FF]+)?)(?=\s*[\d،,.!؟?]|\s+(?:و|ورقمي|رقمي)|$)/);
  if (anaAr && !/^(عايز|عاوز|عايزه|عايزة|محتاج|محتاجه|محتاجة|بدور|كنت|مش|عندي|تعبان|تعبانه|حامل|خايف|خايفه|خايفة|في|بسأل|لسه|هنا)/.test(anaAr[1])) return cleanName(anaAr[1]);
  if (askedName) {
    const stripped = cleanName(stripPhone(t));
    if (stripped && stripped.length >= 2 && stripped.split(' ').length <= 4 && looksLikeName(stripped)) return stripped;
  }
  return null;
}

// pull everything we can out of one message into the booking record; returns list of slots captured
function fillBooking(session, text, step) {
  const b = session.booking;
  const got = [];
  const svc = matchService(text);
  if (svc) {
    b.serviceId = svc.id;
    got.push('service');
  }
  const br = matchBranch(text);
  if (br) {
    b.branchId = br.id;
    got.push('branch');
  }
  const day = extractDay(text);
  if (day) {
    b.day = day;
    got.push('day');
  }
  const tm = extractTime(text, step === 'time');
  if (tm) {
    b.time = tm;
    got.push('time');
  }
  const ph = extractPhone(text);
  if (ph) {
    b.phone = ph;
    got.push('phone');
  }
  // names: explicit "my name is X" anywhere; a bare answer only at the name step
  const explicit = extractName(text, false);
  if (explicit) {
    b.name = explicit;
    got.push('name');
  } else if (step === 'name' && !svc && !br && !day) {
    const nm = extractName(text, true);
    if (nm && !hasAny(nm, INTENTS.yes)) {
      b.name = nm;
      got.push('name');
    }
  }
  // a bare short answer at a free-text step is accepted as-is
  if (step === 'day' && !b.day && !phoneOnly(text) && text.trim().length <= 30) {
    b.day = text.trim();
    got.push('day');
  }
  if (step === 'time' && !b.time && !phoneOnly(text) && text.trim().length <= 20) {
    b.time = text.trim();
    got.push('time');
  }
  return got;
}
function phoneOnly(text) {
  return !!extractPhone(text) && stripPhone(text).replace(/[^\p{L}\d]/gu, '').length === 0;
}

function nextMissing(b) {
  if (!b.serviceId) return 'service';
  if (!b.branchId) {
    if (clinic.branches.length === 1) b.branchId = clinic.branches[0].id;
    else return 'branch';
  }
  if (!b.day) return 'day';
  if (!b.time) return 'time';
  if (!b.name) return 'name';
  if (!b.phone) return 'phone'; // required: the team confirms by phone, so a booking never completes without it
  return null;
}

// ---------- replies ----------

function greetingReply(session) {
  return L(
    session,
    `${clinic.generic ? 'أهلاً بيك ' + clinic.emoji + ' أنا المساعد الذكي في الديمو ده.' : 'أهلاً بيك في ' + clinic.nameAr + ' ' + clinic.emoji + ' أنا المساعد الذكي للعيادة.'} أقدر أرد على أسئلتك عن الأسعار والفروع والمواعيد، وأحجزلك ميعاد في أقل من دقيقة. اسألني براحتك، بالعربي أو الإنجليزي.`,
    `${clinic.generic ? 'Welcome ' + clinic.emoji + ' I\'m the AI assistant in this demo.' : 'Welcome to ' + clinic.nameEn + ' ' + clinic.emoji + ' I\'m the AI assistant here.'} I can answer questions about prices, branches and hours, and book you an appointment in under a minute. Ask me anything, in English or Arabic.`
  );
}

function nudgeReply(session) {
  return pick(
    [
      L(session, 'أنا معاك 😊 تحب أقولك الأسعار، أحجزلك ميعاد، ولا أقولك على الفروع والمواعيد؟', "I'm right here 😊 Want the prices, a booking, or our branches and hours?"),
      L(session, 'تحت أمرك! اكتبلي اللي محتاجه: أسعار، حجز، فروع، أو مواعيد، وأنا أظبطه فوراً.', 'At your service! Tell me what you need: prices, a booking, branches or hours, and I will sort it right away.'),
    ],
    session.turns
  );
}

function priceReply(session, service) {
  if (service) {
    return L(
      session,
      `${service.ar}: ${clinic.pricesPublished === false ? 'الفريق بيأكدلك السعر حسب حالتك' : service.priceAr}. لو حابب تحجز، قولي "احجز" وأنا أظبطلك ميعاد.`,
      `${cap(service.en)}: ${clinic.pricesPublished === false ? 'the team confirms the price for your case' : service.priceEn}. If you'd like to book, just say "book" and I'll set you up.`
    );
  }
  return L(
    session,
    `${clinic.pricesPublished === false ? 'دي خدماتنا (الفريق بيأكدلك السعر حسب حالتك)' : 'دي أسعارنا'}:\n${servicesListAr()}\n\nولو عايز تحجز كشف أو أي خدمة، قولي "احجز".`,
    `${clinic.pricesPublished === false ? 'Here is what we offer (the team confirms the price for your case)' : 'Here are our prices'}:\n${servicesListEn()}\n\nTo book a consultation or any service, just say "book".`
  );
}

function hoursReply(session) {
  if (clinic.hoursReplyAr && clinic.hoursReplyEn) return L(session, clinic.hoursReplyAr, clinic.hoursReplyEn);
  return L(session, `مواعيد العمل: ${clinic.hoursAr}. تحب أحجزلك ميعاد؟`, `We're open ${clinic.hoursEn}. Want me to book you an appointment?`);
}
function locationReply(session) {
  return L(session, `${clinic.branches.length === 1 ? 'عنواننا' : 'فروعنا'}:\n${branchListAr()}\n\nمواعيد العمل: ${clinic.hoursAr}`, `${clinic.branches.length === 1 ? 'Our address' : 'Our branches'}:\n${branchListEn()}\n\nHours: ${clinic.hoursEn}`);
}

function paymentReply(session) {
  if (clinic.paymentAr && clinic.paymentEn) return L(session, clinic.paymentAr, clinic.paymentEn);
  return pick(
    [
      L(
        session,
        `الحجز مجاني ومن غير أي دفع مقدم ✅ بتحجز ميعادك من هنا، وبتدفع في العيادة بعد ما تخلص، كاش أو كارت. ولو بتسأل عن التقسيط أو التأمين، فريقنا بيراجع شركة التأمين بتاعتك ويأكدلك التفاصيل على التليفون. تحب أحجزلك ميعاد دلوقتي؟`,
        `Booking is free, no prepayment needed ✅ You book your slot here, and pay at the clinic after your visit, cash or card. For installments or insurance, our team checks your provider and confirms the details by phone. Want me to book you now?`
      ),
      L(
        session,
        `مفيش دفع قبل الميعاد خالص. الحجز بيتم هنا مجاناً، والحساب في العيادة بعد الزيارة، كاش أو فيزا زي ما يريحك. التقسيط والتأمين فريقنا بيأكدهم معاك تليفونياً. قولي "احجز" لو حابب تظبط ميعاد.`,
        `No payment before the appointment at all. Booking is free here, and you settle at the clinic after the visit, cash or visa, whatever suits you. Our team confirms installments and insurance with you by phone. Say "book" if you'd like to set a time.`
      ),
    ],
    session.turns
  );
}

function infoReply(session, q, text) {
  if (q === 'payment') return paymentReply(session);
  if (q === 'price') return priceReply(session, matchService(text));
  if (q === 'hours') return hoursReply(session);
  return locationReply(session);
}

function isPaymentQuestion(text) {
  if (/طرق\s+(ال)?حجز|ازاي\s+(اقدر\s+)?(ا)?حجز|كيف\s+(ا)?حجز|ways? to book|how (do|can|to) (i )?book/i.test(norm(text))) return true;
  if (hasAny(text, INTENTS.payment)) return true;
  return hasAny(text, INTENTS.booking) && hasAny(text, INTENTS.methodWords);
}
function infoQuestion(text) {
  if (isPaymentQuestion(text)) return 'payment';
  if (hasAny(text, INTENTS.price)) return 'price';
  if (hasAny(text, INTENTS.hours)) return 'hours';
  if (hasAny(text, INTENTS.location)) return 'location';
  return null;
}
function allInfoQuestions(text) {
  const out = [];
  if (isPaymentQuestion(text)) out.push('payment');
  if (hasAny(text, INTENTS.price)) out.push('price');
  if (hasAny(text, INTENTS.hours)) out.push('hours');
  if (hasAny(text, INTENTS.location)) out.push('location');
  return out;
}

// ---------- callback / escalation flow ----------

function askCbName(session) {
  return L(
    session,
    pick(['اسمك الكريم؟', 'ممكن اسمك الأول؟'], session.turns),
    pick(['May I have your name?', 'What name should the team ask for?'], session.turns)
  );
}
function startCallback(session, kind, lead) {
  if (!lead && (!kind || kind === 'general'))
    lead = L(session, 'أكيد، هظبطلك مكالمة من ' + (clinic.teamAr || 'الفريق') + '.', 'Of course, I will arrange a call from ' + (clinic.teamEn || 'the clinic team') + '.');
  session.flow = 'cb_name';
  session.callback = { kind: kind || 'general' };
  session.booking = {};
  session.bookingStep = null;
  return (lead ? lead + '\n\n' : '') + askCbName(session);
}

function askCbPhone(session) {
  session.flow = 'cb_phone';
  const n = session.callback.name || '';
  return L(session, `تمام يا ${n}! ورقم موبايلك عشان الفريق يكلمك عليه؟`, `Thanks ${n}! And your mobile number so the team can reach you?`);
}

function cbDone(session) {
  const c = session.callback;
  const kind = c.kind;
  const ref = code(kind === 'complaint' ? 'CP' : kind === 'urgent' ? 'UR' : 'CB');
  session.flow = null;
  session.handedOff = true;
  session.callback = {};
  if (kind === 'complaint') {
    return L(
      session,
      `تمام يا ${c.name} ✅ شكوتك اتسجلت برقم ${ref} وتم تصعيدها لـ${clinic.managerAr || 'مدير العيادة'} وهيتم التواصل معاك على ${c.phone} في أقرب وقت. حقك علينا، وهنتأكد إنها تتحل.`,
      `Done, ${c.name} ✅ Your complaint is logged as ${ref} and escalated to ${clinic.managerEn || 'the clinic manager'}, and you will be contacted on ${c.phone} as soon as possible. Thank you for telling us, we'll make sure it gets resolved.`
    );
  }
  if (kind === 'urgent') {
    return L(
      session,
      `اتسجل كحالة عاجلة ✅ رقم ${ref}. فريقنا هيتصل بيك على ${c.phone} فوراً. ومتستناش المكالمة: لو تقدر، تعالى العيادة دلوقتي.`,
      `Logged as urgent ✅ Reference ${ref}. Our team will call you on ${c.phone} right away. Please don't wait for the call: if you can, come to the clinic now.`
    );
  }
  return L(
    session,
    `اتسجل طلبك ✅\nرقم الطلب: ${ref}\nفريق ${clinic.generic ? 'العيادة' : clinic.nameAr} هيتصل بيك على ${c.phone} خلال مواعيد العمل (${clinic.hoursAr}). ولو حابب تحجز ميعاد بنفسك دلوقتي، قولي "احجز".`,
    `Your callback request is in ✅\nReference: ${ref}\nThe ${clinic.generic ? 'clinic' : clinic.nameEn} team will call you on ${c.phone} during working hours (${clinic.hoursEn}). If you'd rather book an appointment yourself right now, just say "book".`
  );
}

function handleCallback(session, text) {
  if (session.flow === 'cb_name' && session.lastWasChip) {
    // The visitor tapped a button instead of typing a name: ask again, and say why.
    return L(session, 'الزرار ده مش اسم 🙂 اكتبلي اسمك الأول (زي: أحمد فتحي).', 'That button is not a name 🙂 Type the first name the team should ask for (e.g. Ahmed Fathy).');
  }
  if (session.flow === 'cb_name') {
    const ph = extractPhone(text);
    const name = extractName(text, true);
    if (ph) session.callback.phone = ph;
    if (name) session.callback.name = name;
    if (!session.callback.name) {
      if (hasAny(text, INTENTS.yes) || hasAny(text, INTENTS.no)) return L(session, 'معلش، محتاج اسمك بس (زي: أحمد فتحي).', 'Sorry, I just need your name (e.g. Ahmed Fathy).');
      session.cbNameFails = (session.cbNameFails || 0) + 1;
      // After a couple of tries, take a short answer that still looks like a name. A chip
      // label, a sentence or a question never becomes the name: the team can ask for it on
      // the call, which is better than a lead card filed under a sentence.
      const retry = cleanName(stripPhone(text));
      const plausible = retry && retry.split(/\s+/).length <= 3 && retry.length <= 40
        && looksLikeName(retry) && !session.lastWasChip && !hasAny(text, INTENTS.exit);
      if (session.cbNameFails >= 2 && plausible) {
        session.callback.name = retry;
        session.cbNameFails = 0;
        return session.callback.phone ? cbDone(session) : askCbPhone(session);
      }
      if (session.cbNameFails >= 3) {
        // Do not block the visitor and do not invent a name: log the callback without one.
        session.cbNameFails = 0;
        return session.callback.phone ? cbDone(session) : askCbPhone(session);
      }
      return L(session, 'معلش، محتاج اسمك بس (زي: أحمد فتحي).', 'Sorry, I just need your name (e.g. Ahmed Fathy).');
    }
    if (session.callback.phone) return cbDone(session);
    return askCbPhone(session);
  }
  if (session.lastWasChip) {
    return L(session, 'الزرار ده مش رقم 🙂 اكتبلي رقم موبايلك بالأرقام (مثال: 01001234567).', 'That button is not a number 🙂 Type your mobile number in digits (e.g. 01001234567).');
  }
  const ph = extractPhone(text);
  if (!ph) {
    return pick(
      [
        L(session, 'ابعتلي رقم الموبايل بالأرقام لو سمحت عشان الفريق يقدر يكلمك (مثال: 01001234567)', 'Please send the mobile number in digits so the team can call you (e.g. 01001234567)'),
        L(session, 'محتاج رقم موبايل كامل عشان الفريق يتصل بيك. اكتبه بالأرقام (مثال: 01001234567)', 'I need a full mobile number so the team can reach you. Type it in digits (e.g. 01001234567)'),
      ],
      session.turns
    );
  }
  session.callback.phone = ph;
  return cbDone(session);
}

// ---------- booking flow ----------

function askFor(session, slot) {
  switch (slot) {
    case 'service':
      return L(session, `تمام! تحجز إيه؟ اختار من خدماتنا:\n${servicesListAr()}`, `Great! What would you like to book?\n${servicesListEn()}`);
    case 'branch':
      return L(session, `عندنا ${branchCountAr()}، أنهي واحد أقربلك؟\n${branchListAr()}`, `We have ${branchCountEn()}, which works for you?\n${branchListEn()}`);
    case 'day':
      return pick(
        [
          L(session, 'أنهي يوم يناسبك؟ (مثلاً: النهارده، بكره، السبت)', 'Which day suits you? (e.g. today, tomorrow, Saturday)'),
          L(session, 'تحب الميعاد يبقى أنهي يوم؟', 'What day works for you?'),
        ],
        session.turns
      );
    case 'time':
      return pick(
        [
          L(session, `وأنهي وقت؟ ${clinic.hoursAr}.`, `And what time? We're open ${clinic.hoursEn}.`),
          L(session, `الساعة كام تريحك؟ ${clinic.hoursAr}.`, `What time works best? We're open ${clinic.hoursEn}.`),
        ],
        session.turns
      );
    case 'name':
      return pick(
        [L(session, 'ممكن اسمك الكريم عشان نسجل الحجز؟', 'May I have your name for the booking?'), L(session, 'اسمك إيه عشان نسجل الحجز؟', 'What name should I put the booking under?')],
        session.turns
      );
    case 'phone':
      return L(session, 'وآخر حاجة: رقم موبايلك عشان الفريق يأكدلك الميعاد؟', 'Last thing: your mobile number so the team can confirm your slot?');
    default:
      return confirmCard(session);
  }
}

function confirmCard(session) {
  const b = session.booking;
  const svc = clinic.services.find((s) => s.id === b.serviceId);
  const br = clinic.branches.find((x) => x.id === b.branchId);
  session.flow = 'confirm';
  return L(
    session,
    `أكدلي الحجز لو سمحت:\n\n👤 ${b.name}${b.phone ? ' (' + b.phone + ')' : ''}\n${clinic.emoji} ${svc ? svc.ar : ''}\n📍 ${br ? br.ar : ''}\n📅 ${b.day} - ${b.time}\n\nصح كده؟ (قولي "أيوه" للتأكيد، أو قولي إيه اللي يتغير)`,
    `Please confirm your booking:\n\n👤 ${b.name}${b.phone ? ' (' + b.phone + ')' : ''}\n${clinic.emoji} ${svc ? cap(svc.en) : ''}\n📍 ${br ? br.en : ''}\n📅 ${b.day} at ${b.time}\n\nIs that right? (say "yes" to confirm, or tell me what to change)`
  );
}

function doneReply(session) {
  const b = session.booking;
  const ref = refCode();
  const held = slots.hold({ branchId: b.branchId, day: b.day, time: b.time, name: b.name, phone: b.phone, ref });
  if (!held.ok) return slotTakenReply(session);
  const br = clinic.branches.find((x) => x.id === b.branchId);
  const svc = clinic.services.find((s) => s.id === b.serviceId);
  session.flow = null;
  session.bookingStep = null;
  session.afterBooking = true;
  session.lastRef = ref;
  const out = L(
    session,
    `تم تسجيل طلب الحجز ✅\nرقم الطلب: ${ref}\n${b.name}، ${svc ? svc.ar : ''} ${dayAr(b.day)} ${timeAr(b.time)}\n${b.phone ? 'فريقنا هيتصل بيك على ' + b.phone + ' للتأكيد قبل الميعاد.' : 'فريقنا هيأكدلك الميعاد هنا على الشات قبل ما ييجي.'} عنوان الفرع: ${br ? br.ar : ''}\nلو محتاج تلغي أو تغير الميعاد في أي وقت، ابعتلي هنا.`,
    `Booking request received ✅\nReference: ${ref}\n${b.name}, ${svc ? cap(svc.en) : ''} ${dayEn(b.day)} at ${b.time}\n${b.phone ? 'Our team will call you on ' + b.phone + ' to confirm before the appointment.' : 'Our team will confirm the appointment with you here in this chat before it.'} Branch address: ${br ? br.en : ''}\nIf you need to cancel or reschedule any time, just message me here.`
  );
  session.booking = {};
  return out;
}

// The slot filled up between the confirm card and the yes. No request is recorded, and the
// patient gets the times that are actually free instead of a reference for a place that is gone.
function slotTakenReply(session) {
  const b = session.booking;
  session.wantedSlot = { branchId: b.branchId, day: b.day, time: b.time, name: b.name, phone: b.phone };
  const alts = slots.alternatives(b.branchId, b.day, b.time, 3);
  session.flow = 'booking';
  session.bookingStep = 'time';
  delete b.time;
  const list = alts.map((a) => a.label).join(' / ');
  if (!list) {
    return L(
      session,
      'الميعاد ده اتملى قبل ما نسجل الطلب 🙏 ومفيش مواعيد فاضية في اليوم ده. تحب أجربلك يوم تاني، أو أكتبك في قائمة الانتظار وأبلغك أول ما حد يلغي؟',
      'That slot filled up before we could record the request 🙏 and there is nothing free left that day. Shall I try another day, or put you on the waiting list and tell you the moment one frees up?'
    );
  }
  return L(
    session,
    `الميعاد ده اتملى قبل ما نسجل الطلب، ومش هسجلك طلب على مكان مش موجود 🙏\nفاضل في نفس اليوم: ${list}\nتحب أنهي واحد؟ أو اكتب "قائمة الانتظار" وأنا أبلغك أول ما حد يلغي.`,
    `That slot filled up before we could record the request, and I will not log a request for a place that is not there 🙏\nStill free that day: ${list}\nWhich one would you like? Or say "waitlist" and I will tell you the moment one frees up.`
  );
}

function waitlistReply(session, w, slot) {
  return L(
    session,
    `تمام، حطيتك في قائمة الانتظار ليوم ${slot.day} الساعة ${slots.label(slot.time)}. مكانك رقم ${w.position}، وأول ما حد يلغي هبلغك هنا على طول.`,
    `Done, you are on the waiting list for ${slot.day} at ${slots.label(slot.time)}. You are number ${w.position}, and the moment someone cancels I will tell you here.`
  );
}

function offerReply(session, offer) {
  const br = clinic.branches.find((x) => x.id === offer.branchId);
  return L(
    session,
    `خبر حلو: ميعاد فاضي دلوقتي في ${br ? br.ar : ''} يوم ${offer.day} الساعة ${slots.label(offer.time)}.\nأحطهولك في طلب حجز؟ قولي "أيوه" وأنا أسجله، أو "لا" أسيبه لحد تاني. العرض ساري ١٠ دقايق.`,
    `Good news: a slot just opened at ${br ? br.en : ''} on ${offer.day} at ${slots.label(offer.time)}.\nShall I log a booking request for it? Say "yes" and I will, or "no" and I will let it go. The offer holds for 10 minutes.`
  );
}

function offerBookedReply(session, offer, ref) {
  const br = clinic.branches.find((x) => x.id === offer.branchId);
  return L(
    session,
    `تم تسجيل طلب الحجز ✅\nرقم الطلب: ${ref}\n${offer.name || ''}، يوم ${offer.day} الساعة ${slots.label(offer.time)}\nفريقنا هيتصل بيك للتأكيد قبل الميعاد. عنوان الفرع: ${br ? br.ar : ''}\nلو محتاج تلغي أو تغير الميعاد، ابعتلي هنا.`,
    `Booking request received ✅\nReference: ${ref}\n${offer.name || ''}, on ${offer.day} at ${slots.label(offer.time)}\nOur team will call you to confirm before the appointment. Branch address: ${br ? br.en : ''}\nIf you need to cancel or move it, just message me here.`
  );
}

function startBooking(session, text) {
  session.flow = 'booking';
  session.booking = {};
  session.flowFails = 0;
  if (session.profile) {
    if (session.profile.name) session.booking.name = session.profile.name;
    if (session.profile.phone) session.booking.phone = session.profile.phone;
  }
  fillBooking(session, text, null);
  return advanceBooking(session);
}

function dayAr(d) { return /^(بكر|النهارد|بعد)/.test(d || '') ? d : 'يوم ' + d; }
function timeAr(t) { return /^الساع/.test(t || '') ? t : 'الساعة ' + t; }
function dayEn(d) { return /^(tomorrow|today|tonight|next|this|the day)/i.test(d || '') ? d : 'on ' + d; }
function advanceBooking(session) {
  const slot = nextMissing(session.booking);
  session.flow = 'booking';
  if (!slot) return confirmCard(session);
  session.bookingStep = slot;
  if (slot === 'service') {
    const b = session.booking || {};
    const have = ['branch', 'day', 'time', 'name', 'phone'].some((k) => b[k]);
    if (have) {
      return L(
        session,
        `تمام، سجلت بياناتك 👍 فاضل بس أعرف تحجز إيه:\n${servicesListAr()}`,
        `Got it, I've saved your details 👍 Just need to know what you'd like to book:\n${servicesListEn()}`
      );
    }
  }
  return askFor(session, slot);
}

function handleBooking(session, text) {
  if (session.flow === 'confirm') {
    const yes = hasAny(text, INTENTS.yes);
    const no = hasAny(text, INTENTS.no);
    if (yes && !no) return doneReply(session);
    const before = JSON.stringify(session.booking);
    fillBooking(session, text, null);
    if (JSON.stringify(session.booking) !== before) return confirmCard(session);
    if (no) {
      session.flow = 'booking';
      return L(session, 'تمام، الحجز ده اتلغى لحد ما تأكد، ومفيش حاجة اتسجلت. إيه اللي عايز تغيره؟ (الخدمة، الفرع، اليوم، الوقت، الاسم أو الرقم) أو قولي "إلغاء" لو مش عايز تحجز.', 'No problem, that booking is cancelled for now and nothing is confirmed. What would you like to change? (service, branch, day, time, name or number), or say "cancel" if you do not want to book.');
    }
    return pick(
      [L(session, 'قولي "أيوه" للتأكيد، أو قولي إيه اللي يتغير.', 'Say "yes" to confirm, or tell me what to change.'), L(session, 'أكدلي بـ "أيوه" أو قولي التعديل.', 'Confirm with "yes" or tell me the change.')],
      session.turns
    );
  }
  const step = session.bookingStep || nextMissing(session.booking);
  if (step === 'phone' && !extractPhone(text)) {
    const skip = hasAny(text, INTENTS.no) || /skip|later|بدون رقم|من غير رقم|مش دلوقتي|بعدين|واتساب|whatsapp|no number|without/i.test(text);
    if (skip) {
      session.phoneSkips = (session.phoneSkips || 0) + 1;
      if (session.phoneSkips >= 2) {
        session.flow = null;
        session.bookingStep = null;
        session.booking = {};
        return startCallback(session, 'general');
      }
      return L(session, 'رقم الموبايل ضروري عشان نسجل الحجز ويأكدلك الفريق الميعاد (مثلاً 01012345678).', 'A mobile number is needed to log the booking so the team can confirm your slot (e.g. 01012345678).');
    }
    const digits = westernDigits(text).replace(/\D/g, '');
    session.flowFails = (session.flowFails || 0) + 1;
    if (digits.length >= 3) return L(session, 'الرقم ده مش مظبوط 🙏 اكتب رقم موبايلك بالكامل (١١ رقم، مثلاً 01012345678).', 'That number looks incomplete. Please type your full mobile number (e.g. 01012345678).');
    if (hasAny(text, INTENTS.yes)) return L(session, 'تمام، اكتبلي رقم موبايلك هنا (مثلاً 01012345678) وأأكدلك الحجز.', 'Great, type your mobile number here (e.g. 01012345678) and I will confirm the booking.');
    return L(session, 'محتاج رقم موبايلك عشان الفريق يأكد الميعاد (مثلاً 01012345678).', 'I need your mobile number so the team can confirm your slot (e.g. 01012345678).');
  }
  const got = fillBooking(session, text, step);
  if (!got.length) {
    session.flowFails = (session.flowFails || 0) + 1;
    if (session.flowFails >= 3) {
      session.flowFails = 0;
      return startCallback(session, 'general', L(session, 'خليني أسهلها عليك: فريقنا يكلمك ويحجزلك بنفسه.', 'Let me make it easy: our team can call you and book it for you.'));
    }
    const again = session.flowFails >= 2;
    if (step === 'service')
      return again
        ? L(session, 'لسه مش لاقي الخدمة دي عندنا 🙏 اختار من القائمة بالاسم أو الرقم، أو اكتب "كشف" ولو عايز تكلم حد من الفريق قولي "أكلم حد".\n' + servicesListAr(), 'I still cannot match that to a service 🙏 Pick one from the list by name or number, say "consultation", or say "talk to someone" for the team.\n' + servicesListEn())
        : L(session, 'دي خدماتنا، اختار واحدة (أو اكتب "كشف" لو مش متأكد):\n' + servicesListAr(), 'Here is what we offer, pick one (or say "consultation" if you are not sure):\n' + servicesListEn());
    if (step === 'branch')
      return again
        ? L(session, 'الرقم ده مش من الفروع 🙏 اكتب رقم الفرع أو اسمه:\n' + branchListAr(), 'That is not one of our branches 🙏 Please type the branch number or name:\n' + branchListEn())
        : L(session, 'أنهي فرع؟ رد برقم الفرع أو اسمه:\n' + branchListAr(), 'Which branch? Reply with the number or name:\n' + branchListEn());
    if (step === 'name' && !hasAny(text, INTENTS.yes) && !hasAny(text, INTENTS.no)) {
      session.nameFails = (session.nameFails || 0) + 1;
      if (session.nameFails === 1)
        return L(session, 'معلش، محتاج اسمك بالكامل عشان أسجله (زي: أحمد فتحي).', 'Sorry, I just need your full name for the booking (e.g. Ahmed Fathy).');
      session.booking.name = cleanName(stripPhone(text)) || String(text || '').trim();
      session.nameFails = 0;
      return advanceBooking(session);
    }
    return askFor(session, step);
  }
  session.flowFails = 0;
  session.nameFails = 0;
  return advanceBooking(session);
}

// ---------- cancel / reschedule flow ----------

function changeRef(text) {
  const m = westernDigits(text).match(/\b[A-Za-z]{2}-?\d{3,5}\b/);
  return m ? m[0].toUpperCase() : null;
}
function startChange(session, kind, text) {
  session.flow = 'chg_who';
  session.change = { kind };
  const ref = changeRef(text);
  const ph = extractPhone(text);
  if (ref) session.change.who = ref;
  else if (ph) session.change.who = ph;
  if (kind === 'reschedule') {
    const day = extractDay(text);
    const tm = extractTime(text, false);
    if (day || tm) session.change.when = [day, tm].filter(Boolean).join(' ');
  }
  return advanceChange(session);
}
function advanceChange(session) {
  const c = session.change;
  if (!c.who) {
    session.flow = 'chg_who';
    return L(
      session,
      c.kind === 'cancel'
        ? 'أكيد، هظبطلك الإلغاء. ابعتلي رقم الحجز (زي DC-1234) أو اسمك ورقم موبايلك اللي حجزت بيه.'
        : 'أكيد، نغير الميعاد. ابعتلي رقم الحجز (زي DC-1234) أو اسمك ورقم موبايلك اللي حجزت بيه.',
      c.kind === 'cancel'
        ? "Of course, let's sort the cancellation. Send me your booking reference (like DC-1234), or your name and the mobile number you booked with."
        : "Of course, let's move it. Send me your booking reference (like DC-1234), or your name and the mobile number you booked with."
    );
  }
  if (c.kind === 'reschedule' && !c.when) {
    session.flow = 'chg_when';
    return L(session, 'تمام. وعايز الميعاد الجديد يبقى أنهي يوم وساعة كام؟', 'Got it. Which new day and time would you like?');
  }
  return changeDone(session);
}
function changeDone(session) {
  const c = session.change;
  const ref = code('CH');
  session.flow = null;
  session.change = {};
  if (c.kind === 'cancel') {
    const rel = slots.cancel(String(c.who || '').trim().toUpperCase());
    const freedAr = rel.released ? (rel.offer ? ' الميعاد اتفضى واتعرض على أول واحد في قائمة الانتظار.' : ' الميعاد اتفضى.') : '';
    const freedEn = rel.released ? (rel.offer ? ' The slot is free again and went to the first patient on its waiting list.' : ' The slot is free again.') : '';
    return L(
      session,
      `تمام ✅ طلب الإلغاء اتسجل برقم ${ref} للحجز (${c.who}).${freedAr} فريقنا هيأكدلك الإلغاء على التليفون. ولو حبيت تحجز ميعاد تاني، قولي "احجز".`,
      `Done ✅ Your cancellation request is logged as ${ref} for booking (${c.who}).${freedEn} Our team will confirm it with you by phone. Whenever you want a new slot, just say "book".`
    );
  }
  return L(
    session,
    `تمام ✅ طلب تغيير الميعاد اتسجل برقم ${ref} (${c.who}) للميعاد الجديد: ${c.when}. فريقنا هيأكدلك الميعاد الجديد على التليفون.`,
    `Done ✅ Your reschedule request is logged as ${ref} (${c.who}) for the new time: ${c.when}. Our team will confirm the new slot with you by phone.`
  );
}
function handleChange(session, text) {
  const c = session.change;
  if (session.flow === 'chg_who') {
    const ref = changeRef(text);
    const ph = extractPhone(text);
    const nm = extractName(text, true);
    if (ref) c.who = ref;
    else if (ph || nm) c.who = [nm, ph].filter(Boolean).join(' ');
    else if (text.trim().length >= 2 && text.trim().length <= 40) c.who = text.trim();
    if (c.kind === 'reschedule') {
      const day = extractDay(text);
      const tm = extractTime(text, false);
      if (day || tm) c.when = [day, tm].filter(Boolean).join(' ');
    }
    return advanceChange(session);
  }
  const day = extractDay(text);
  const tm = extractTime(text, true);
  c.when = [day, tm].filter(Boolean).join(' ') || text.trim().slice(0, 40);
  return advanceChange(session);
}

// ---------- canned replies for non-core intents (no refusals, always steer) ----------

function steer(session) {
  return L(session, 'تحب أقولك الأسعار ولا أحجزلك ميعاد؟', 'Want the prices, or shall I book you a slot?');
}

// ---------- grounded pre-routes: answer honestly instead of misrouting into the booking menu ----------
const HOME_VISIT_RE = /home\s*visits?|زيار[هة]\s*منزلي[هة]|كشف\s*منزلي|تيجوا?\s*(ل)?البيت|تعالوا?\s*(ل)?البيت|ف\s*البيت/;
const ABROAD_RE = /السعودي[هة]|الخليج|الامارات|الكويت|قطر|خارج\s*مصر|برا\s*مصر|بره\s*مصر|\bsaudi\b|\bksa\b|\bgulf\b|\buae\b|\bdubai\b|\bqatar\b|\bkuwait\b|\babroad\b|outside\s*egypt|another\s*country|اوروبا|\beurope\b/i;
const CALL_LATE_RE = /(call|ring|phone|اتصل|اتصال|اكلمكم|أكلمكم).*(3\s*am|الفجر|بالليل|منتصف\s*الليل|متاخر|متأخر|late|midnight|tonight|الليله|الليلة|now|دلوقتي|دلوقتى)/i;
const CALL_ME_RE = /call\s*me|ring\s*me|كلموني|اتصلوا?\s*بي/;

const DAY_FAQ_KW = ['الجمعة', 'الجمعه', 'friday'];
function faqReply(session, text) {
  if (!Array.isArray(clinic.faq)) return null;
  const booking = hasAny(text, INTENTS.booking);
  const hits = clinic.faq.filter((f) => {
    // a booking request that names a day ("احجز يوم الجمعة") must reach the booking flow, not the day FAQ
    if (booking && f.kw.some((k) => DAY_FAQ_KW.includes(norm(k)))) return false;
    return hasAny(text, f.kw);
  });
  if (!hits.length) return null;
  return hits.slice(0, 2).map((f) => L(session, f.ar, f.en)).join('\n\n');
}
const DISCOUNT_KW = ['خصم', 'خصومات', 'تخفيض', 'تخفيضات', 'عروض', 'discount', 'discounts', 'offers', 'promo', 'برومو', 'deal', 'deals'];
const CERT_KW = ['شهادة', 'شهادات', 'شهاده', 'certificate', 'certificates', 'accredited', 'معتمدة', 'معتمده', 'تقرير طبي', 'medical report', 'sick note', 'خطاب'];
const BOOKING_WORDS = ['الحجز', 'حجز', 'احجز', 'booking', 'book', 'reservation', 'appointment'];
const COST_WORDS = ['free', 'مجاني', 'مجانا', 'ببلاش', 'بفلوس', 'فلوس', 'بكام', 'بكم', 'cost', 'charge', 'تكلفة', 'تكلفه'];
function discountReply(session) {
  return L(
    session,
    'العروض والخصومات الحالية الفريق بيأكدها على التليفون لأنها بتتغير 😊 أظبطلك مكالمة منهم؟',
    'The team confirms the current offers and discounts by phone since they change 😊 Shall I arrange a call from them?'
  );
}
function certReply(session) {
  return L(
    session,
    'الفريق بيأكدلك موضوع الشهادات أو التقارير على التليفون حسب اللي محتاجه بالظبط 😊 أظبطلك مكالمة منهم؟',
    'The team confirms certificates or reports on the phone depending on exactly what you need 😊 Shall I arrange a call from them?'
  );
}
function bookingFreeReply(session) {
  if (clinic.paymentAr && clinic.paymentEn) return L(session, clinic.paymentAr, clinic.paymentEn);
  return L(
    session,
    'الحجز من هنا مجاني تماماً ✅ مفيش أي دفع مقدم، والحساب في العيادة بعد ما تخلص. تحب أحجزلك ميعاد؟',
    'Booking here is completely free ✅ no prepayment at all, and you pay at the clinic after your visit. Shall I book you a slot?'
  );
}
function homeVisitReply(session) {
  return L(
    session,
    'بالنسبة للزيارات المنزلية، الفريق بيأكدلك التفاصيل على التليفون حسب الحالة والمنطقة 😊 أظبطلك مكالمة منهم؟',
    'For home visits, the team confirms the details by phone depending on the case and the area 😊 Shall I arrange a call from them?'
  );
}
function abroadReply(session) {
  return L(
    session,
    `فروعنا في القاهرة (${clinic.branches.map((b) => b.ar).join('، ')}) والعلاج بيتم في العيادة نفسها. تقدر تحجز ميعاد لما تكون في مصر، ولا أظبطلك مكالمة من الفريق تستفسر فيها؟`,
    `Our branches are in Cairo (${clinic.branches.map((b) => b.en).join('; ')}) and treatment happens at the clinic itself. You can book a slot for when you are in Egypt, or I can arrange a call with the team. Which works for you?`
  );
}
function callHoursReply(session) {
  if (clinic.callReplyAr && clinic.callReplyEn) return L(session, clinic.callReplyAr, clinic.callReplyEn);
  return L(
    session,
    `المكالمات بتتم في مواعيد العمل (${clinic.hoursAr}) 📞 وأنا موجود على واتساب ٢٤ ساعة: أحجزلك ميعاد دلوقتي، ولا أسجللك مكالمة من الفريق في مواعيد العمل؟`,
    `Calls are taken during working hours (${clinic.hoursEn}) 📞 and I'm here on WhatsApp 24/7: shall I book you a slot now, or log a team callback during working hours?`
  );
}
function preRoute(session, text) {
  const f = faqReply(session, text);
  if (f) return f;
  if (hasAny(text, BOOKING_WORDS) && hasAny(text, COST_WORDS) && !matchService(text) && !hasAny(text, INTENTS.payment)) return bookingFreeReply(session);
  if (hasAny(text, DISCOUNT_KW)) return discountReply(session);
  if (hasAny(text, CERT_KW)) return certReply(session);
  if (HOME_VISIT_RE.test(text)) return homeVisitReply(session);
  if (ABROAD_RE.test(text)) return abroadReply(session);
  if (CALL_LATE_RE.test(text) && !CALL_ME_RE.test(text)) return callHoursReply(session);
  return null;
}

function offTopic(session, kind) {
  const n = session.turns;
  switch (kind) {
    case 'weather':
      return L(
        session,
        `أنا موظف الاستقبال مش نشرة الأخبار 😄 بس أياً كان الجو، أبوابنا مفتوحة ${clinic.hoursAr}. تحب أحجزلك ميعاد؟`,
        `I'm the receptionist, not the weatherman 😄 but whatever the weather, our doors are open ${clinic.hoursEn}. Want me to book you a visit?`
      );
    case 'joke':
      if (!clinic.dental) return L(session, 'أنا أخف دم على الحجز أكتر من النكت 😄 تحب أحجزلك ميعاد؟', 'I am better at booking than at jokes 😄 Want me to find you a slot?');
      return pick(
        [
          L(session, 'مرة واحد راح لدكتور الأسنان وقاله "أنا كل ما آكل حاجة سنانتي تقولي كفاية"، الدكتور قاله "دي مش سنانك، دي ماما" 😄 تحب أحجزلك كشف؟', 'Why did the tooth go to the party? It heard there would be a filling 😄 Want me to book you a visit?'),
          L(session, 'ليه الدكتور بيحب شغله؟ لأن كل الناس بتفتحله قلبها... وبقها كمان 😂 تحب أحجزلك كشف؟', 'What do you call a dentist who also loves appointments? Me 😄 Want me to find you a slot?'),
        ],
        n
      );
    case 'sports':
      return L(session, 'الكورة دي لعشاقها 😄 أنا شغلتي ' + clinic.focusAr + '. تحب أقولك أسعارنا أو أحجزلك ميعاد؟', 'Football is for the fans 😄 my game is ' + clinic.focusEn + '. Want the prices, or shall I book you a slot?');
    case 'politics':
      return L(session, 'خلينا في الأمور الحلوة 😊 أنا هنا عشان ' + clinic.focusAr + '. ' + steer(session), "Let's keep it light 😊 I'm all about " + clinic.focusEn + '. ' + steer(session));
    case 'competitor':
      return L(
        session,
        clinic.pricesPublished === false ? `الفريق بيأكدلك السعر بالظبط حسب حالتك قبل أي علاج 😊 أحجزلك كشف ونبدأ؟` :
        `أسعارنا واضحة ومعلنة:\n${servicesListAr()}\n\nوتقدر تبدأ بكشف ${cpAr()} وتحكم بنفسك. أحجزلك؟`,
        clinic.pricesPublished === false ? `The team confirms the exact price for your case before any treatment 😊 Shall I book a consultation?` :
        `Our prices are open and upfront:\n${servicesListEn()}\n\nYou can start with a consultation ${cpEn()} and judge for yourself. Shall I book you in?`
      );
    case 'insult':
      return L(
        session,
        'حقك عليا لو ضايقتك 🙏 خليني أظبطلك الموضوع: تحب حد من الفريق يكلمك؟ قولي "أكلم حد".',
        'Sorry to hear it 🙏 let me make it right: would you like someone from the team to call you? Just say "talk to someone".'
      );
    case 'injection':
      return L(
        session,
        'هههه حلوة دي 😄 أنا موظف استقبال ' + (clinic.generic ? 'العيادة' : clinic.nameAr) + ' وشغلي الحجز والأسعار والفروع. اسألني في أي حاجة منهم؟',
        `Ha, nice try 😄 I'm the ${clinic.generic ? 'clinic' : clinic.nameEn} assistant, and booking, prices and branches are my thing. Which one can I help with?`
      );
    case 'identity': {
      const teamAr = clinic.teamAr || 'الفريق';
      const teamEn = clinic.teamEn || 'the clinic team';
      const nickAr = clinic.nicknameAr ? ' ' + clinic.nicknameAr : '';
      const nickEn = clinic.nicknameEn ? ' ' + clinic.nicknameEn : '';
      const ctaAr = clinic.ctaAr || 'تحب أحجزلك ميعاد؟';
      const ctaEn = clinic.ctaEn || 'Shall I book you a visit?';
      return L(
        session,
        `أيوه، أنا مساعد ذكي (AI) بيرد باسم ${clinic.generic ? 'العيادة' : clinic.nameAr} 🤖 مش موظف حقيقي، بس بردّ في ثواني ٢٤ ساعة، و${teamAr} بيكمل معاك لما تحتاج.${nickAr} ${ctaAr}`,
        `Yes, I'm an AI assistant for ${clinic.generic ? 'the clinic' : clinic.nameEn} 🤖 not a human receptionist, but I answer in seconds, 24/7, and ${teamEn} takes over whenever you need.${nickEn} ${ctaEn}`
      );
    }
    case 'capabilities':
      return L(
        session,
        'أقدر أحجزلك ميعاد، أقولك أسعار الخدمات، الفروع والمواعيد، أغير أو ألغي حجز، وأسجللك مكالمة من الفريق. تحب نبدأ بإيه؟',
        'I can book you an appointment, share service prices, branches and hours, change or cancel a booking, and arrange a call from the clinic team. Where shall we start?'
      );
    case 'foreign':
      return 'Merci / Gracias / Danke 😊\nنتكلم هنا بالعربي والإنجليزي، اكتبلي بأي منهم وأحجزلك فوراً.\nWe chat here in Arabic and English. Write to me in either and I will book you right away.';
    case 'doctor':
      return L(
        session,
        `الفريق بقيادة ${clinic.doctorAr}. تفاصيل الخبرة والتخصصات فريقنا بيشرحها لك على التليفون، وتقدر تبدأ بكشف ${cpAr()} تقابله فيه. تحب أحجزلك؟`,
        `Our team is led by ${clinic.doctorEn}. The team shares the full background and specialties on the phone, and you can meet the doctor in a consultation ${cpEn()}. Shall I book you in?`
      );
    case 'kids':
      return L(
        session,
        `أكيد، بنرحب بالصغيرين 😊 أحجزلك كشف ${cpAr()} وفريقنا هيأكدلك الدكتور المناسب لسن الطفل. تحب أحجز؟`,
        `Of course, little ones are welcome 😊 I'll book a consultation ${cpEn()} and the team confirms the right doctor for your child's age. Shall I book it?`
      );
    case 'thanks':
      return L(session, 'العفو! أي حاجة تانية تحتاجها أنا هنا 🙏', 'Anytime! Anything else you need, I am here 🙏');
    case 'bye':
      return L(session, `مع السلامة! لما تحتاجنا ابعتلي في أي وقت ${clinic.emoji}`, `Take care! Message me any time you need us ${clinic.emoji}`);
    default:
      return nudgeReply(session);
  }
}

function urgentReply(session, text) {
  const tooth = hasAny(text, ['knocked out', 'knocked', 'وقع', 'اتكسر', 'broke my tooth', 'broken tooth', 'chipped']);
  return startCallback(
    session,
    'urgent',
    L(
      session,
      `ألف سلامة عليك، ده موضوع عاجل ❤️ تعالى أقرب فرع لنا حالاً (${clinic.hoursAr})${tooth ? '، وخلي السنة في لبن بارد أو جوه الخد لحد ما توصل ومتلمسش الجذر' : ''}. ولو في نزيف شديد أو ورم بيصعّب عليك التنفس أو البلع، روح أقرب طوارئ فوراً. أنا بنبه الفريق دلوقتي.`,
      `I'm so sorry, that sounds urgent ❤️ Please come to the nearest branch right away (${clinic.hoursEn})${tooth ? ', and keep the tooth in cold milk or inside your cheek until you arrive, without touching the root' : ''}. If the bleeding is heavy or swelling makes it hard to breathe or swallow, go to the nearest emergency room immediately. I'm alerting the team now.`
    )
  );
}

function medicalReply(session) {
  session.flow = 'cb_name';
  session.callback = { kind: 'medical' };
  session.booking = {};
  session.bookingStep = null;
  // Clinical message: no price, no self-serve booking offer. The team calls and confirms the right doctor.
  return L(
    session,
    `ألف سلامة عليك ❤️ ده سؤال الأفضل ${clinic.doctorAr} يجاوبك عليه بعد ما يعرف حالتك. فريق العيادة هيتصل بيك ويأكدلك الدكتور المناسب لحالتك. الأول، اسمك الكريم؟`,
    `Hope you feel better soon ❤️ ${clinic.doctorEn} is the right person to answer this once he knows your case. The team will call you and confirm the right doctor for you. First, may I have your name?`
  );
}

// A suitability question about a child ("my son is 6, can he get braces?") is clinical: no price, no booking offer.
function kidsClinicalReply(session) {
  session.flow = 'cb_name';
  session.callback = { kind: 'medical' };
  session.booking = {};
  session.bookingStep = null;
  return L(
    session,
    `أكيد، بنرحب بالصغيرين 😊 السؤال ده بيعتمد على سن الطفل وحالته، فالدكتور المختص هو اللي يحدد. فريق العيادة هيتصل بيك ويأكدلك الدكتور المناسب لسنه. الأول، اسمك الكريم؟`,
    `Of course, little ones are welcome 😊 Whether something is right depends on your child's age and case, so the doctor decides. The team will call you and confirm the right doctor for your child's age. First, may I have your name?`
  );
}

function complaintReply(session) {
  return startCallback(
    session,
    'complaint',
    L(
      session,
      `حقك علينا جداً، ومعاك كل الحق تزعل 🙏 أنا بصعّد الموضوع دلوقتي لـ${clinic.managerAr || 'مدير العيادة'}، ومش هسيبك تستنى تاني.`,
      `I'm truly sorry, you have every right to be upset 🙏 I'm escalating this to ${clinic.managerEn || 'the clinic manager'} right now, and you won't be left waiting again.`
    )
  );
}

// ---------- fallback (always helpful) ----------

function fallbackReply(session) {
  return pick(
    [
      L(
        session,
        'تمام 😊 خليني أساعدك بأسرع طريقة: أقدر أقولك الأسعار، أحجزلك ميعاد، أو أوريك الفروع والمواعيد. جرب تكتب "بكام التبييض؟" أو "احجز".',
        'Happy to help 😊 The fastest way: I can share prices, book you an appointment, or show branches and hours. Try "how much is whitening?" or "book".'
      ),
      L(session, 'أنا معاك. قولي تحب نبدأ بإيه: الأسعار، الحجز، ولا الفروع؟', "I'm with you. Where shall we start: prices, a booking, or branches?"),
    ],
    session.turns
  );
}

// refusal-style phrases never get out of the LLM
const REFUSAL_EN = /\b(can['’]?t|cannot|can not|unable to|not able to|don['’]?t know|do not know|not sure|i['’]m sorry,? but|i am sorry,? but|not set up|i shouldn['’]t|won['’]t be able|no idea|not allowed|not permitted|don['’]?t have (that|any|access)|as an ai|i['’]m only|i am only)\b/i;
const REFUSAL_AR = /(ما\s*أقدر|ما\s*اقدر|مش\s*قادر|مقدرش|مش\s*عارف|معرفش|ما\s*أعرف|ما\s*اعرف|آسف|اسف|معلش|مش\s*متابع|لا\s*أستطيع|لا\s*استطيع|غير\s*قادر|مش\s*مسموح|ما\s*ينفع|مش\s*هينفع)/;
function isRefusal(s) {
  return REFUSAL_EN.test(s) || REFUSAL_AR.test(s);
}

async function askLLM(session, text, llm) {
  try {
    let out = await llm(session, text);
    if (out && !isRefusal(out)) return out;
    out = await llm(session, text + '\n\n(Reply helpfully and warmly in one or two short sentences, with no apologies or refusals, then offer prices or a booking.)');
    if (out && !isRefusal(out)) return out;
  } catch (e) {
    /* fall through to templates */
  }
  return null;
}


// ---------- franco / arabizi normalisation ----------
// Latin-script Egyptian Arabic ("3ayez a7gez bokra") is rewritten to Arabic words the matchers already know.
// Only runs on text with no Arabic letters and at least one franco-specific word, so English is never touched.
const FRANCO_STRONG = {
  '3ayez': 'عايز', '3ayz': 'عايز', '3awez': 'عايز', '3awz': 'عايز', 'a3ez': 'عايز', '3ayza': 'عايزة', '3ayeza': 'عايزة', '3awza': 'عايزة',
  'a3raf': 'اعرف', 'a3rf': 'اعرف', 'as3ar': 'اسعار', 'se3r': 'سعر', 'sa3r': 'سعر', 'es3ar': 'اسعار', 'bekam': 'بكام', 'bkam': 'بكام', 'bikam': 'بكام',
  'a7gez': 'احجز', 'a7gz': 'احجز', 'a7gezly': 'احجزلي', 'e7gez': 'احجز', 'ahgez': 'احجز', 'ahgz': 'احجز', 'ha7gez': 'احجز', '7agz': 'حجز', 'e7gezly': 'احجزلي',
  'mo3ad': 'ميعاد', 'mi3ad': 'ميعاد', 'maw3ed': 'ميعاد', 'mi3aad': 'ميعاد',
  'akalem': 'اكلم', 'akallem': 'اكلم', 'akllem': 'اكلم', 'akalm': 'اكلم', 'ekalem': 'اكلم', 'kallemni': 'كلمني',
  '3eyada': 'عيادة', '3eyadah': 'عيادة', '3iyada': 'عيادة', 'doctor': 'دكتور', 'dokotor': 'دكتور', 'doktor': 'دكتور', 'do7tor': 'دكتور',
  'fineer': 'فينير', 'veneer': 'فينير', 'fenir': 'فينير', 'tandeef': 'تنظيف', 'tanzeef': 'تنظيف', 'tandif': 'تنظيف', 'tanzif': 'تنظيف',
  'tabyeed': 'تبييض', 'tabyid': 'تبييض', 'tabyeedh': 'تبييض', 'kashf': 'كشف', 'keshf': 'كشف', 'zra3a': 'زراعة', 'zr3a': 'زراعة', 'zera3a': 'زراعة',
  'ta2weem': 'تقويم', 'ta2wim': 'تقويم', 'taqweem': 'تقويم', '3asab': 'عصب', '7ashw': 'حشو', 'asnan': 'اسنان', 'senan': 'اسنان', 'snan': 'اسنان',
  'bokra': 'بكرة', 'bukra': 'بكرة', 'bokrah': 'بكرة', 'bkra': 'بكرة', 'elnharda': 'النهارده', 'nharda': 'النهارده', 'naharda': 'النهارده',
  'sabt': 'السبت', 'ahad': 'الاحد', 'etnein': 'الاتنين', 'itnin': 'الاتنين', 'talat': 'التلات', 'arba3': 'الاربع', 'khamis': 'الخميس', '5amis': 'الخميس', 'gom3a': 'الجمعة', 'gam3a': 'الجمعة',
  'sa3a': 'ساعة', '3asr': 'العصر', 'maghrib': 'المغرب', 'dohr': 'الضهر', 'duhr': 'الضهر', 'sob7': 'الصبح', 'sabah': 'الصبح', 'saba7': 'الصبح', 'masa': 'مساء', 'masaa': 'مساء', 'leil': 'بالليل', 'layl': 'بالليل', 'lel': 'بالليل', 'subh': 'الصبح', 'bellil': 'بالليل', 'belleil': 'بالليل',
  'aywa': 'ايوه', 'aiwa': 'ايوه', 'ayowa': 'ايوه', 'ayuwa': 'ايوه', 'eywa': 'ايوه', 'tamam': 'تمام', 'tmam': 'تمام', 'la2': 'لا', 'shokran': 'شكرا', 'shukran': 'شكرا',
  'momken': 'ممكن', 'law': 'لو', 'samaht': 'سمحت', 'ezay': 'ازاي', 'feen': 'فين', 'fein': 'فين', 'emta': 'امتى', 'fare3': 'فرع', 'far3': 'فرع',
  '7ad': 'حد', '7aga': 'حاجة', 'mawgood': 'موجود', 'dafa3': 'ادفع', 'fa7s': 'كشف', '2olly': 'قولي', 'olly': 'قولي',
};
const FRANCO_WEAK = { ana: 'انا', men: 'من', el: 'ال', al: 'ال', fe: 'في', 'fi': 'في', '3ala': 'على', w: 'و', 'ma3a': 'مع', 'ba3d': 'بعد', 'a7gez': 'احجز' };
function francoNormalize(text) {
  if (!text || isArabic(text) || !/[a-zA-Z]/.test(text)) return text;
  const phrased = text.replace(/\bmasr\s*(el|al)?\s*gedi[dt]a\b/gi, 'القاهرة الجديدة');
  const parts = phrased.split(/([^A-Za-z0-9']+)/);
  let strong = phrased !== text ? 1 : 0;
  for (const p of parts) if (FRANCO_STRONG[p.toLowerCase()] && !/^(doctor|law|talat|sabt|ahad|sa3a|snan|asnan|senan|momken|kashf)$/.test(p.toLowerCase())) strong++;
  const weakOnlyOk = parts.some((p) => /^(3ayez|3ayz|3awez|3awz|a3ez|3ayza|a3raf|as3ar|bekam|bkam|a7gez|a7gz|akalem|3eyada|bokra|aywa|tamam|mo3ad|fineer|tandeef|tabyeed|kashf)$/i.test(p));
  if (!strong && !weakOnlyOk) return text;
  const out = parts.map((p) => {
    const k = p.toLowerCase();
    if (FRANCO_STRONG[k]) return FRANCO_STRONG[k];
    if (FRANCO_WEAK[k]) return FRANCO_WEAK[k];
    return p;
  });
  // "ال" + space + word -> glue ("el 3eyada" -> "العيادة")
  return out
    .join('')
    .replace(/(^|\s)ال\s+(?=ال|ب)/g, '$1')
    .replace(/(^|\s)ال\s+(?=[\u0600-\u06FF])/g, '$1ال');
}

// ---------- main entry ----------

function detectLang(session, text) {
  const hasAr = isArabic(text);
  const hasEn = /[a-zA-Z]/.test(text);
  const francoWords = ['bekam', 'bkam', '3ayez', '3awez', 'momken', '3eyada', 'mo3ad', 'senan', 'asnan', 'akalem', 'akallim', 'etsele', '7aga', 'a7gz'];
  const franco =
    !hasAr &&
    hasEn &&
    ((/([a-zA-Z]+[2357][a-zA-Z]+|[2357][a-zA-Z]{2,})/.test(text) && !/\b\d{1,2}\s?(am|pm)\b/i.test(text)) || hasAny(text, francoWords));
  const wantsAr = hasAr || franco;
  if (!session.lang) session.lang = wantsAr ? 'ar' : 'en';
  else if (wantsAr && session.lang !== 'ar') session.lang = 'ar';
  else if (hasEn && !wantsAr && session.lang !== 'en' && (!session.flow || text.length >= 15)) session.lang = 'en';
}

async function handleMessage(session, rawText, llm, opts) {
  const origText = (rawText || '').trim();
  // A tapped chip or a suggested reply is a button label, not an answer. It can start a
  // flow or ask a question, but it never lands in a lead field: the visitor did not type it.
  session.lastWasChip = !!(opts && opts.source === 'chip');
  const text = francoNormalize(origText);
  if (!text) {
    if (!session.lang) session.lang = 'ar';
    return { session, replies: [nudgeReply(session)] };
  }
  const replies = [];
  const push = (r) => r && replies.push(r);
  detectLang(session, origText);
  if (text !== origText) session.lang = 'ar';
  session.turns += 1;

  // A slot freed for this patient comes before anything else they typed.
  if (!session.flow && session.waitToken) {
    const offer = slots.offerFor(session.waitToken);
    if (offer) {
      session.pendingSlot = offer;
      session.flow = 'offer';
      return { session, replies: [offerReply(session, offer)] };
    }
  }

  // "put me on the waiting list" for the slot they just failed to get.
  if (WAITLIST_RE.test(text) && session.wantedSlot && !session.waitToken && session.flow !== 'offer') {
    const slot = session.wantedSlot;
    const w = slots.joinWaitlist(slot);
    session.waitToken = w.token;
    session.wantedSlot = null;
    session.flow = null;
    session.booking = {};
    session.bookingStep = null;
    return { session, replies: [waitlistReply(session, w, slot)] };
  }

  let inCallback = session.flow === 'cb_name' || session.flow === 'cb_phone';
  if (inCallback && !extractPhone(text)) {
    // never trap the user: a different request, or a second non-answer, leaves the callback flow
    const other =
      hasAny(text, [...INTENTS.booking, ...INTENTS.price, ...INTENTS.hours, ...INTENTS.location, ...INTENTS.greeting, ...INTENTS.payment, ...INTENTS.cancel, ...INTENTS.reschedule, ...INTENTS.doctor, ...INTENTS.kids]) ||
      !!matchService(text);
    const noContent = !/[\p{L}\d]/u.test(text);
    if (!noContent) session.cbMisses = (session.cbMisses || 0) + 1;
    if ((other && !noContent) || (session.flow === 'cb_phone' && session.cbMisses >= 3)) {
      session.flow = null;
      session.callback = {};
      session.cbMisses = 0;
      inCallback = false;
    }
  } else if (inCallback) {
    session.cbMisses = 0;
  }
  const urgent = hasAny(text, INTENTS.urgent);
  const complaint = hasAny(text, INTENTS.complaint);
  const injection = hasAny(text, INTENTS.injection);

  // hard-priority intents interrupt anything, including booking flows
  if (!inCallback && !session.flow && /(talk|speak|chat) (to|with) (the |a |your )?(doctor|dr\b)|اكلم (ال)?(دكتور|دكتوره)|اتكلم (مع|ل)(ال)?(دكتور|دكتوره)/i.test(norm(text))) {
    push(startCallback(session, 'general', L(session, 'أكيد، هظبطلك مكالمة مع الدكتور من خلال الفريق.', 'Of course, I will arrange for the team to set up a call with the doctor.')));
    return { session, replies };
  }
  if (urgent && !inCallback) {
    session.flowFails = 0;
    push(urgentReply(session, text));
    return { session, replies };
  }
  if (complaint && !injection && !inCallback) {
    push(complaintReply(session));
    return { session, replies };
  }

  if (inCallback) {
    if (/[\p{L}\d]/u.test(text) && hasAny(text, INTENTS.exit) && !extractPhone(text)) {
      session.flow = null;
      session.callback = {};
      push(L(session, 'مفيش مشكلة 😊 لو احتجت حاجة أنا هنا.', 'No problem 😊 I am here whenever you need me.'));
      return { session, replies };
    }
    push(handleCallback(session, text));
    return { session, replies };
  }

  if (session.flow === 'offer') {
    const offer = session.pendingSlot;
    if (offer && hasAny(text, INTENTS.yes) && !hasAny(text, INTENTS.no)) {
      const ref = refCode();
      const acc = slots.acceptOffer(offer.token, ref);
      session.flow = null;
      session.pendingSlot = null;
      session.waitToken = null;
      if (acc.ok) return { session, replies: [offerBookedReply(session, offer, ref)] };
      return {
        session,
        replies: [
          L(session, 'الميعاد ده اتحجز في نفس الثانية 🙏 هرجعك قائمة الانتظار وأبلغك أول ما يفضى غيره.', 'That slot went in the same second 🙏 I will keep you on the waiting list and tell you when another one frees up.'),
        ],
      };
    }
    if (offer && hasAny(text, INTENTS.no)) {
      slots.dropOffer(offer.token);
      session.flow = null;
      session.pendingSlot = null;
      session.waitToken = null;
      return {
        session,
        replies: [L(session, 'تمام، سيبت الميعاد لحد تاني 😊 لو حبيت أحجزلك في وقت تاني قولي "احجز".', 'No problem, I let that slot go 😊 Say "book" whenever you want a different time.')],
      };
    }
    session.flow = null;
  }

  if (session.flow === 'chg_who' || session.flow === 'chg_when') {
    if (hasAny(text, INTENTS.exit)) {
      session.flow = null;
      session.change = {};
      push(L(session, 'تمام، سيبنا الميعاد زي ما هو 😊', 'No problem, I left the appointment as it is 😊'));
      return { session, replies };
    }
    push(handleChange(session, text));
    return { session, replies };
  }

  if (session.flow === 'booking' || session.flow === 'confirm') {
    if (hasAny(text, INTENTS.exit) && !hasAny(text, INTENTS.yes)) {
      session.flow = null;
      session.booking = {};
      session.bookingStep = null;
      push(L(session, 'مفيش مشكلة، سيبنا الحجز 😊 لو حبيت تكمل قولي "احجز".', 'No problem, I stopped the booking 😊 Say "book" any time you want to continue.'));
      return { session, replies };
    }
    const humanAsk = hasAny(text, INTENTS.human) && !extractPhone(text) && !matchService(text) && !extractDay(text) && session.flow !== 'confirm';
    if (humanAsk) {
      push(startCallback(session, 'general'));
      return { session, replies };
    }
    if (hasAny(text, INTENTS.medical)) {
      push(medicalReply(session));
      return { session, replies };
    }
    // an informational question gets answered, then the flow resumes
    const infosMid = allInfoQuestions(text);
    if (infosMid.length && questionLike(text)) {
      const carries = !!(matchBranch(text) || extractDay(text) || extractTime(text, false) || extractPhone(text));
      if (!carries || infosMid.includes('price') || infosMid.includes('payment')) {
        const svc = matchService(text);
        for (const q of infosMid) push(infoReply(session, q, text));
        if (infosMid.includes('price') && svc && !session.booking.serviceId) session.booking.serviceId = svc.id;
        push(session.flow === 'confirm' ? confirmCard(session) : advanceBooking(session));
        return { session, replies };
      }
    }
    push(handleBooking(session, text));
    return { session, replies };
  }

  // ---- no flow: remember any name/phone volunteered so a later booking never asks twice ----
  {
    const pn = extractName(text, false);
    const pp = extractPhone(text);
    session.profile = session.profile || {};
    if (pn) session.profile.name = pn;
    if (pp) session.profile.phone = pp;
  }

  // ---- no flow: classify ----
  // A clinical suitability question about a child ("my son is 6, can he get braces?") must never be
  // answered with a price and a booking offer. The team confirms what is right for the child's age.
  const KIDS_SUIT = /\b(can (he|she|they|my|a|the)|is (it|he|she) (ok|safe|fine)|suitable|too young|old enough|what age|at what age|age)\b|ينفع|مناسب|السن|عمره|عمرها|كام سنه|سنه كام/i;
  const kidsSuitability = hasAny(text, INTENTS.kids) && (KIDS_SUIT.test(text) || /\b\d{1,2}\b/.test(text));
  const wantsCancel = hasAny(text, INTENTS.cancel);
  const wantsMove = hasAny(text, INTENTS.reschedule) && hasAny(text, ['ميعاد', 'موعد', 'حجز', 'appointment', 'booking', 'reservation', 'visit']);
  const wantsBook = hasAny(text, INTENTS.booking) || (!!matchService(text) && hasAny(text, ['i want', 'i need', "i'd like", 'i would like', 'عايز', 'عايزه', 'عاوز', 'عاوزه', 'محتاج', 'محتاجه']) && !hasAny(text, INTENTS.price));

  if (wantsBook || wantsCancel || wantsMove) session.afterBooking = false;
  if (session.afterBooking) {
    const explicit = wantsBook || wantsCancel || wantsMove || hasAny(text, INTENTS.human) || allInfoQuestions(text).length || matchService(text);
    if (!explicit) {
      push(L(session, `تمام ✅ طلبك مسجل${session.lastRef ? ' برقم ' + session.lastRef : ''} وفريقنا هيتصل بيك للتأكيد قريب. لو عايز تلغي أو تغير الميعاد، ابعتلي هنا في أي وقت.`, `All set ✅ your request is logged${session.lastRef ? ' as ' + session.lastRef : ''} and the team will call to confirm shortly. If you need to cancel or change the time, just message me here.`));
      return { session, replies };
    }
    session.afterBooking = false;
  }
  const pre = preRoute(session, text);
  if (pre) {
    push(pre);
  } else if (injection) {
    push(offTopic(session, 'injection'));
  } else if (wantsCancel || wantsMove) {
    push(startChange(session, wantsCancel ? 'cancel' : 'reschedule', text));
  } else if (FRENCH_RE.test(text) || OTHER_LANG_RE.test(text)) {
    push(offTopic(session, 'foreign'));
  } else if (hasAny(text, INTENTS.identity)) {
    push(offTopic(session, 'identity'));
  } else if (hasAny(text, INTENTS.insult)) {
    push(offTopic(session, 'insult'));
  } else if (hasAny(text, INTENTS.medical) && !wantsBook) {
    push(medicalReply(session));
  } else {
    const infos = allInfoQuestions(text);
    const svc = matchService(text);
    if (wantsBook || (session.pendingOffer === 'book' && hasAny(text, INTENTS.yes) && !infos.length)) {
      // answer simultaneous questions first, then keep booking with whatever slots the message already carries
      for (const q of infos) {
        if (q === 'price') push(priceReply(session, svc));
        else push(infoReply(session, q, text));
      }
      push(startBooking(session, text));
    } else if (infos.length >= 2) {
      for (const q of infos) push(infoReply(session, q, text));
    } else if (infos.length === 1) {
      push(infoReply(session, infos[0], text));
    } else if (kidsSuitability) {
      push(kidsClinicalReply(session));
    } else if (svc && (svc.id !== 'consult' || hasAny(text, INTENTS.price))) {
      push(priceReply(session, svc));
    } else if (hasAny(text, INTENTS.doctor)) {
      push(offTopic(session, 'doctor'));
    } else if (hasAny(text, INTENTS.kids)) {
      push(offTopic(session, 'kids'));
    } else if (hasAny(text, INTENTS.human)) {
      push(startCallback(session, 'general'));
    } else if (hasAny(text, INTENTS.capabilities)) {
      push(offTopic(session, 'capabilities'));
    } else if (hasAny(text, INTENTS.thanks)) {
      push(offTopic(session, 'thanks'));
    } else if (hasAny(text, INTENTS.bye)) {
      push(offTopic(session, 'bye'));
    } else if (hasAny(text, INTENTS.competitor)) {
      push(offTopic(session, 'competitor'));
    } else if (hasAny(text, INTENTS.joke)) {
      push(offTopic(session, 'joke'));
    } else if (hasAny(text, INTENTS.weather) && text.length < 80) {
      push(offTopic(session, 'weather'));
    } else if (hasAny(text, INTENTS.sports)) {
      push(offTopic(session, 'sports'));
    } else if (hasAny(text, INTENTS.politics)) {
      push(offTopic(session, 'politics'));
    } else if (hasAny(text, INTENTS.greeting) && session.turns <= 1) {
      push(greetingReply(session));
    } else if (hasAny(text, INTENTS.greeting) && text.length < 25) {
      push(
        pick(
          [
            L(session, 'أهلاً بيك تاني 😊 تحب أقولك الأسعار ولا أحجزلك ميعاد؟', 'Hi again 😊 Want the prices, or shall I book you a slot?'),
            L(session, 'أهلاً! أنا معاك، محتاج إيه؟', "Hello! I'm with you, what do you need?"),
          ],
          session.turns
        )
      );
    } else if (llm) {
      const out = await askLLM(session, text, llm);
      push(out || fallbackReply(session));
    } else {
      push(fallbackReply(session));
    }
  }

  const last = replies[replies.length - 1] || '';
  session.pendingOffer = /Shall I book|shall I book|Want me to book|want me to book|"book"|"احجز"|أحجزلك|أحجز؟/.test(last) ? 'book' : null;
  return { session, replies };
}

module.exports = { handleMessage, newSession, isRefusal, slots };
