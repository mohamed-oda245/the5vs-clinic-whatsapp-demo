# the5vs Clinic Demo Bot

A simulation of a WhatsApp assistant for a dental clinic, in Egyptian Arabic, Franco-Arabic (Arabic typed in Latin letters) and English. The clinic is fictional, and its prices, branches and doctor are made up. This is a demo built by the5vs to show what we build. It is not client work, and no real clinic or patient data is involved.

Live chat demo: https://the5vs-demo-bot.vercel.app/demo
Voice demo: https://the5vs-clinic-demos.pages.dev/clinic/
Clinic offer page: https://the5vs-clinic-demos.pages.dev/offer/

## What a conversation looks like

A run of this code, verbatim, in Arabic, with no API key (the reference number is generated per booking):

```
you  بكام التبييض؟
bot  تبييض الأسنان: ٣٥٠٠ جنيه. لو حابب تحجز، قولي "احجز" وأنا أظبطلك ميعاد.

you  عايز أحجز تبييض
bot  عندنا فرعين، أنهي واحد أقربلك؟
     1️⃣ مدينة نصر - ٢٥ شارع عباس العقاد
     2️⃣ التجمع الخامس - شارع التسعين الشمالي

you  مدينة نصر
bot  تحب الميعاد يبقى أنهي يوم؟

you  بكره الساعة ٥، اسمي سارة، ٠١٠٠١٢٣٤٥٦٧
bot  أكدلي الحجز لو سمحت:
     👤 سارة (01001234567)
     🦷 تبييض الأسنان
     📍 مدينة نصر - ٢٥ شارع عباس العقاد
     📅 بكره - الساعه 5
     صح كده؟ (قولي "أيوه" للتأكيد، أو قولي إيه اللي يتغير)

you  أيوه
bot  تم تسجيل طلب الحجز ✅
     رقم الطلب: DC-5977
     سارة، تبييض الأسنان بكره الساعه 5
     فريقنا هيتصل بيك على 01001234567 للتأكيد قبل الميعاد.
```

Five turns, no key, no model: a price from the clinic's own list, a branch and a day the patient chose, and a request with a reference that the team confirms by phone. Ask a clinical question in the same conversation and it stops quoting prices and takes a name for a callback instead.

## What it does

- Answers price questions from one fixed price list. The prices are demo numbers, not a real clinic's.
- Takes a booking step by step: service, branch, day, time, name, phone. It then records a booking request with a reference number (for example DC-1642) and says the clinic team will call to confirm.
- Reads Egyptian Arabic, English, and common Franco words (3ayez, a7gez, bekam, bokra, el 3asr and similar).
- Urgent or medical messages get a safe reply (come in now, go to emergency care if breathing or swallowing is affected) and the lead is flagged for the team. It never gives medical advice.
- An age or suitability question ("my son is 6, can he get braces?") never gets a price and never offers to book: it asks for a name and number and the team calls back. Same for pain and anything clinical, in Arabic, English or Franco-Arab.
- A request for a human starts a callback flow (name, phone, reference number).
- Refuses a request for a slot with no places left: the reply says the slot filled up, lists the times still free that day, and offers the waiting list. When someone cancels, the freed slot goes to the first person waiting as an offer that expires in ten minutes.
- A lead panel on the page shows interest, intent, urgency, name, status and language.

## What it does not do

- It does not confirm an appointment. It records a request; a person would confirm by phone.
- It is not connected to any calendar, clinic system or real WhatsApp number in the live demo. The WhatsApp webhook (`api/whatsapp.js`) is code for a future connection and has not been used with real patients.
- Franco support is a dictionary of common words, not full understanding of every spelling.
- Off-script questions go to an optional free-tier LLM if you set a key, otherwise to a polite fallback.
- No clients have used it.

## The voice demo

The chat demo above is text. There is also a voice receptionist on the same clinic, and it works
with no key of any kind from the visitor:

