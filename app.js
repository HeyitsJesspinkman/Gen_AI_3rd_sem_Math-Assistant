require('dotenv').config();
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const store = require('./store');
const { ask, prompts, ApiError, CHAT_SYSTEM } = require('./gemini');

const app = express();
const parseDefaultJson = express.json({ limit: '50kb' });
const parseChatJson = express.json({ limit: '4.25mb' });
app.use((req, res, next) => {
  if (req.method === 'POST' && req.path === '/api/v1/chat') return next();
  parseDefaultJson(req, res, next);
});
app.use(express.static(path.join(__dirname, 'public')));

const MAX_INPUT = 2000;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const RATE_LIMIT = 60; // requests per minute per key
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const demoKey = () => process.env.DEMO_API_KEY || 'demo-key-change-me';
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// ---------- helpers ----------
const hits = new Map();
function rateLimit(id, res) {
  const now = Date.now();
  const list = (hits.get(id) || []).filter((t) => now - t < 60000);
  if (list.length >= RATE_LIMIT) {
    res.set('Retry-After', '60');
    throw new ApiError(429, 'RATE_LIMITED', `Rate limit of ${RATE_LIMIT} requests per minute exceeded.`);
  }
  list.push(now); hits.set(id, list);
}

const auth = wrap(async (req, res, next) => {
  const key = req.get('x-api-key');
  if (!key) throw new ApiError(401, 'MISSING_API_KEY', 'Send your API key in the x-api-key header.');
  if (safeEq(key, demoKey())) req.keyId = 'demo';
  else {
    const db = await store.load();
    const rec = db.keys.find((k) => k.hash === sha(key) && !k.revoked);
    if (!rec) throw new ApiError(403, 'INVALID_API_KEY', 'The API key is invalid or revoked.');
    req.keyId = rec.id;
  }
  rateLimit(req.keyId, res);
  next();
});

function text(v, name) {
  if (typeof v !== 'string' || !v.trim()) throw new ApiError(400, 'INVALID_INPUT', `"${name}" is required and must be a non-empty string.`);
  if (v.length > MAX_INPUT) throw new ApiError(400, 'INPUT_TOO_LONG', `"${name}" must be at most ${MAX_INPUT} characters.`);
  return v.trim();
}
function jsonBody(req) {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'INVALID_INPUT', 'Request body must be a JSON object.');
  }
  return body;
}

function cleanImage(image) {
  if (image === undefined) return null;
  if (!image || typeof image !== 'object' || Array.isArray(image)) {
    throw new ApiError(400, 'INVALID_IMAGE', 'Image must include a supported MIME type and base64 data.');
  }
  const { mimeType, data } = image;
  if (!['image/png', 'image/jpeg'].includes(mimeType)) {
    throw new ApiError(400, 'UNSUPPORTED_IMAGE_TYPE', 'Only PNG and JPEG images are supported.');
  }
  const maxBase64Length = 4 * Math.ceil(MAX_IMAGE_BYTES / 3);
  if (typeof data !== 'string' || !data || data.length > maxBase64Length) {
    throw new ApiError(413, 'IMAGE_TOO_LARGE', 'Images must be 3 MB or smaller.');
  }
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) {
    throw new ApiError(400, 'INVALID_IMAGE', 'Image data is not valid base64.');
  }
  const bytes = Buffer.from(data, 'base64');
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
    throw new ApiError(413, 'IMAGE_TOO_LARGE', 'Images must be 3 MB or smaller.');
  }
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const isPng = mimeType === 'image/png' && bytes.length >= 33 && bytes.subarray(0, 8).equals(png) &&
    bytes.subarray(12, 16).toString('ascii') === 'IHDR' && bytes.subarray(-8, -4).toString('ascii') === 'IEND';
  const isJpeg = mimeType === 'image/jpeg' && bytes.length >= 20 && bytes[0] === 0xff && bytes[1] === 0xd8 &&
    bytes[2] === 0xff && bytes[bytes.length - 2] === 0xff && bytes[bytes.length - 1] === 0xd9;
  if (!isPng && !isJpeg) {
    throw new ApiError(400, 'INVALID_IMAGE', 'Image content does not match its declared PNG or JPEG type.');
  }
  return { mimeType, data };
}

async function fireWebhooks(keyId, event, data) {
  const db = await store.load();
  const hooks = db.webhooks.filter((h) => h.owner === keyId && h.events.includes(event));
  if (!hooks.length) return;
  if (!process.env.WEBHOOK_SECRET) throw new ApiError(503, 'WEBHOOK_SECRET_NOT_CONFIGURED', 'Webhook signing is not configured.');
  const body = JSON.stringify({ id: 'evt_' + crypto.randomBytes(6).toString('hex'), event, created: new Date().toISOString(), data });
  const sig = 'sha256=' + crypto.createHmac('sha256', process.env.WEBHOOK_SECRET).update(body).digest('hex');
  await Promise.allSettled(hooks.map(async (h) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    try {
      await fetch(h.url, { method: 'POST', signal: ctrl.signal, body,
        headers: { 'Content-Type': 'application/json', 'X-Signature': sig, 'X-Event': event } });
    } catch { /* receiver unreachable; ignore */ } finally { clearTimeout(t); }
  }));
}

