// Objection handling for the demo. Never invents prices; never says "I can't / I don't know".
const AR = (t) => /[\u0600-\u06FF]/.test(t);
function objection(text, c, session) {
  if (session && session.flow) return null; // inside a booking flow, the engine owns the turn
  const t = String(text).toLowerCase();
  const ar = AR(text);
  const biz = ar ? c.nameAr : c.nameEn;
  const slot = c.dental === false && c.typeEn && /academy/.test(c.typeEn)
    ? { ar: 'اختبار تحديد المستوى المجاني', en: 'the free placement test' }
    : c.typeEn && /real estate/.test(c.typeEn)
      ? { ar: 'معاينة', en: 'a viewing' }
      : { ar: 'ميعاد استشارة', en: 'a consultation slot' };
  if (/academy/.test(c.typeEn || '') && /شيفت|نايت شيفت|night shift|shift work|بشتغل بالليل|بشتغل ليل|work nights|after work|بعد الشغل/.test(t)) {
    return ar
      ? [`مفهوم، كتير من الطلبة شغالين بنظام الشيفتات 👌 الفريق بيظبطلك مواعيد الفصول (أونلاين لايف أو في الفرع) على حسب شغلك. اكتبلي أنسب أوقات عندك وأسيبها للفريق يأكدها معاك، وأحجزلك اختبار تحديد المستوى المجاني في الوقت اللي يريحك؟`]
      : [`Understood, many students work shifts. The team arranges class times (live online or at the branch) around your schedule. Tell me the times that suit you and the team will confirm them with you. Shall I book the free placement test at a time that works for you?`];
  }
  const toks = t.split(/[^a-z0-9\u0600-\u06FF]+/).filter(Boolean);
  // token match for the غالي family so شغالين (open/working) never fires the expensive objection
  const expensive = toks.some((w) => ['غالي', 'غاليه', 'غالية'].includes(w)) || /مبالغ|اغلى|أغلى|too expensive|expensive|too much|pricey|cheaper|اقل سعر|أقل سعر/.test(t);
  if (expensive && !/بكام|كام سعر/.test(t.replace(/غالي/g, ''))) {
    return ar
      ? [`فاهم إن السعر مهم في القرار 👍 الفريق في ${biz} بيراجع معاك الخيارات المتاحة وبيقولك السعر المناسب لحالتك بالظبط من غير أي التزام. تحب أحجزلك ${slot.ar} عشان تعرف الصورة كاملة؟`]
      : [`Fair point, price matters. The team at ${biz} will go through the options with you and confirm the exact price for your case, no commitment. Shall I book ${slot.en} so you see the full picture?`];
  }
  if (/هفكر|هرجعلك|هرد عليك|بعدين|مش دلوقتي|let me think|i'?ll think|think about it|maybe later|not now|get back to you/.test(t)) {
    return ar
      ? [`طبعاً، خد وقتك 🌿 عشان متبدأش من الأول: ابعتلي اسمك ورقمك وأنا أبعتلك ملخص بكل اللي اتكلمنا فيه وأقترح ميعاد قريب. أحجزلك ${slot.ar} بكرة ولا بعد بكرة؟`]
      : [`Of course, take your time. So you don't start over, send me your name and number and I'll send a short summary of what we covered with a suggested time. Should I pencil in ${slot.en} for tomorrow or the day after?`];
  }
  if (/حد تاني|مكان تاني|منافس|عند غيركم|عندهم أرخص|عندهم ارخص|another (clinic|academy|place|company)|competitor|somewhere else|compare/.test(t)) {
    return ar
      ? [`حقك تقارن، ده قرار مهم 👌 اللي بنقدر نقدمهولك: تفاصيل واضحة عن الخدمة، وفريق بيرد عليك مباشرة، و${slot.ar} من غير التزام عشان تقارن وإنت شايف بنفسك. أحجزهولك؟`]
      : [`You should compare, it's an important decision. What we offer: clear details on the service, a team that answers you directly, and ${slot.en} with no commitment so you can compare for yourself. Shall I book it?`];
  }
  if (/مش واثق|مش متأكد|ضمان|هل انتو (حقيقيين|موثوقين)|can i trust|guarantee|is it legit|reviews|how do i know/.test(t)) {
    return ar
      ? [`سؤال مهم 🙏 أنا مساعد ذكي بيرد باسم ${biz}، وأي حاجة بتتفق عليها بتتأكد من الفريق نفسه قبل ما تتعمد. تحب أوصلك بحد من الفريق دلوقتي يرد عليك بنفسه؟`]
      : [`Good question. I'm an AI assistant answering for ${biz}, and anything we agree on is confirmed by the team itself before it's final. Would you like me to connect you with a team member to answer you directly?`];
  }
  return null;
}
module.exports = { objection };