- https://the5vs-clinic-demos.pages.dev/clinic/ is the voice page: press the button and talk.
- https://the5vs-clinic-demos.pages.dev/negm/ is a trial page for one clinic, same engine, same page.
- The text demo is the Vercel URL at the top. The old `/demo/<slug>/` links on the Pages host no longer
  serve demos: that host answers any unknown path with the agency page, so a `/demo/` link lands a
  visitor on something unrelated. Do not link them.

The browser never holds a Gemini key. The page asks a Cloudflare Worker for a single-use pass at
`/api/ticket`, the Worker checks the request came from an allowed page, mints the pass, and then
proxies the Live session to Gemini with the key it holds server-side. A pass dies after three
minutes, is single use, and minting is capped per IP, so a stranger who finds the relay URL cannot
spend the quota. `/api/token`, which used to hand the browser a short-lived token, now answers 410
on purpose: it was a public minting endpoint and nothing needs it any more.

The pages live on Cloudflare Pages; the older Vercel URLs still answer for links already sent to
clinics. Nothing here is a real clinic: prices, branches and the doctor are invented, and the page
says so in Arabic at the top.

## Run it

```
node test/simulate.js        # scripted conversations
node test/simulate.js -i     # chat with it in your terminal
npx vercel dev               # web page at http://localhost:3000/demo
```

Optional: copy `.env.example` to `.env` and add a free Groq key to enable the LLM fallback. The scripted flows work without any key.

## Tests

Run from this folder:

```
node test/hard.js local              # 83 scenarios, 83 passing
node server.js                       # in another terminal, then:
node test/matrix.js http://localhost:3000   # 82 scenarios, 82 passing
```

Both counts are from runs on Node 22 with no LLM key set. `node test/matrix.js` with no argument points at the live deployment, so the local run above passes the URL explicitly; the deployment is the same code, but a red run there can be the network rather than the bot.

Every number above and below comes from a suite you can run yourself, on Node 22, with no API key:

```
node test/slots.js                   # 15 checks: capacity, the lost race, the waiting list, offers
node test/eval.js                    # 9 tasks: did the job get done, and what did it cost
```

`test/slots.js` proves the write behind a reference can fail: a slot has a capacity, two attempts on the last place leave exactly one winner, a cancellation frees the seat, and the whole path runs again through the engine. `test/eval.js` scores outcomes rather than wording: a price question returns the price, a booking ends in a reference, a full slot is refused instead of recorded, a freed slot reaches the waiting patient, a clinical question never quotes a price, a cancellation is logged. It also prints the cost of a conversation (below).

These are our own scripted scenarios, not independent testing.

## What a conversation costs

`node test/eval.js` counts every turn it sends, how many of those reach the optional model, and the characters in and out (tokens estimated at four characters each). Last run: 28 turns across 9 tasks, 1 turn reached the model, about 26 tokens, which is $0.00000043 per task at $0.15 per million tokens, or about $0.0004 per 1,000 conversations. Set `LLM_PRICE_PER_MTOK` to the rate of whatever model you configure and the same command prints that rate applied to the measured tokens.

With no API key nothing reaches a model at all, so the measured cost is zero and the scripted replies carry the conversation. The number that matters is the 1-in-28 share: that is how often a real deployment would pay anything.

## Layout

- `lib/engine.js`: conversation logic (intents, booking, callbacks, franco normalisation)
- `lib/clinic.js`: the fictional clinic's services, prices and hours
- `lib/slots.js`: slot inventory (capacity, the hold, the waiting list, expiring offers)
- `lib/meter.js`: counts turns, model calls and tokens, and prices a conversation
- `api/chat.js`: web chat endpoint; `api/whatsapp.js`: WhatsApp Cloud API webhook (unused in the demo)
- `api/ticket.js`: mints a call pass for the voice relay; `api/token.js`: retired, answers 410
- `public/index.html`: the chat page and lead panel
- `clinic/index.html`, `negm/index.html`, `me/index.html`: the voice pages, one file each, no build step
- `offer/index.html`: the clinic offer page
- `worker/worker.js`: the voice relay (Cloudflare Worker) that holds the model key and gates the session


