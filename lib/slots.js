// Slot inventory for the demo assistant.
//
// What it does: keeps how many places are left at each (branch, day, time), refuses a
// booking request when the slot is full, frees the slot on a cancellation, and hands a freed
// slot to the first person on that slot's waiting list as a time-limited offer.
//
// Why it is built this way: the old flow minted a reference for any time the patient named,
// so two conversations could log a request for the same slot and both got a reference. A
// reference is only worth something if the write that produced it could have failed. hold() is that
// write: it reads the free count and adds the booking in one synchronous step, so in one
// Node process a lost race returns { ok: false, reason: 'taken' } instead of a second card.
//
// Behind a real calendar the same call has to be a conditional write: a unique index on
// (slot_id, seat) or an UPDATE ... WHERE seats_taken < capacity returning the row. The
// engine treats a false from hold() as "that slot just went" either way, so the swap is
// confined to this file.

const DEFAULT_CAPACITY = Number(process.env.CLINIC_SLOT_CAPACITY || 3);
const OFFER_TTL_MS = Number(process.env.CLINIC_OFFER_TTL_MS || 10 * 60 * 1000);

const state = {
  seats: new Map(), // slotKey -> Set of booking refs
  bookings: new Map(), // ref -> { branchId, day, time, key, name, phone }
  waitlist: new Map(), // slotKey -> [{ name, phone, token, at }]
  offers: new Map(), // token -> { token, key, branchId, day, time, name, phone, expiresAt }
  counters: { held: 0, refused: 0, released: 0, offers: 0, accepted: 0, expired: 0 },
};

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';

