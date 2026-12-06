// Slot inventory suite. Usage: node test/slots.js
//
// Covers the conditional write behind a confirmation: a slot can only be taken while a place
// is free, two attempts on the last place leave exactly one winner, a cancellation frees the
// seat and hands it to the first person waiting as a time-limited offer, and the same path
// end to end through the conversation engine.

const slots = require('../lib/slots');
const { handleMessage, newSession } = require('../lib/engine');

let pass = 0;
let fail = 0;
function check(name, fn) {
  try {
    fn();
    console.log('PASS ' + name);
    pass += 1;
  } catch (e) {
    console.log('FAIL ' + name + '\n      ' + e.message);
    fail += 1;
  }
}
async function checkAsync(name, fn) {
  try {
    await fn();
    console.log('PASS ' + name);
    pass += 1;
  } catch (e) {
    console.log('FAIL ' + name + '\n      ' + e.message);
    fail += 1;
  }
}
function eq(actual, expected, what) {
  if (actual !== expected) throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}
function ok(value, what) {
  if (!value) throw new Error(what);
}

const SLOT = { branchId: 'nasr', day: 'tomorrow', time: '5 pm' };

// ---------- the store ----------

check('capacity is a hard ceiling', () => {
  slots.reset();
  eq(slots.hold({ ...SLOT, ref: 'A1' }).ok, true, 'first');
  eq(slots.hold({ ...SLOT, ref: 'A2' }).ok, true, 'second');
  eq(slots.hold({ ...SLOT, ref: 'A3' }).ok, true, 'third');
  const fourth = slots.hold({ ...SLOT, ref: 'A4' });
  eq(fourth.ok, false, 'fourth is refused');
  eq(fourth.reason, 'taken', 'reason');
  eq(slots.freeSeats(slots.slotKey(SLOT.branchId, SLOT.day, SLOT.time)), 0, 'free seats');
});

check('another branch, day or time is its own slot', () => {
  slots.reset();
  slots.hold({ ...SLOT, ref: 'B1' });
  slots.hold({ ...SLOT, ref: 'B2' });
  slots.hold({ ...SLOT, ref: 'B3' });
  eq(slots.hold({ ...SLOT, ref: 'B4' }).ok, false, 'same slot is full');
  eq(slots.hold({ ...SLOT, branchId: 'tagamo', ref: 'B5' }).ok, true, 'other branch is free');
  eq(slots.hold({ ...SLOT, day: 'saturday', ref: 'B6' }).ok, true, 'other day is free');
  eq(slots.hold({ ...SLOT, time: '6 pm', ref: 'B7' }).ok, true, 'other time is free');
});

check('two spellings of the same time are one slot', () => {
  eq(slots.slotKey('nasr', 'tomorrow', '5 pm'), slots.slotKey('nasr', 'tomorrow', '٥ مساءً'), 'pm spellings');
  eq(slots.slotKey('nasr', 'بكره', '5:30 PM'), slots.slotKey('nasr', 'tomorrow', '5:30 pm'), 'day and time spellings');
  eq(slots.timeKey('5 el 3asr'), '17:00', 'franco afternoon');
});

check('cancelling frees the seat', () => {
  slots.reset();
  slots.hold({ ...SLOT, ref: 'C1' });
  slots.hold({ ...SLOT, ref: 'C2' });
  slots.hold({ ...SLOT, ref: 'C3' });
  eq(slots.freeSeats(slots.slotKey(SLOT.branchId, SLOT.day, SLOT.time)), 0, 'full');
  const out = slots.cancel('C2');
  eq(out.released, true, 'released');
  eq(slots.freeSeats(slots.slotKey(SLOT.branchId, SLOT.day, SLOT.time)), 1, 'one place back');
  eq(slots.cancel('NOPE-1').released, false, 'an unknown reference releases nothing');
});

check('a freed slot goes to the first person waiting', () => {
  slots.reset();
  slots.hold({ ...SLOT, ref: 'D1' });
  slots.hold({ ...SLOT, ref: 'D2' });
  slots.hold({ ...SLOT, ref: 'D3' });
  const w1 = slots.joinWaitlist({ ...SLOT, name: 'Mona', phone: '01000000001' });
  const w2 = slots.joinWaitlist({ ...SLOT, name: 'Tarek', phone: '01000000002' });
  eq(w1.position, 1, 'first in line');
  eq(w2.position, 2, 'second in line');
  const out = slots.cancel('D1');
  ok(out.offer, 'an offer was created');
  eq(out.offer.token, w1.token, 'the offer went to the first waiter');
  eq(slots.stats().waitlisted, 1, 'the second waiter is still queued');
});

check('accepting the offer takes the seat', () => {
  slots.reset();
  slots.hold({ ...SLOT, ref: 'E1' });
  slots.hold({ ...SLOT, ref: 'E2' });
  slots.hold({ ...SLOT, ref: 'E3' });
  const w = slots.joinWaitlist({ ...SLOT, name: 'Hana', phone: '01000000003' });
  const out = slots.cancel('E1');
  const acc = slots.acceptOffer(out.offer.token, 'E9');
  eq(acc.ok, true, 'accepted');
  eq(slots.freeSeats(slots.slotKey(SLOT.branchId, SLOT.day, SLOT.time)), 0, 'the seat is taken again');
  eq(slots.offerFor(w.token), null, 'the offer is spent');
});