async function job(req, event, result) {
  const out = { id: 'job_' + crypto.randomBytes(6).toString('hex'), status: 'completed', result };
  await fireWebhooks(req.keyId, event, out);
  return out;
}

// ---------- public ----------
const v1 = express.Router();
app.get('/api/config', (req, res) => res.json({ demoKey: demoKey() }));
app.get('/api/health', (req, res) => res.json({ status: 'ok', geminiConfigured: !!process.env.GEMINI_API_KEY && !process.env.GEMINI_API_KEY.startsWith('your_') }));

// ---------- admin ----------
v1.post('/admin/keys', wrap(async (req, res) => {
  const admin = req.get('x-admin-key');
  if (!admin) throw new ApiError(401, 'MISSING_ADMIN_KEY', 'Send the admin key in the x-admin-key header.');
  if (!process.env.ADMIN_KEY) throw new ApiError(503, 'ADMIN_KEY_NOT_CONFIGURED', 'Admin key creation is not configured.');
  if (!safeEq(admin, process.env.ADMIN_KEY)) throw new ApiError(403, 'INVALID_ADMIN_KEY', 'The admin key is invalid.');
  const name = text(jsonBody(req).name, 'name');
  const key = 'emk_' + crypto.randomBytes(24).toString('hex');
  const db = await store.load();
  const rec = { id: 'key_' + crypto.randomBytes(4).toString('hex'), name, hash: sha(key), created: new Date().toISOString(), revoked: false };
  db.keys.push(rec); await store.save(db);
  res.status(201).json({ id: rec.id, name, apiKey: key, note: 'Store this key now. It cannot be shown again.' });
}));

// ---------- authenticated ----------
v1.use(auth);

// ---- conversation history (same JSON/Redis store, one record per browser) ----
const ownerKey = (req) => {
  const c = req.get('x-client-id') || '';
  if (!/^[\w-]{16,64}$/.test(c)) throw new ApiError(400, 'INVALID_CLIENT_ID', 'Send a 16 to 64 character x-client-id header.');
  return 'chats_' + sha(req.keyId + ':' + c).slice(0, 32);
};
const isId = (s) => typeof s === 'string' && /^[\w-]{1,40}$/.test(s);
v1.get('/conversations', wrap(async (req, res) => {
  const d = await store.load(ownerKey(req));
  res.json({ result: { conversations: d.items } });
}));
v1.put('/conversations/:id', wrap(async (req, res) => {
  const name = ownerKey(req), b = req.body || {};
  if (!isId(req.params.id)) throw new ApiError(400, 'INVALID_ID', 'Conversation id must be 1 to 40 letters, digits, _ or -.');
  if (!Array.isArray(b.messages) || b.messages.length > 60) throw new ApiError(400, 'INVALID_INPUT', '"messages" must be an array of at most 60 items.');
  const messages = b.messages.filter((m) => m && ['user', 'assistant'].includes(m.role)).map((m) => m.role === 'user'
    ? { role: 'user', text: String(m.text || '').slice(0, MAX_INPUT) }
    : { role: 'assistant', data: m.data && typeof m.data === 'object' ? m.data : {} });
  const item = { id: req.params.id, title: String(b.title || 'Chat').slice(0, 80), category: String(b.category || '').slice(0, 40),
    updated: Number.isFinite(b.updated) ? b.updated : Date.now(), messages };
  if (JSON.stringify(item).length > 200000) throw new ApiError(400, 'TOO_LARGE', 'Conversation is too large to store.');
  const d = await store.load(name);
  d.items = [item, ...d.items.filter((x) => x.id !== item.id)].sort((x, y) => y.updated - x.updated).slice(0, 30);
  await store.save(d, name);
  res.json({ result: { saved: true } });
}));
v1.delete('/conversations/:id', wrap(async (req, res) => {
  const name = ownerKey(req), d = await store.load(name);
  if (!d.items.some((x) => x.id === req.params.id)) throw new ApiError(404, 'NOT_FOUND', 'Conversation not found.');
  d.items = d.items.filter((x) => x.id !== req.params.id);
  await store.save(d, name);
  res.json({ result: { deleted: true } });
}));

