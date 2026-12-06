// Cost meter for one conversation.
//
// Counts what a turn costs: how many turns the patient sent, how many of those reached the
// optional model, and the characters in and out (tokens are estimated at four characters
// each, which is close enough for a demo and stated as an estimate wherever it is shown).
// With no API key nothing reaches a model, so the measured cost is zero; the meter is what
// makes that visible instead of assumed.
//
// The price is not baked in: set LLM_PRICE_PER_MTOK (USD per million tokens) to the rate of
// whatever model is configured, and every figure the README quotes is that rate applied to a
// measured token count.

const PRICE_PER_MTOK = Number(process.env.LLM_PRICE_PER_MTOK || 0.15);

function meter() {
  return { turns: 0, modelCalls: 0, charsIn: 0, charsOut: 0 };
}

// Wrap the optional model so every call is counted, and a failure still counts as an attempt.
function wrapLLM(llm, m) {
  if (typeof llm !== 'function') return llm;
  return async function counted(session, text) {
    m.modelCalls += 1;
    m.charsIn += String(text || '').length;
    const out = await llm(session, text);
    m.charsOut += String(out || '').length;
    return out;
  };
}

function countTurn(m) {
  m.turns += 1;
}

function report(m) {
  const tokensIn = Math.round(m.charsIn / 4);
  const tokensOut = Math.round(m.charsOut / 4);
  const tokens = tokensIn + tokensOut;
  const cost = (tokens / 1e6) * PRICE_PER_MTOK;
  return {
    turns: m.turns,
    modelCalls: m.modelCalls,
    modelShare: m.turns ? m.modelCalls / m.turns : 0,
    tokensIn,
    tokensOut,
    tokens,
    pricePerMTok: PRICE_PER_MTOK,
    costPerConversation: cost,
  };
}

module.exports = { meter, wrapLLM, countTurn, report, PRICE_PER_MTOK };
