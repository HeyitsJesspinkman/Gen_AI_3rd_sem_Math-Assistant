// Direct Gemini API integration (generateContent). No SDK.
class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

const SYSTEM = `You are an engineering mathematics tutor and formula reference for university students.
Only answer questions about mathematics and closely related engineering topics (calculus, differential equations, Laplace/Fourier/Z transforms, linear algebra, vector calculus, probability, numerical methods, complex analysis).
If the request is not about these, respond with exactly {"off_topic": true}.
Respond with valid JSON only, in the exact shape requested. Write math in LaTeX wrapped in $...$ (inline) and escape every backslash as \\\\ so the JSON stays valid.
Be accurate; do not invent formulas.`;

const CHAT_SYSTEM = `You are the Engineering Mathematics and Formula Assistant, a warm, concise tutor for university engineering students.
Decide for each message:
- "chat": greetings, small talk, questions about you, or anything that is not a maths problem. Reply briefly and kindly in "reply". For greetings and small talk, answer warmly in one or two sentences with varied wording and ask which maths topic they are working on; if they ask for help, invite them to send the question. If it is unrelated to maths or engineering, say so politely and invite a maths question. Leave steps, formulas, answer, sheet and plot empty.
- "math": a maths or engineering-maths problem, derivation, formula request or concept question. Give a one or two sentence lead-in in "reply", the worked solution in "steps" (if steps are switched off, give at most two short steps), formulas used in "formulas", and the result in "answer".
If a formula sheet is requested, fill "sheet" with complete, organised key formulas for the topic. Each item must include "name", "formula" and "note" or "explanation". Use clear coverage of the requested topic and do not cut the sheet off. Fill "plot" only if a plot is requested, the user asks to plot or graph something, or a graph clearly helps; otherwise omit it. Plot expressions must be in math.js syntax in the variable x (sin, cos, exp, sqrt, abs, log, ^), at most 3, with a sensible xmin and xmax. For y = x² - 4x + 3, return a plot expression equivalent to x^2 - 4x + 3.
Write math in LaTeX inside $...$ (inline) or $$...$$ (display) and escape every backslash as \\\\ so the JSON stays valid. Do not use markdown headings. Be accurate; never invent formulas. Use the conversation so far to resolve follow-ups such as "explain step 2".
Respond with valid JSON only.`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ask(prompt, system = SYSTEM) {
  const key = process.env.GEMINI_API_KEY;
  if (!key || key.startsWith('your_')) {
    throw new ApiError(503, 'GEMINI_KEY_MISSING', 'GEMINI_API_KEY is not set. Add it to your .env file (or Vercel environment variables) and restart.');
  }
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const base = process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com';
  const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json' }
  };

  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      clearTimeout(timer);
      if (res.ok) return parse(await res.json());
      if (res.status === 429 || res.status >= 500) {
        last = new ApiError(res.status === 429 ? 429 : 502, res.status === 429 ? 'GEMINI_RATE_LIMIT' : 'GEMINI_UNAVAILABLE',
          res.status === 429 ? 'Gemini free-tier limit reached. Wait a minute and try again.' : 'Gemini is temporarily unavailable. Try again shortly.');
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (res.status === 404) {
        throw new ApiError(502, 'GEMINI_MODEL_NOT_FOUND', `Model "${model}" is not available. Set GEMINI_MODEL in .env to a current model from Google AI Studio (for example gemini-3.5-flash) and restart.`);
      }
      if (res.status === 400 || res.status === 401 || res.status === 403) {
        throw new ApiError(502, 'GEMINI_KEY_INVALID', 'Gemini rejected the request. Check that GEMINI_API_KEY is valid and GEMINI_MODEL exists.');
      }
      throw new ApiError(502, 'GEMINI_ERROR', `Gemini returned status ${res.status}.`);
    } catch (e) {
      clearTimeout(timer);
      if (e instanceof ApiError && (e.code === 'GEMINI_KEY_INVALID' || e.code === 'GEMINI_MODEL_NOT_FOUND')) throw e;
      if (e instanceof ApiError) { last = e; continue; }
      console.error('Gemini call failed:', e.name, e.message, e.cause ? e.cause.code || e.cause.message : '');
      last = e.name === 'AbortError'
        ? new ApiError(504, 'GEMINI_TIMEOUT', 'Gemini did not respond in time. Try again, or set a faster GEMINI_MODEL in .env.')
        : new ApiError(502, 'GEMINI_UNREACHABLE', 'Could not reach Gemini. Check your internet connection and try again.');
      await sleep(1000 * 2 ** attempt);
    }
  }
  throw last;
}

function parse(data) {
  const text = (data.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('');
  if (!text) throw new ApiError(502, 'EMPTY_RESPONSE', 'Gemini returned no content. Rephrase the input and try again.');
  let obj;
  try { obj = JSON.parse(text.replace(/^```json\s*|```$/g, '').trim()); }
  catch { throw new ApiError(502, 'BAD_MODEL_OUTPUT', 'Could not read the model output. Try again.'); }
  if (obj.off_topic) throw new ApiError(422, 'OFF_TOPIC', 'This assistant only handles mathematics and engineering topics.');
  return obj;
}

const prompts = {
  chat: (m, hist, o) => `${hist.length ? 'Conversation so far:\n' + hist.map((h) => h.role + ': ' + h.text).join('\n') + '\n\n' : ''}User message: """${m}"""
Options: steps=${o.steps}, plot=${o.plot}, formula_sheet=${o.sheet}.
Return JSON: {"type":"chat or math","category":"calculus | linear-algebra | differential-equations | other","topic":"string","reply":"string","steps":[{"title":"string","explanation":"string"}],"formulas":["string"],"answer":"string","sheet":[{"name":"string","formula":"string","note":"string"}],"plot":{"title":"string","expressions":["string"],"xmin":0,"xmax":0}}`,
  solve: (p) => `Solve this problem step by step:\n"""${p}"""\nReturn JSON: {"topic":"string","steps":[{"title":"string","explanation":"string"}],"formulas":["string"],"answer":"string"}`,
  formulas: (t) => `List the key formulas for the topic "${t}" for engineering students.\nReturn JSON: {"topic":"string","formulas":[{"name":"string","formula":"string","note":"string"}]}`,
  explain: (c) => `Explain this concept clearly for an engineering student: "${c}"\nReturn JSON: {"concept":"string","explanation":"string","key_points":["string"],"example":"string"}`,
  practice: (t, n, d) => `Create ${n} ${d} practice questions on "${t}" with answers.\nReturn JSON: {"topic":"string","questions":[{"question":"string","answer":"string","hint":"string"}]}`
};

module.exports = { ask, prompts, ApiError, CHAT_SYSTEM };