v1.post('/solve', wrap(async (req, res) => {
  const r = await ask(prompts.solve(text(jsonBody(req).problem, 'problem')));
  res.json(await job(req, 'solve.completed', r));
}));
v1.get('/formulas', wrap(async (req, res) => {
  const r = await ask(prompts.formulas(text(req.query.topic, 'topic')));
  res.json(await job(req, 'formulas.completed', r));
}));
v1.post('/explain', wrap(async (req, res) => {
  const r = await ask(prompts.explain(text(jsonBody(req).concept, 'concept')));
  res.json(await job(req, 'explain.completed', r));
}));
v1.post('/practice', wrap(async (req, res) => {
  const body = jsonBody(req);
  const topic = text(body.topic, 'topic');
  const validPracticeText = (value) => {
    const textValue = String(value || '');
    let braces = 0;
    for (const character of textValue) {
      if (character === '{') braces++;
      if (character === '}') braces--;
      if (braces < 0) return false;
    }
    if (braces !== 0 || ((textValue.match(/\$/g) || []).length % 2 !== 0)) return false;
    const fractionsRemoved = textValue.replace(/\\(?:dfrac|tfrac|frac)\s*\{[^{}]*\}\s*\{[^{}]*\}/g, '');
    if (/\\(?:dfrac|tfrac|frac)\b/.test(fractionsRemoved)) return false;
    const rootsRemoved = textValue.replace(/\\sqrt(?:\[[^\]]*\])?\s*\{[^{}]*\}/g, '');
    return !/\\sqrt\b/.test(rootsRemoved);
  };
  const practiceTopics = ['Calculus', 'Linear Algebra', 'Differential Equations', 'Laplace Transforms', 'Fourier Series', 'Vector Calculus', 'Eigenvalues'];
  if (!practiceTopics.includes(topic)) throw new ApiError(400, 'INVALID_INPUT', '"topic" must be a supported mathematics topic.');
  const count = Number.isInteger(body.count) ? body.count : 3;
  if (count < 1 || count > 10) throw new ApiError(400, 'INVALID_INPUT', '"count" must be an integer from 1 to 10.');
  const difficulty = body.difficulty === undefined ? 'medium' : body.difficulty;
  if (!['easy', 'medium', 'hard'].includes(difficulty)) throw new ApiError(400, 'INVALID_INPUT', '"difficulty" must be easy, medium or hard.');
  const r = await ask(prompts.practice(topic, count, difficulty));
  const questionIds = new Set();
  const questions = Array.isArray(r.questions) ? r.questions.slice(0, count).map((q, i) => {
    const id = String(q?.id || '').trim().slice(0, 60) || `q${i + 1}`;
    const question = String(q?.question || '').trim().slice(0, 3000);
    const hint = String(q?.hint || '').trim().slice(0, 1000);
    const steps = Array.isArray(q?.steps) ? q.steps.slice(0, 30).map((step) => ({
      title: String(step?.title || '').trim().slice(0, 200),
      explanation: String(step?.explanation || '').trim().slice(0, 3000)
    })).filter((step) => step.title && step.explanation) : [];
    const answer = String(q?.answer || '').trim().slice(0, 1500);
    if (questionIds.has(id)) throw new ApiError(502, 'INVALID_PRACTICE_RESPONSE', 'Gemini returned duplicate practice question identifiers. Please retry.');
    if (![question, hint, answer, ...steps.map((step) => step.explanation)].every(validPracticeText)) {
      throw new ApiError(502, 'INVALID_PRACTICE_RESPONSE', 'Gemini returned malformed mathematical practice content. Please retry.');
    }
    questionIds.add(id);
    return { id, question, hint, steps, answer };
  }).filter((q) => q.question && q.hint && q.steps.length && q.answer) : [];
  if (questions.length !== count) throw new ApiError(502, 'INCOMPLETE_PRACTICE_RESPONSE', 'Gemini did not return a complete practice session. Please retry.');
  res.json(await job(req, 'practice.completed', { topic: String(r.topic || topic).slice(0, 80), difficulty, questions }));
}));

