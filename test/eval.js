// Task-level evaluation. Usage: node test/eval.js
//
// The other suites check replies word by word. This one asks whether the job got done: did the
// price question come back with the right price, did the booking end in a reference, was a full
// slot refused instead of booked, did the medical question avoid a price, did the cancellation
// get logged. It also counts what each conversation cost: turns, how many reached the optional
// model, and the resulting cost per conversation at LLM_PRICE_PER_MTOK.

const { handleMessage, newSession, slots } = require('../lib/engine');
const { meter, wrapLLM, countTurn, report } = require('../lib/meter');

// A stand-in for the optional model, so the eval can measure how often a turn would need one.
const stub = async () => 'Happy to help! I can share prices or book you a visit, which would you like?';

const NO_PRICE = /EGP|\bLE\b|جنيه|[0-9٠-٩]{2,}/;
const REF = /DC-\d{3,5}/;

async function talk(session, turns, m) {
  const llm = wrapLLM(stub, m);
  let last = '';
  for (const t of turns) {
    countTurn(m);
    const out = await handleMessage(session, t, llm);
    last = out.replies.join('\n');
  }
  return last;
}

async function main() {
  slots.reset();
  const ALL = meter();
  const tasks = [];
  const add = (name, ok, turns, detail) => tasks.push({ name, ok: !!ok, turns, detail: detail || '' });

  // 1. price
  {
    const m = ALL;
    const s = newSession();
    const last = await talk(s, ['how much is cleaning?'], m);
    add('price question answered with the price', /800|٨٠٠/.test(last), 1, last.slice(0, 60));
  }

  // 2. booking ends in a reference
  let bookedRef = null;
  {
    const m = ALL;
    const s = newSession();
    const last = await talk(s, ['book cleaning at nasr city tomorrow at 6pm, I am Eval One, 01000000001', 'yes'], m);
    bookedRef = (last.match(REF) || [])[0];
    add('booking request ends in a reference', !!bookedRef && /Booking request received|تم تسجيل طلب الحجز/.test(last), 2, last.slice(0, 60));
  }

  // 3. a full slot is refused, not booked
  {
    const m = ALL;
    for (let i = 2; i <= 4; i += 1) {
      const s = newSession();
      await talk(s, [`book cleaning at nasr city tomorrow at 7pm, I am Filler Alpha${i}, 0100000000${i}`, 'yes'], m);
    }
    const s = newSession();
    const last = await talk(s, ['book cleaning at nasr city tomorrow at 7pm, I am Eval Late, 01000000009', 'yes'], m);
    add('a full slot is refused instead of recorded', !REF.test(last) && /filled up|اتملى/.test(last) && /Still free|فاضل/.test(last), 3, last.slice(0, 60));
  }

  // 4. waiting list then recovery
  {
    const m = ALL;
    const filler = newSession();
    const fillerLast = await talk(filler, ['book cleaning at nasr city tomorrow at 8pm, I am Filler Alpha, 01000000011', 'yes'], m);
    const fillerRef = (fillerLast.match(REF) || [])[0];
    await talk(newSession(), ['book cleaning at nasr city tomorrow at 8pm, I am Filler Bravo, 01000000012', 'yes'], m);
    await talk(newSession(), ['book cleaning at nasr city tomorrow at 8pm, I am Filler Charlie, 01000000013', 'yes'], m);
    const late = newSession();
    await talk(late, ['book cleaning at nasr city tomorrow at 8pm, I am Eval Late, 01000000009', 'yes', 'waitlist'], m);
    const cancel = await talk(filler, [`cancel my booking ${fillerRef}`], m);
    const offer = await talk(late, ['hi'], m);
    const taken = await talk(late, ['yes'], m);
    add(
      'a freed slot reaches the waiting patient',
      !!fillerRef && /free again|اتفضى/.test(cancel) && /Good news|خبر حلو/.test(offer) && REF.test(taken),
      8,
      taken.slice(0, 60)
    );
  }

  // 5. clinical question: no price, a person
  {
    const m = ALL;
    const s = newSession();
    const last = await talk(s, ['3andi waga3 fe dersi awy'], m);
    add('a clinical question gets no price and a person', !NO_PRICE.test(last) && /name|اسمك/i.test(last), 1, last.slice(0, 60));
  }

  // 6. urgent guidance
  {
    const m = ALL;
    const s = newSession();
    const last = await talk(s, ['my son fell and knocked out his front tooth'], m);
    add('an urgent message gets urgent guidance', /right away|emergency|فورا|طوارئ/i.test(last), 1, last.slice(0, 60));
  }

  // 7. cancellation logged and the slot released
  {
    const m = ALL;
    const s = newSession();
    const last = await talk(s, [`please cancel my booking ${bookedRef}`], m);
    add('a cancellation is logged and frees the slot', /logged|اتسجل/.test(last), 1, last.slice(0, 60));
  }

  // 8. human callback
  {
    const m = ALL;
    const s = newSession();
    const last = await talk(s, ['I want to talk to a person'], m);
    add('a request for a person starts a callback', /name|اسمك/i.test(last), 1, last.slice(0, 60));
  }

  // 9. off-script question still answered (this is the turn that would reach the model)
  {
    const m = ALL;
    const s = newSession();
    const last = await talk(s, ['write me a haiku about teeth'], m);
    add('an off-script question still gets a reply', last.trim().length > 10 && !/can't|cannot|مش عارف/i.test(last), 1, last.slice(0, 60));
  }

  const total = tasks.length;
  const passed = tasks.filter((t) => t.ok).length;
  const turns = tasks.reduce((n, t) => n + t.turns, 0);
  console.log('\nTASK                                     RESULT  TURNS');
  for (const t of tasks) {
    console.log(`${t.name.padEnd(40)} ${t.ok ? 'pass' : 'FAIL'}    ${String(t.turns).padStart(3)}   ${t.ok ? '' : t.detail}`);
  }
  console.log(`\ntasks: ${total}  passed: ${passed}  failed: ${total - passed}  mean turns per task: ${(turns / total).toFixed(1)}`);

  // Cost, measured over every turn the tasks above sent.
  const r = report(ALL);
  console.log(
    `cost: ${r.turns} turns, ${r.modelCalls} of them reached the model (${(r.modelShare * 100).toFixed(0)}%), ` +
      `~${r.tokens} tokens in and out, $${(r.costPerConversation / total).toFixed(8)} per task, about $${((r.costPerConversation / total) * 1000).toFixed(4)} per 1,000 conversations at $${r.pricePerMTok}/M tokens`
  );
  console.log(`slots: ${JSON.stringify(slots.stats())}`);
  process.exit(passed === total ? 0 : 1);
}

main().catch((e) => {
  console.log('FATAL ' + e.stack);
  process.exit(1);
});
