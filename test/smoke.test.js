// Run with: npm test. Starts the real server against a MOCK Gemini (no real key or internet needed).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.join(__dirname, '..');
const MOCK = 4010, APP = 4011, HOOK = 4012, BASE = `http://localhost:${APP}`;
const ADMIN = 'test-admin-key', SECRET = 'test-webhook-secret', DEMO = 'test-demo-key';
const CID = 'a'.repeat(32), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ema-'));
const seen = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = f(); if (v) return v; await sleep(50); } throw new Error('timed out'); };

const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => (b += d));
  req.on('end', () => {
    const t = JSON.parse(b || '{}').contents?.[0]?.parts?.[0]?.text || ''; seen.push(t);
    if (t.includes('FAIL429')) { res.writeHead(429); return res.end('{}'); }
    if (t.includes('ErrorTopic')) { res.writeHead(400); return res.end('{}'); }
    let out;
    if (t.includes('User message:')) {
      const m = /User message: """([\s\S]*?)"""/.exec(t)[1];
      out = /^(hi|hello|how are you)/i.test(m)
        ? { type: 'chat', category: 'other', topic: 'Greeting', reply: 'Hello from mock Gemini.' }
        : { type: 'math', category: 'calculus', topic: 'Derivatives', reply: 'Lead-in', steps: [{ title: 'Step', explanation: 'Apply $x$' }], formulas: ['$f$'], answer: '$2x$', sheet: [], plot: { title: 'p', expressions: ['x^2'], xmin: -5, xmax: 5 } };
    } else if (t.includes('Solve this problem')) out = { topic: 'T', steps: [{ title: 'S', explanation: 'E' }], formulas: ['$x$'], answer: '$1$' };
    else if (t.includes('Explain this concept')) out = { concept: 'T', explanation: 'E', key_points: ['K'], example: 'X' };
    else if (t.includes('key formulas')) out = t.includes('EmptyTopic') ? { topic: 'T', formulas: [] } : { topic: 'T', formulas: [{ name: 'N', formula: 'a=b', note: 'n' }] };
    else out = t.includes('EmptyTopic') ? { topic: 'T', questions: [] } : { topic: 'T', questions: [{ question: 'Q?', answer: 'A', hint: 'Hint: H' }] };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] } }] }));
  });
});
let server, hooks = [];
const hook = http.createServer((req, res) => { let b = ''; req.on('data', (d) => (b += d)); req.on('end', () => { hooks.push({ body: b, headers: req.headers }); res.end('ok'); }); });

