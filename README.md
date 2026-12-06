# the5vs Clinic Demo Bot

A simulation of a WhatsApp assistant for a dental clinic, in Egyptian Arabic, Franco-Arabic (Arabic typed in Latin letters) and English. The clinic is fictional, and its prices, branches and doctor are made up. This is a demo built by the5vs to show what we build. It is not client work, and no real clinic or patient data is involved.

Live demo: https://the5vs-demo-bot.vercel.app/demo

## What it does

- Answers price questions from one fixed price list. The prices are demo numbers, not a real clinic's.
- Takes a booking step by step: service, branch, day, time, name, phone. It then records a booking request with a reference number (for example DC-1642) and says the clinic team will call to confirm.
- Reads Egyptian Arabic, English, and common Franco words (3ayez, a7gez, bekam, bokra, el 3asr and similar).
- Urgent or medical messages get a safe reply (come in now, go to emergency care if breathing or swallowing is affected) and the lead is flagged for the team. It never gives medical advice.
- An age or suitability question ("my son is 6, can he get braces?") never gets a price and never offers to book: it asks for a name and number and the team calls back. Same for pain and anything clinical, in Arabic, English or Franco-Arab.
- A request for a human starts a callback flow (name, phone, reference number).
- A lead panel on the page shows interest, intent, urgency, name, status and language.

## What it does not do

- It does not confirm an appointment. It records a request; a person would confirm by phone.
- It is not connected to any calendar, clinic system or real WhatsApp number in the live demo. The WhatsApp webhook (`api/whatsapp.js`) is code for a future connection and has not been used with real patients.
- Franco support is a dictionary of common words, not full understanding of every spelling.
- Off-script questions go to an optional free-tier LLM if you set a key, otherwise to a polite fallback.
- No clients have used it.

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

These are our own scripted scenarios, not independent testing.

## Layout

- `lib/engine.js`: conversation logic (intents, booking, callbacks, franco normalisation)
- `lib/clinic.js`: the fictional clinic's services, prices and hours
- `api/chat.js`: web chat endpoint; `api/whatsapp.js`: WhatsApp Cloud API webhook (unused in the demo)
- `public/index.html`: the chat page and lead panel