check('a lost race leaves exactly one winner', () => {
  slots.reset();
  const tries = [slots.hold({ ...SLOT, ref: 'F1', capacity: 1 }), slots.hold({ ...SLOT, ref: 'F2', capacity: 1 })];
  eq(tries.filter((t) => t.ok).length, 1, 'one winner');
  eq(tries.filter((t) => !t.ok && t.reason === 'taken').length, 1, 'one refusal');
});

check('alternatives skip the asked time and anything full', () => {
  slots.reset();
  for (const ref of ['G1', 'G2', 'G3']) slots.hold({ ...SLOT, ref });
  for (const ref of ['G4', 'G5', 'G6']) slots.hold({ ...SLOT, time: '5:30 pm', ref });
  const alts = slots.alternatives('nasr', 'tomorrow', '5 pm', 3);
  eq(alts.length, 3, 'three alternatives');
  ok(!alts.some((a) => a.label === '5 PM' || a.label === '5:30 PM'), 'no full or asked-for time is offered');
});

// ---------- the same path through the engine ----------

async function say(session, text) {
  const { replies } = await handleMessage(session, text, null);
  return replies.join('\n');
}
function refIn(text) {
  const m = text.match(/DC-\d{3,5}/);
  return m ? m[0] : null;
}

async function main() {
  await checkAsync('the offer expires', async () => {
    const cacheKey = require.resolve('../lib/slots');
    const saved = require.cache[cacheKey];
    process.env.CLINIC_OFFER_TTL_MS = '5';
    delete require.cache[cacheKey];
    const fresh = require('../lib/slots');
    fresh.reset();
    for (const ref of ['H1', 'H2', 'H3']) fresh.hold({ ...SLOT, ref });
    const w = fresh.joinWaitlist({ ...SLOT, name: 'Sara', phone: '01000000004' });
    const out = fresh.cancel('H1');
    eq(fresh.offerFor(w.token).token, w.token, 'offer is live');
    await new Promise((r) => setTimeout(r, 25));
    eq(fresh.offerFor(w.token), null, 'offer is gone after the window');
    eq(fresh.stats().expired, 1, 'counted as expired');
    delete process.env.CLINIC_OFFER_TTL_MS;
    delete require.cache[cacheKey];
    require.cache[cacheKey] = saved;
  });

  slots.reset();
  const refs = [];
  for (let i = 1; i <= 3; i += 1) {
    const s = newSession();
    await say(s, 'hi');
    await say(s, `book cleaning at nasr city tomorrow at 5pm, I am Patient${i}, 0100000000${i}`);
    const done = await say(s, 'yes');
    const ref = refIn(done);
    ok(ref, `booking ${i} got a reference: ${done}`);
    refs.push(ref);
  }
  check('three requests fill the slot', () => eq(slots.freeSeats(slots.slotKey('nasr', 'tomorrow', '5 pm')), 0, 'slot is full'));

  const late = newSession();
  await say(late, 'hi');
  await say(late, 'book cleaning at nasr city tomorrow at 5pm, I am Late Patient, 01000000009');
  const taken = await say(late, 'yes');
  check('the fourth request is refused instead of recorded', () => {
    ok(!refIn(taken), `no reference was minted: ${taken}`);
    ok(/اتملى|filled up/.test(taken), `the reply says the slot went: ${taken}`);
    ok(/فاضل|Still free/.test(taken), `the reply offers the free times: ${taken}`);
  });

  const queued = await say(late, 'waitlist');
  check('the refused patient can join the waiting list', () => {
    ok(/قائمة الانتظار|waiting list/.test(queued), `waiting list reply: ${queued}`);
    eq(slots.stats().waitlisted, 1, 'one person waiting');
  });

  const cancelSession = newSession();
  await say(cancelSession, 'hi');
  const cancelled = await say(cancelSession, `please cancel my booking ${refs[0]}`);
  check('a cancellation releases the slot and hands it to the waiter', () => {
    ok(/اتسجل|logged/.test(cancelled), `cancel reply: ${cancelled}`);
    ok(/قائمة الانتظار|waiting list/.test(cancelled), `cancel reply says where the slot went: ${cancelled}`);
    eq(slots.freeSeats(slots.slotKey('nasr', 'tomorrow', '5 pm')), 1, 'the place is free');
  });

  const offered = await say(late, 'hi');
  check('the waiting patient is offered the slot', () => {
    ok(/خبر حلو|Good news/.test(offered), `offer reply: ${offered}`);
    ok(/أيوه|yes/.test(offered), `offer asks for a yes: ${offered}`);
  });

  const accepted = await say(late, 'yes');
  check('accepting the offer records the request', () => {
    const ref = refIn(accepted);
    ok(ref, `a reference was minted: ${accepted}`);
    ok(/تم تسجيل طلب الحجز|Booking request received/.test(accepted), `request recorded: ${accepted}`);
    eq(slots.freeSeats(slots.slotKey('nasr', 'tomorrow', '5 pm')), 0, 'the seat is taken again');
    eq(slots.stats().accepted, 1, 'counted as accepted');
  });

  console.log('\n================ SCOREBOARD ================');
  console.log(`checks: ${pass + fail}  passed: ${pass}  failed: ${fail}`);
  console.log(JSON.stringify(slots.stats()));
  process.exit(fail ? 1 : 0);
}

main().catch((e) => {
  console.log('FATAL ' + e.stack);
  process.exit(1);
});