test.before(async () => {
  await new Promise((r) => mock.listen(MOCK, r)); await new Promise((r) => hook.listen(HOOK, r));
  server = spawn('node', ['server.js'], { cwd: root, stdio: 'ignore', env: { ...process.env, PORT: APP, GEMINI_API_KEY: 'test', GEMINI_API_BASE: `http://localhost:${MOCK}`,
    ADMIN_KEY: ADMIN, WEBHOOK_SECRET: SECRET, DEMO_API_KEY: DEMO, DATA_DIR: tmp, UPSTASH_REDIS_REST_URL: '', UPSTASH_REDIS_REST_TOKEN: '', KV_REST_API_URL: '', KV_REST_API_TOKEN: '' } });
  await until(async () => 1 && fetch(BASE + '/api/health').then((r) => r.ok).catch(() => false) && true, 1);
  for (let i = 0; i < 60; i++) { if (await fetch(BASE + '/api/health').then((r) => r.ok).catch(() => false)) return; await sleep(100); }
  throw new Error('server did not start');
});
test.after(() => { server.kill(); mock.close(); hook.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const call = async (method, p, { key = DEMO, body, headers = {} } = {}) => {
  const r = await fetch(BASE + p, { method, headers: { 'Content-Type': 'application/json', ...(key ? { 'x-api-key': key } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  let j; try { j = await r.json(); } catch {} return { status: r.status, body: j };
};
const chat = (message, extra = {}, key) => call('POST', '/api/v1/chat', { key, body: { message, ...extra } });

test('health and frontend config endpoints', async () => {
  const health = await (await fetch(BASE + '/api/health')).json();
  const config = await (await fetch(BASE + '/api/config')).json();
  assert.deepEqual(health, { status: 'ok', geminiConfigured: true });
  assert.equal(config.demoKey, DEMO);
});
test('API key authentication', async () => {
  assert.equal((await chat('hi', {}, null)).status, 401);
  assert.equal((await chat('hi', {}, 'wrong')).status, 403);
  assert.equal((await call('POST', '/api/v1/admin/keys', { key: null, body: { name: 'x' }, headers: { 'x-admin-key': 'bad' } })).status, 403);
  const k = await call('POST', '/api/v1/admin/keys', { key: null, body: { name: 'tester' }, headers: { 'x-admin-key': ADMIN } });
  assert.equal(k.status, 201); assert.match(k.body.apiKey, /^emk_/);
  assert.equal((await chat('hi', {}, k.body.apiKey)).status, 200);
  assert.ok(!fs.readFileSync(path.join(tmp, 'data.json'), 'utf8').includes(k.body.apiKey), 'key must be stored hashed');
});
test('validation and error format', async () => {
  const e = await chat('');
  assert.equal(e.status, 400); assert.equal(e.body.error.code, 'INVALID_INPUT');
  assert.equal((await call('POST', '/api/v1/chat', { body: null })).body.error.code, 'INVALID_INPUT');
  assert.equal((await call('POST', '/api/v1/solve')).body.error.code, 'INVALID_INPUT');
  const r = await fetch(BASE + '/api/v1/chat', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-api-key': DEMO }, body: '{bad' });
  assert.equal(r.status, 400);
  assert.equal((await call('GET', '/api/v1/nope')).status, 404);
});
test('greetings and maths both go through Gemini', async () => {
  const n = seen.length;
  const g = await chat('hi'); assert.equal(g.status, 200);
  assert.equal(g.body.result.reply, 'Hello from mock Gemini.'); assert.equal(seen.length, n + 1, 'greeting must reach Gemini');
  const m = await chat('Differentiate x^2', { options: { plot: true } });
  assert.equal(m.body.result.type, 'math'); assert.equal(m.body.result.steps.length, 1); assert.equal(m.body.result.plot.expressions[0], 'x^2');
});
test('follow-up sends conversation context', async () => {
  await chat('and the second derivative?', { history: [{ role: 'user', text: 'Differentiate x^2' }, { role: 'assistant', text: 'Answer: 2x' }] });
  assert.ok(seen.at(-1).includes('Conversation so far') && seen.at(-1).includes('Differentiate x^2'));
});
test('Gemini failure gives a clean error', async () => {
  const r = await chat('FAIL429');
  assert.equal(r.status, 429); assert.equal(r.body.error.code, 'GEMINI_RATE_LIMIT');
});
test('formulas and practice endpoints', async () => {
  assert.equal((await call('GET', '/api/v1/formulas?topic=Laplace')).body.result.formulas.length, 1);
  assert.equal((await call('POST', '/api/v1/practice', { body: { topic: 'Eigenvalues', count: 1 } })).body.result.questions.length, 1);
  assert.equal((await call('POST', '/api/v1/practice', { body: { topic: 'x', count: 99 } })).status, 400);
});
test('solve and explain endpoints', async () => {
  const solve = await call('POST', '/api/v1/solve', { body: { problem: 'Solve x=1' } });
  const explain = await call('POST', '/api/v1/explain', { body: { concept: 'derivatives' } });
  assert.equal(solve.status, 200); assert.equal(solve.body.result.answer, '$1$');
  assert.equal(explain.status, 200); assert.equal(explain.body.result.explanation, 'E');
});
test('webhooks deliver signed JSON', async () => {
  const missingBody = await call('POST', '/api/v1/webhooks');
  assert.equal(missingBody.status, 400);
  assert.equal(missingBody.body.error.code, 'INVALID_URL');
  const w = await call('POST', '/api/v1/webhooks', { body: { url: `http://localhost:${HOOK}/h`, events: ['chat.completed'] } });
  assert.equal(w.status, 201);
  assert.equal((await call('POST', '/api/v1/webhooks', { body: { url: 'ftp://x' } })).status, 400);
  hooks = []; await chat('hello');
  await until(() => hooks.length);
  const h = hooks[0], expected = 'sha256=' + crypto.createHmac('sha256', SECRET).update(h.body).digest('hex');
  assert.equal(h.headers['x-signature'], expected); assert.equal(h.headers['x-event'], 'chat.completed');
  assert.equal(JSON.parse(h.body).event, 'chat.completed');
  assert.equal((await call('GET', '/api/v1/webhooks')).body.webhooks.length, 1);
  assert.equal((await call('DELETE', '/api/v1/webhooks/' + w.body.id)).status, 200);
  assert.equal((await call('DELETE', '/api/v1/webhooks/' + w.body.id)).status, 404);
});
test('conversation history persists per browser', async () => {
  const h = { 'x-client-id': CID }, item = { title: 'T', category: 'calculus', updated: 5, messages: [{ role: 'user', text: 'hi' }, { role: 'assistant', data: { reply: 'yo' } }] };
  assert.equal((await call('GET', '/api/v1/conversations')).status, 400);
  assert.equal((await call('PUT', '/api/v1/conversations/c1', { body: item, headers: h })).status, 200);
  assert.equal((await call('GET', '/api/v1/conversations', { headers: h })).body.result.conversations[0].messages.length, 2);
  assert.equal((await call('GET', '/api/v1/conversations', { headers: { 'x-client-id': 'b'.repeat(32) } })).body.result.conversations.length, 0);
  assert.equal((await call('DELETE', '/api/v1/conversations/c1', { headers: h })).status, 200);
  assert.equal((await call('DELETE', '/api/v1/conversations/c1', { headers: h })).status, 404);
});
test('rate limiting', async () => {
  const k = (await call('POST', '/api/v1/admin/keys', { key: null, body: { name: 'rl' }, headers: { 'x-admin-key': ADMIN } })).body.apiKey;
  let last; for (let i = 0; i < 62; i++) last = await call('GET', '/api/v1/webhooks', { key: k });
  assert.equal(last.status, 429);
});
test('pages: app has no docs link, docs file still exists', async () => {
  const idx = await (await fetch(BASE + '/')).text();
  assert.ok(!/docs/i.test(idx)); assert.equal((await fetch(BASE + '/docs.html')).status, 200);
  assert.ok(!/\bid="filters"/.test(idx), 'subject filter chips should be removed');
  assert.match(idx, /\/assets\/logo-mark\.svg/);
  assert.match(idx, /\/assets\/favicon\.svg/);
  assert.equal((await fetch(BASE + '/assets/logo-mark.svg')).status, 200);
  assert.equal((await fetch(BASE + '/assets/favicon.svg')).status, 200);
  assert.equal((await fetch(BASE + '/assets/math-assistant-wordmark.svg')).status, 404);
});

let JSDOM; try { ({ JSDOM } = require('jsdom')); } catch {}
test('frontend runs without errors (jsdom)', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const w = new JSDOM(html, { url: BASE + '/', runScripts: 'outside-only', pretendToBeVisual: true }).window, errors = [];
  w.addEventListener('error', (e) => errors.push(e.message));
  w.fetch = (u, o) => fetch(new URL(u, BASE), o ? { ...o, signal: undefined } : o); w.matchMedia = () => ({ matches: false }); w.Element.prototype.scrollTo = () => {}; w.confirm = () => true;
  w.eval(fs.readFileSync(path.join(root, 'public/chat.js'), 'utf8'));
  const $ = (s) => w.document.querySelector(s), $$ = (s) => w.document.querySelectorAll(s);
  assert.equal($$('#starters button').length, 4);
  const send = async (t) => {
    const n = $$('.msg.a').length;
    $('#in').value = t;
    $('#in').dispatchEvent(new w.Event('input'));
    $('#send').click();
    try {
      await until(() => $$('.msg.a').length > n);
    } catch (e) {
      const detail = $('.err')?.textContent || $('.think')?.textContent || $('#msgs')?.textContent || '';
      throw new Error(e.message + (errors.length ? ': ' + errors.join('; ') : '') + (detail ? ': ' + detail : ''));
    }
  };
  await send('hi'); assert.match($('.msg.a').textContent, /Hello from mock Gemini/);
  await send('Differentiate x^2'); assert.ok($('.steps li') && $('.answer'));
  assert.equal($('#welcome').hidden, true);
  $('#theme').value = 'dark'; $('#theme').dispatchEvent(new w.Event('change'));
  assert.equal(w.document.documentElement.dataset.theme, 'dark'); assert.equal(w.localStorage.getItem('ema_theme'), 'dark');
  $('#nav [data-view=lib]').click(); assert.equal($('#app').dataset.view, 'lib');
  $('#lq').value = 'Laplace'; $('#lf').dispatchEvent(new w.Event('submit', { cancelable: true })); await until(() => $('#lres .fcard'));
  $('#lq').value = 'EmptyTopic'; $('#lf').dispatchEvent(new w.Event('submit', { cancelable: true })); await until(() => $('#lres .empty'));
  assert.match($('#lres .empty').textContent, /No formulas found/);
  $('#lq').value = 'ErrorTopic'; $('#lf').dispatchEvent(new w.Event('submit', { cancelable: true })); await until(() => $('#lres .err'));
  $('#nav [data-view=prac]').click(); $('#pq').value = 'Eigenvalues'; $('#pf').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await until(() => $('#pres .fcard textarea')); assert.equal($('#pres .fcard .muted').textContent, 'Hint: H'); $('#pres .sec').click(); assert.equal($('#pres .sol').hidden, false);
  $('#pq').value = 'EmptyTopic'; $('#pf').dispatchEvent(new w.Event('submit', { cancelable: true })); await until(() => $('#pres .empty'));
  assert.match($('#pres .empty').textContent, /No questions were generated/);
  const cid = w.localStorage.getItem('ema_cid');
  await until(async () => 1 && false || true, 1);
  let saved; for (let i = 0; i < 40 && !saved; i++) { const r = await call('GET', '/api/v1/conversations', { headers: { 'x-client-id': cid } }); if (r.body.result.conversations[0]?.messages.length >= 4) saved = true; else await sleep(100); }
  assert.ok(saved, 'conversation should be saved on the server');
  assert.deepEqual(errors, []);
});
