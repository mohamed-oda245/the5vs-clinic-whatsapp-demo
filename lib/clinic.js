// Demo clinic configuration. Everything here is editable per-client:
// clone the file, change the content, and the bot becomes that clinic's assistant.
// Values can be overridden with environment variables where noted.

const defaultClinic = {
  slug: 'default', generic: true, titleEn: 'the5vs Clinic Assistant - live demo', emoji: '🦷', dental: true, typeEn: 'dental clinic', city: 'Cairo',
  focusAr: 'الأسنان والابتسامة', focusEn: 'teeth and smiles',
  chips: ['بكام الفينير؟ 💰','عايز أحجز ميعاد 📅','ضرسي بيوجعني 😖','عايز أكلم حد من العيادة 👤','Do you speak English?'],
  footerEn: 'Interactive demo built by the5vs - this is a simulation, not a real clinic',
  nameAr: process.env.CLINIC_NAME_AR || 'مساعد the5vs للعيادات',
  nameEn: process.env.CLINIC_NAME_EN || 'the5vs Clinic Assistant',
  doctorAr: process.env.CLINIC_DOCTOR_AR || 'د. كريم',
  doctorEn: process.env.CLINIC_DOCTOR_EN || 'Dr. Karim',
  teamAr: 'فريق العيادة',
  teamEn: 'the clinic team',
  nicknameAr: '',
  nicknameEn: '',
  ctaAr: 'تحب أحجزلك ميعاد؟',
  ctaEn: 'Shall I book you a visit?',
  managerAr: 'مدير العيادة',
  managerEn: 'the clinic manager',

  services: [
    {
      id: 'consult',
      ar: 'كشف',
      en: 'consultation',
      priceAr: '٣٠٠ جنيه',
      priceEn: 'EGP 300',
      keywords: ['كشف', 'consultation', 'checkup', 'check', 'فحص'],
    },
    {
      id: 'cleaning',
      ar: 'تنظيف الأسنان',
      en: 'cleaning',
      priceAr: '٨٠٠ جنيه',
      priceEn: 'EGP 800',
      keywords: ['cleening', 'تنظيف', 'تلميع', 'جير', 'cleaning', 'clean', 'polish'],
    },
    {
      id: 'whitening',
      ar: 'تبييض الأسنان',
      en: 'whitening',
      priceAr: '٣٥٠٠ جنيه',
      priceEn: 'EGP 3,500',
      keywords: ['تبيض', 'تبييض', 'بياض', 'whitening', 'whiten', 'bleaching'],
    },
    {
      id: 'veneers',
      ar: 'الفينير',
      en: 'veneers',
      priceAr: 'تبدأ من ٤٥٠٠ جنيه للسن الواحد',
      priceEn: 'from EGP 4,500 per tooth',
      keywords: ['فينير', 'فينيرز', 'veneer', 'veneers', 'ابتسامة', 'هوليوود', 'hollywood'],
    },
    {
      id: 'implant',
      ar: 'زراعة الأسنان',
      en: 'implants',
      priceAr: 'تبدأ من ١٨٠٠٠ جنيه',
      priceEn: 'from EGP 18,000',
      keywords: ['زراعة', 'زرع', 'implant', 'implants', 'غرسة'],
    },
    {
      id: 'braces',
      ar: 'تقويم الأسنان',
      en: 'braces',
      priceAr: 'تبدأ من ٢٥٠٠٠ جنيه',
      priceEn: 'from EGP 25,000',
      keywords: ['تقويم', 'braces', 'orthodont', 'invisalign', 'aligner', 'aligners', 'انفزلاين'],
    },
  ],

  branches: [
    {
      id: 'nasr',
      ar: 'مدينة نصر - ٢٥ شارع عباس العقاد',
      en: 'Nasr City - 25 Abbas El Akkad St.',
      keywords: ['نصر', 'nasr', 'عباس', 'abbas'],
    },
    {
      id: 'tagamo',
      ar: 'التجمع الخامس - شارع التسعين الشمالي',
      en: 'New Cairo - North 90th St.',
      keywords: ['تجمع', 'تجمع الخامس', 'القاهرة الجديدة', 'tagamo', 'new cairo', 'fifth settlement', '90th', 'التسعين'],
    },
  ],

  hoursAr: 'يومياً من ١٠ صباحاً لـ ١٠ مساءً، ما عدا الجمعة من ٢ الظهر لـ ١٠ مساءً',
  hoursEn: 'Daily 10 AM - 10 PM, Fridays 2 PM - 10 PM',

  bookingRefPrefix: 'DC',
};

const { AsyncLocalStorage } = require('async_hooks');
const als = new AsyncLocalStorage();
let registry = { default: defaultClinic };
try { registry = Object.assign(registry, require('./clinics')); } catch (e) { /* no per-business configs */ }
const clinic = new Proxy({}, {
  get(_t, k) { const c = als.getStore() || defaultClinic; return c[k]; },
  has(_t, k) { const c = als.getStore() || defaultClinic; return k in c; },
});
function getClinic(slug) { return registry[slug] || null; }
function withClinic(slug, fn) { const c = registry[slug] || defaultClinic; return als.run(c, fn); }
module.exports = { clinic, getClinic, withClinic, defaultClinic };