function cleanPlot(p) {
  if (!p || !Array.isArray(p.expressions)) return undefined;
  const expressions = p.expressions.filter((e) => typeof e === 'string' && e.length <= 200).slice(0, 3);
  if (!expressions.length) return undefined;
  const a = Number(p.xmin), b = Number(p.xmax);
  return { title: String(p.title || '').slice(0, 100), expressions, xmin: isFinite(a) ? a : -10, xmax: isFinite(b) && b > a ? b : 10 };
}
v1.post('/chat', parseChatJson, wrap(async (req, res) => {
  const body = jsonBody(req);
  const image = cleanImage(body.image);
  const message = image && (body.message === undefined || body.message === '')
    ? 'Please read and solve the mathematical question shown in the attached image.'
    : text(body.message, 'message');
  const o = body.options || {};
  const history = (Array.isArray(body.history) ? body.history : []).slice(-6)
    .filter((h) => h && ['user', 'assistant'].includes(h.role) && typeof h.text === 'string')
    .map((h) => ({ role: h.role, text: h.text.slice(0, 600) }));
  const r = await ask(prompts.chat(message, history, { steps: o.steps !== false, plot: !!o.plot, sheet: !!o.sheet }, !!image), CHAT_SYSTEM, image);
  const sheet = Array.isArray(r.sheet) ? r.sheet
    .filter((row) => row && typeof row === 'object')
    .map((row) => ({ name: String(row.name || '').slice(0, 100), formula: String(row.formula || '').slice(0, 300), note: String(row.note || row.explanation || '').slice(0, 300) }))
    .filter((row) => row.name || row.formula) : [];
  const cleanSteps = (steps) => Array.isArray(steps) ? steps.slice(0, 20)
    .filter((step) => step && typeof step === 'object')
    .map((step) => ({ title: String(step.title || '').slice(0, 200), explanation: String(step.explanation || '').slice(0, 3000) })) : [];
  const solutions = Array.isArray(r.solutions) ? r.solutions.slice(0, 10)
    .filter((solution) => solution && typeof solution === 'object')
    .map((solution) => ({
      question: String(solution.question || '').slice(0, 1000),
      reply: String(solution.reply || '').slice(0, 1200),
      steps: cleanSteps(solution.steps),
      formulas: Array.isArray(solution.formulas) ? solution.formulas.slice(0, 20).filter((formula) => typeof formula === 'string').map((formula) => formula.slice(0, 500)) : [],
      answer: String(solution.answer || '').slice(0, 3000)
    })) : [];
  const result = {
    type: r.type === 'math' ? 'math' : 'chat',
    category: ['calculus', 'linear-algebra', 'differential-equations'].includes(r.category) ? r.category : 'other',
    topic: String(r.topic || '').slice(0, 80), reply: String(r.reply || ''),
    steps: Array.isArray(r.steps) ? r.steps : [], formulas: Array.isArray(r.formulas) ? r.formulas : [],
    answer: r.answer ? String(r.answer) : '', solutions, sheet, plot: cleanPlot(r.plot)
  };
  res.json(await job(req, 'chat.completed', result));
}));

const EVENTS = ['chat.completed', 'solve.completed', 'formulas.completed', 'explain.completed', 'practice.completed'];
v1.post('/webhooks', wrap(async (req, res) => {
  const body = jsonBody(req);
  if (!process.env.WEBHOOK_SECRET) throw new ApiError(503, 'WEBHOOK_SECRET_NOT_CONFIGURED', 'Webhook signing is not configured.');
  let u;
  try { u = new URL(body.url); } catch { throw new ApiError(400, 'INVALID_URL', '"url" must be a valid absolute URL.'); }
  const prod = !!process.env.VERCEL;
  if (!['http:', 'https:'].includes(u.protocol) || (prod && u.protocol !== 'https:'))
    throw new ApiError(400, 'INVALID_URL', prod ? 'Webhook URL must use https.' : 'Webhook URL must use http or https.');
  if (prod && /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(u.hostname))
    throw new ApiError(400, 'INVALID_URL', 'Webhook URL must be publicly reachable.');
  const events = body.events === undefined ? EVENTS : body.events;
  if (!Array.isArray(events) || !events.length || events.some((e) => !EVENTS.includes(e)))
    throw new ApiError(400, 'INVALID_EVENTS', `"events" must be a non-empty array of: ${EVENTS.join(', ')}.`);
  const db = await store.load();
  const hook = { id: 'wh_' + crypto.randomBytes(4).toString('hex'), owner: req.keyId, url: u.toString(), events, created: new Date().toISOString() };
  db.webhooks.push(hook); await store.save(db);
  const { owner, ...pub } = hook;
  res.status(201).json(pub);
}));
v1.get('/webhooks', wrap(async (req, res) => {
  const db = await store.load();
  res.json({ webhooks: db.webhooks.filter((h) => h.owner === req.keyId).map(({ owner, ...h }) => h) });
}));
v1.delete('/webhooks/:id', wrap(async (req, res) => {
  const db = await store.load();
  const i = db.webhooks.findIndex((h) => h.id === req.params.id && h.owner === req.keyId);
  if (i < 0) throw new ApiError(404, 'NOT_FOUND', 'Webhook not found.');
  db.webhooks.splice(i, 1); await store.save(db);
  res.status(200).json({ deleted: true });
}));

app.use('/api/v1', v1);
app.use('/api', (req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Endpoint not found.' } }));

// ---------- errors ----------
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON.' } });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body exceeds the allowed size.' } });
  if (err instanceof ApiError) return res.status(err.status).json({ error: { code: err.code, message: err.message } });
  console.error(err);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on the server.' } });
});

module.exports = app;