function norm(value) {
  return String(value == null ? '' : value)
    .toLowerCase()
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

// "5 pm", "5:30 pm", "٦ مساءً", "5 el 3asr", "at 17:00" -> "17:00".
// Anything it cannot read is kept as normalised text, so two spellings of the same time
// are only merged when they are recognisably the same time. A real calendar would store
// an id, not a string.
function timeKey(raw) {
  const t = norm(raw);
  const m = t.match(/(\d{1,2})(?::(\d{2}))?/);
  if (!m) return t;
  let hh = Number(m[1]);
  const mm = Number(m[2] || 0);
  if (hh > 23 || mm > 59) return t;
  const pm = /(pm|p\.m|مساء|مساءا|بعد الضهر|الضهر|العصر|عصرا|المغرب|بالليل|el 3asr|el 3asr|3asr|b3d el dohr|evening|afternoon)/.test(t);
  const am = /(am|a\.m|صباح|صباحا|الصبح|morning)/.test(t);
  if (pm && hh < 12) hh += 12;
  if (am && hh === 12) hh = 0;
  if (!pm && !am && hh < 10) hh += 12; // "5" at a clinic that opens at 10 means 5 PM
  return String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}

const DAY_MAP = {
  'بكره': 'tomorrow', 'غدا': 'tomorrow', 'النهارده': 'today', 'النهاردة': 'today', 'today': 'today',
  'tomorrow': 'tomorrow', 'بعد بكره': 'day-after', 'day after tomorrow': 'day-after',
};

function dayKey(raw) {
  const t = norm(raw);
  if (DAY_MAP[t]) return DAY_MAP[t];
  const m = t.match(/(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?/);
  if (m) return m[0];
  return t;
}

function slotKey(branchId, day, time) {
  return `${branchId || 'any'}|${dayKey(day)}|${timeKey(time)}`;
}

function label(time) {
  const t = timeKey(time);
  const m = t.match(/^(\d{2}):(\d{2})$/);
  if (!m) return String(time);
  const hh = Number(m[1]);
  const suffix = hh >= 12 ? 'PM' : 'AM';
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${h12}${m[2] === '00' ? '' : ':' + m[2]} ${suffix}`;
}

function freeSeats(key, capacity) {
  const cap = capacity == null ? DEFAULT_CAPACITY : Number(capacity);
  return Math.max(0, cap - (state.seats.get(key) || new Set()).size);
}

// The conditional write. Returns ok:false rather than throwing when the slot is full.
function hold({ branchId, day, time, name, phone, ref, capacity }) {
  const key = slotKey(branchId, day, time);
  if (freeSeats(key, capacity) < 1) {
    state.counters.refused += 1;
    return { ok: false, reason: 'taken', key, free: 0 };
  }
  const seat = state.seats.get(key) || new Set();
  seat.add(ref);
  state.seats.set(key, seat);
  state.bookings.set(ref, { branchId, day, time, key, name, phone });
  state.counters.held += 1;
  return { ok: true, key, free: freeSeats(key, capacity) };
}

// Free the slot and, if anyone is waiting, turn it into an offer for the first of them.
function cancel(ref) {
  const booking = state.bookings.get(ref);
  if (!booking) return { released: false, reason: 'unknown-ref' };
  const seat = state.seats.get(booking.key);
  if (seat) seat.delete(ref);
  state.bookings.delete(ref);
  state.counters.released += 1;
  const offer = offerNext(booking.key);
  return { released: true, key: booking.key, offer };
}

function offerNext(key) {
  const queue = state.waitlist.get(key);
  if (!queue || !queue.length) return null;
  const next = queue.shift();
  if (!queue.length) state.waitlist.delete(key);
  const offer = {
    token: next.token,
    key,
    branchId: key.split('|')[0],
    day: key.split('|')[1],
    time: key.split('|')[2],
    name: next.name,
    phone: next.phone,
    expiresAt: Date.now() + OFFER_TTL_MS,
  };
  state.offers.set(offer.token, offer);
  state.counters.offers += 1;
  return offer;
}

function joinWaitlist({ branchId, day, time, name, phone }) {
  const key = slotKey(branchId, day, time);
  const token = 'w' + Math.random().toString(36).slice(2, 10);
  const queue = state.waitlist.get(key) || [];
  queue.push({ name, phone, token, at: Date.now() });
  state.waitlist.set(key, queue);
  return { token, position: queue.length, key };
}

function offerFor(token) {
  const offer = token ? state.offers.get(token) : null;
  if (!offer) return null;
  if (offer.expiresAt <= Date.now()) {
    state.offers.delete(token);
    state.counters.expired += 1;
    return null;
  }
  return offer;
}

function dropOffer(token) {
  return state.offers.delete(token);
}

// Take the offered seat. The offer holds nothing until this call, so a slot freed while the
// offer was open can still be taken by someone else; that is what the second check is for.
function acceptOffer(token, ref) {
  const offer = offerFor(token);
  if (!offer) return { ok: false, reason: 'expired' };
  const held = hold({ branchId: offer.branchId, day: offer.day, time: offer.time, name: offer.name, phone: offer.phone, ref });
  state.offers.delete(token);
  if (!held.ok) return { ok: false, reason: 'taken' };
  state.counters.accepted += 1;
  return { ok: true, key: offer.key };
}

// Free times in the clinic's opening window for the day the patient asked about.
function alternatives(branchId, day, time, count) {
  const wanted = timeKey(time);
  const out = [];
  for (let h = 10; h <= 21; h += 1) {
    for (const m of ['00', '30']) {
      const candidate = String(h).padStart(2, '0') + ':' + m;
      if (candidate === wanted) continue;
      if (freeSeats(slotKey(branchId, day, candidate)) < 1) continue;
      out.push({ time: candidate, label: label(candidate) });
      if (out.length >= (count || 3)) return out;
    }
  }
  return out;
}

function stats() {
  return {
    capacity: DEFAULT_CAPACITY,
    offerTtlMs: OFFER_TTL_MS,
    bookings: state.bookings.size,
    waitlisted: [...state.waitlist.values()].reduce((n, q) => n + q.length, 0),
    openOffers: state.offers.size,
    ...state.counters,
  };
}

function reset() {
  state.seats.clear();
  state.bookings.clear();
  state.waitlist.clear();
  state.offers.clear();
  for (const k of Object.keys(state.counters)) state.counters[k] = 0;
}

module.exports = { hold, cancel, joinWaitlist, offerFor, dropOffer, acceptOffer, alternatives, freeSeats, slotKey, timeKey, dayKey, label, stats, reset };
