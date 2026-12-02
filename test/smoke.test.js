// Run with: npm test. Starts the real server against a MOCK Gemini (no real key or internet needed).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const root = path.join(__dirname, '..');
const { prompts } = require('../gemini');
const MOCK = 4010, APP = 4011, HOOK = 4012, BASE = `http://localhost:${APP}`;
const ADMIN = 'test-admin-key', SECRET = 'test-webhook-secret', DEMO = 'test-demo-key';
const CID = 'a'.repeat(32), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ema-'));
const seen = [], seenImages = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { const v = f(); if (v) return v; await sleep(50); } throw new Error('timed out'); };

const mock = http.createServer((req, res) => {
  let b = ''; req.on('data', (d) => (b += d));
  req.on('end', () => {
    const parts = JSON.parse(b || '{}').contents?.[0]?.parts || [];
    const t = parts.find((part) => part.text)?.text || '';
    const image = parts.find((part) => part.inlineData)?.inlineData;
    seen.push(t); seenImages.push(image || null);
    if (t.includes('FAIL429')) { res.writeHead(429); return res.end('{}'); }
    if (t.includes('ErrorTopic')) { res.writeHead(400); return res.end('{}'); }
    let out;
    if (t.includes('User message:')) {
      const m = /User message: """([\s\S]*?)"""/.exec(t)[1];
      out = /^(hi|hello|how are you)/i.test(m)
        ? { type: 'chat', category: 'other', topic: 'Greeting', reply: 'Hello from mock Gemini.' }
        : m.includes('MATH_RENDER_FIXTURE')
          ? { type: 'math', category: 'calculus', topic: 'Rendering', reply: 'Use inverse cosine: \\arccos(x).',
            steps: [{ title: 'Work', explanation: 'Simplify \\sqrt{x^2} and $\\frac{1}{2}$.' }], formulas: ['\\int_0^1 x\\,dx'], answer: '\\arccos(x)' }
        : m.includes('MULTI_FIXTURE')
          ? { type: 'math', category: 'calculus', topic: 'Mixed practice', reply: 'Three separate solutions.',
            solutions: [1, 2, 3].map((n) => ({ question: `Question ${n}`, steps: [{ title: 'Work', explanation: `$x=${n}$` }], formulas: ['$x$'], answer: `$${n}$` })) }
          : { type: 'math', category: 'calculus', topic: 'Derivatives', reply: 'Lead-in', steps: [{ title: 'Step', explanation: 'Apply $x$' }], formulas: ['$f$'], answer: '$2x$', sheet: [], plot: { title: 'p', expressions: ['x^2'], xmin: -5, xmax: 5 } };
    } else if (t.includes('Solve this problem')) out = { topic: 'T', steps: [{ title: 'S', explanation: 'E' }], formulas: ['$x$'], answer: '$1$' };
    else if (t.includes('Explain this concept')) out = { concept: 'T', explanation: 'E', key_points: ['K'], example: 'X' };
    else if (t.includes('key formulas')) out = t.includes('EmptyTopic') ? { topic: 'T', formulas: [] } : { topic: 'T', formulas: [{ name: 'N', formula: 'a=b', note: 'n' }] };
    else {
      const countMatch = /exactly (\d+)/i.exec(t);
      const count = countMatch ? Number(countMatch[1]) : 1;
      const duplicateIds = t.includes('on "Linear Algebra"');
      const practiceAnswers = t.includes('on "Eigenvalues"') ? ['$2/3$', '$2$', '$3$'] : ['$2/3$', '$x^2$', 'x=2'];
      out = t.includes('EmptyTopic') ? { topic: 'T', questions: [] } : {
        topic: 'T',
        questions: Array.from({ length: count }, (_, i) => ({
          id: duplicateIds ? 'duplicate' : `q${i + 1}`, question: `Q${i + 1}?`, hint: `Hint: H${i + 1}`,
          steps: [{ title: 'S', explanation: `E${i + 1}` }], answer: practiceAnswers[i] || `$${i + 1}$`
        }))
      };
    }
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
  assert.equal((await call('POST', '/api/v1/admin/keys', { key: null, body: { name: 'x' }, headers: { 'x-admin-key': 'change-this-admin-key' } })).status, 403);
  const k = await call('POST', '/api/v1/admin/keys', { key: null, body: { name: 'tester' }, headers: { 'x-admin-key': ADMIN } });
  assert.equal(k.status, 201); assert.match(k.body.apiKey, /^emk_/);
  assert.equal((await chat('hi', {}, k.body.apiKey)).status, 200);
  assert.ok(!fs.readFileSync(path.join(tmp, 'data.json'), 'utf8').includes(k.body.apiKey), 'key must be stored hashed');
});
test('admin key creation and webhook registration fail closed without explicit secrets', async () => {
  const childSource = `const app=require('./app');delete process.env.ADMIN_KEY;delete process.env.WEBHOOK_SECRET;process.env.DEMO_API_KEY=${JSON.stringify(DEMO)};const s=app.listen(0,()=>console.log('READY '+s.address().port));`;
  const child = spawn(process.execPath, ['-e', childSource], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, DATA_DIR: path.join(tmp, 'unconfigured-secrets') }
  });
  let port;
  child.stdout.on('data', (chunk) => {
    const match = /READY (\d+)/.exec(chunk.toString());
    if (match) port = Number(match[1]);
  });
  try {
    await until(() => port);
    const admin = await fetch(`http://localhost:${port}/api/v1/admin/keys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-admin-key': 'change-this-admin-key' },
      body: JSON.stringify({ name: 'audit' })
    });
    assert.equal(admin.status, 503);
    assert.equal((await admin.json()).error.code, 'ADMIN_KEY_NOT_CONFIGURED');

    const webhook = await fetch(`http://localhost:${port}/api/v1/webhooks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': DEMO },
      body: JSON.stringify({ url: 'https://example.com/h', events: ['chat.completed'] })
    });
    assert.equal(webhook.status, 503);
    assert.equal((await webhook.json()).error.code, 'WEBHOOK_SECRET_NOT_CONFIGURED');
  } finally {
    child.kill();
  }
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
test('chat explanation style is detailed only when explicitly requested', () => {
  const options = { steps: false, plot: false, sheet: false };
  const normal = prompts.chat('Solve x^2=9', [], options);
  assert.match(normal, /normal concise mode/);
  assert.doesNotMatch(normal, /Detailed teaching mode was explicitly requested/);
  for (const request of ['Solve slowly: x^2=9', 'Explain step by step: x^2=9', 'Teach me x^2=9',
    'Explain every step of x^2=9', 'I am a beginner; solve x^2=9', "Don't skip steps: x^2=9"]) {
    const detailed = prompts.chat(request, [], options);
    assert.match(detailed, /Detailed teaching mode was explicitly requested/, request);
    assert.match(detailed, /takes precedence over steps=false/, request);
  }
});
test('multiple questions are preserved as separate numbered solutions', async () => {
  const prompt = 'Solve all questions:\n1) MULTI_FIXTURE: 2+3\n2) Solve x+1=4\n3) Find the roots of x^2=9';
  const response = await chat(prompt);
  assert.equal(response.status, 200);
  assert.equal(response.body.result.solutions.length, 3);
  assert.deepEqual(response.body.result.solutions.map((solution) => solution.answer), ['$1$', '$2$', '$3$']);
});
test('PNG uploads are validated and sent to Gemini as inline image data', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/U3sAAAAASUVORK5CYII=';
  const response = await chat('', { image: { mimeType: 'image/png', data: png } });
  assert.equal(response.status, 200);
  assert.equal(seenImages.at(-1).mimeType, 'image/png');
  assert.equal(seenImages.at(-1).data, png);
  assert.equal(seen.at(-1).includes('attached image'), true);
  const combined = await chat('Read the image and solve x^2=4.', { image: { mimeType: 'image/png', data: png } });
  assert.equal(combined.status, 200);
  assert.equal(seenImages.at(-1).mimeType, 'image/png');
  assert.ok(seen.at(-1).includes('x^2=4'), 'textual math must be sent with the attached image');
  assert.equal((await chat('bad file', { image: { mimeType: 'image/png', data: 'not-base64' } })).status, 400);
  assert.equal((await chat('wrong type', { image: { mimeType: 'image/gif', data: png } })).status, 400);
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
  assert.equal((await call('POST', '/api/v1/practice', { body: { topic: 'Calculus', difficulty: 'extreme' } })).status, 400);
  const duplicate = await call('POST', '/api/v1/practice', { body: { topic: 'Linear Algebra', count: 2 } });
  assert.equal(duplicate.status, 502);
  assert.equal(duplicate.body.error.code, 'INVALID_PRACTICE_RESPONSE');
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

test('conversation reconciliation preserves locally stored images when timestamps tie', () => {
  const source = fs.readFileSync(path.join(root, 'public/chat.js'), 'utf8');
  const start = source.indexOf('function sameConversationMessage');
  const end = source.indexOf('\n\nconst esc', start);
  const context = { JSON, Array, normalizeConversation: (session) => session };
  vm.runInNewContext(source.slice(start, end), context);
  const image = { mimeType: 'image/png', data: 'aGVsbG8=', name: 'question.png' };
  const local = { id: 'c1', title: 'Question', category: '', updated: 10, messages: [{ role: 'user', text: 'Question', image }] };
  const remote = { id: 'c1', title: 'Question', category: '', updated: 10, messages: [{ role: 'user', text: 'Question' }] };
  const merged = context.mergeConversation(local, remote);
  assert.deepEqual(JSON.parse(JSON.stringify(merged.messages[0].image)), image);
});

let JSDOM; try { ({ JSDOM } = require('jsdom')); } catch {}
test('frontend runs without errors (jsdom)', { skip: !JSDOM && 'jsdom not installed' }, async () => {
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const w = new JSDOM(html, { url: BASE + '/', runScripts: 'outside-only', pretendToBeVisual: true }).window, errors = [];
  w.addEventListener('error', (e) => errors.push(e.message));
  let localPracticeMock = false;
  let localPracticeAnswers = null;
  let localPracticeQuestion = null;
  const localPracticeCounts = [];
  w.fetch = (u, o) => {
    if (localPracticeMock && new URL(u, BASE).pathname === '/api/v1/practice') {
      const request = JSON.parse(o?.body || '{}');
      localPracticeCounts.push(request.count);
      const answers = localPracticeAnswers || (request.topic === 'Eigenvalues' ? ['$2/3$', '$2$', '$3$', '4', '5'] : ['$2/3$', '$x^2$', 'x=2', '4', '5']);
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ result: {
        topic: request.topic,
        questions: Array.from({ length: Number(request.count) }, (_, index) => ({
          id: `local-q${index + 1}`, question: localPracticeQuestion || `Local question ${index + 1}`, hint: 'Use the given values.',
          steps: [{ title: 'Work', explanation: 'Calculate the result.' }], answer: answers[index] || '$1$'
        }))
      } }) });
    }
    return fetch(new URL(u, BASE), o ? { ...o, signal: undefined } : o);
  };
  w.matchMedia = () => ({ matches: false }); w.Element.prototype.scrollTo = () => {}; w.confirm = () => true;
  const practiceDerivativeCalls = [];
  class MockMathField extends w.HTMLElement {
    constructor() { super(); this._value = ''; }
    get value() { return this._value; }
    set value(value) {
      this._value = String(value || '');
      const visual = this.ownerDocument.createElement('span');
      visual.textContent = 'Editable mathematical expression';
      this.replaceChildren(visual);
      this.dispatchEvent(new w.Event('input', { bubbles: true }));
    }
    get errors() { return []; }
    getValue(format) {
      if (format !== 'ascii-math') return '';
      return this._value.replace(/\\frac\{(\d+)\}\{(\d+)\}/g, '$1/$2')
        .replace(/\\sin\\left\((.*?)\\right\)/g, 'sin ($1)')
        .replace(/\\times|\\cdot/g, '*').replace(/\\div/g, '-:').replace(/\\pi/g, 'pi')
        .replace(/\\(?:left|right)\b/g, '');
    }
    focus() { setTimeout(() => this.dispatchEvent(new w.Event('focus')), 0); }
    executeCommand(command) {
      if (command === 'deleteBackward') {
        this.value = this._value.slice(0, -1);
        return;
      }
      if (Array.isArray(command) && command[0] === 'insert') {
        const placeholder = /\\placeholder(?:\[[^\]]*\])?\{\}/;
        this.value = placeholder.test(this._value)
          ? this._value.replace(placeholder, command[1])
          : this._value + command[1];
      }
    }
  }
  w.customElements.define('math-field', MockMathField);
  w.math = {
    evaluate: (value) => {
      const fraction = /^([-+]?\d+(?:\.\d+)?)\/([-+]?\d+(?:\.\d+)?)$/.exec(value);
      if (fraction) return Number(fraction[1]) / Number(fraction[2]);
      if (value.replace(/\s+/g, '') === 'sin(pi/2)') return 1;
      if (/^[-+]?\d+(?:\.\d+)?$/.test(value)) return Number(value);
      throw new Error('Unsupported numeric fixture');
    },
    format: (value) => String(value),
    parse: (value) => ({ toString: () => value }),
    derivative: (value, variable) => {
      practiceDerivativeCalls.push({ value, variable });
      assert.equal(variable, 'x');
      const normalized = value.replace(/\s+/g, '').replace(/\+C$/, '');
      if (normalized !== 'x^3/3*log(x)-x^3/9') throw new Error('Unsupported derivative fixture');
      return { toString: () => 'x^2*log(x)' };
    },
    simplify: (value) => {
      const match = /^\(([\s\S]*)\)-\(([\s\S]*)\)$/.exec(value);
      return { toString: () => match && match[1] === match[2] ? '0' : value };
    }
  };
  const katexCalls = [];
  w.katex = {
    render: (source, target, options) => {
      katexCalls.push({ source, displayMode: options.displayMode });
      if ((source.match(/\{/g) || []).length !== (source.match(/\}/g) || []).length) throw new Error('Incomplete expression');
      const rendered = w.document.createElement('span');
      rendered.className = 'katex';
      rendered.textContent = 'Rendered mathematics';
      target.replaceChildren(rendered);
    }
  };
  w.renderMathInElement = (rootNode) => {
    const walker = w.document.createTreeWalker(rootNode, w.NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (/\$[^$]+\$/.test(walker.currentNode.textContent)) nodes.push(walker.currentNode);
    nodes.forEach((textNode) => {
      const fragment = w.document.createDocumentFragment();
      const pattern = /\$([^$]+)\$/g;
      let position = 0, match;
      while ((match = pattern.exec(textNode.textContent))) {
        fragment.append(textNode.textContent.slice(position, match.index));
        const target = w.document.createElement('span');
        w.katex.render(match[1], target, { displayMode: false });
        fragment.append(target);
        position = pattern.lastIndex;
      }
      fragment.append(textNode.textContent.slice(position));
      textNode.replaceWith(fragment);
    });
  };
  w.eval(fs.readFileSync(path.join(root, 'public/chat.js'), 'utf8'));
  const $ = (s) => w.document.querySelector(s), $$ = (s) => w.document.querySelectorAll(s);
  const practiceCss = fs.readFileSync(path.join(root, 'public/chat.css'), 'utf8');
  assert.match(practiceCss, /\.practice-topic-grid\{[^}]*grid-auto-rows/);
  assert.match(practiceCss, /\.practice-topic em\{[^}]*white-space:nowrap/);
  assert.match(practiceCss, /@media\(max-width:900px\)\{[\s\S]*?\.practice-topic-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(practiceCss, /\.practice-workspace,\.practice-summary\{max-width:720px/);
  const setMessage = (text, start = text.length, end = start) => {
    const editor = $('#composerEditor');
    editor.replaceChildren();
    editor.focus();
    const node = text ? w.document.createTextNode(text) : editor;
    if (text) editor.appendChild(node);
    const range = w.document.createRange();
    range.setStart(node, text ? start : 0); range.setEnd(node, text ? end : 0);
    const selection = w.getSelection(); selection.removeAllRanges(); selection.addRange(range);
    editor.dispatchEvent(new w.Event('input', { bubbles: true }));
  };
  assert.equal($$('#starters button').length, 4);
  const send = async (t) => {
    const n = $$('.msg.a').length;
    setMessage(t);
    $('#send').click();
    try {
      await until(() => $$('.msg.a').length > n);
    } catch (e) {
      const detail = $('.err')?.textContent || $('.think')?.textContent || $('#msgs')?.textContent || '';
      throw new Error(e.message + (errors.length ? ': ' + errors.join('; ') : '') + (detail ? ': ' + detail : ''));
    }
  };
  await send('hi'); assert.match($('.msg.a').textContent, /Hello from mock Gemini/);
  assert.equal($$('.row .ti').length, 1, 'a new conversation should appear once in history');
  assert.equal($$('.row .ti')[0].textContent, 'hi', 'history titles should come from the first user message');
  await send('MATH_RENDER_FIXTURE');
  assert.doesNotMatch($('.msg.a:last-child').textContent, /\\(?:arccos|sqrt|frac|int)\b/, 'rendered answers should not expose supported LaTeX commands as plain text');
  assert.ok(katexCalls.some(({ source }) => source === '\\arccos(x)'), 'bare inverse trigonometric notation should reach KaTeX');
  assert.ok(katexCalls.some(({ source }) => source === '\\frac{1}{2}'), 'fraction delimiters should reach KaTeX');
  await send('Differentiate x^2'); assert.ok($('.steps li') && $('.answer'));
  assert.equal($$('.msg.a:last-child .export-btn').length, 3);
  $('#mathToggle').click(); assert.equal($('#mathEditor').hidden, false);
  assert.equal($('#mathSourceLabel').hidden, false);
  assert.equal($('#composerEditor').getAttribute('aria-label'), 'Message with editable mathematical expressions');
  setMessage('Rapid input ');
  [...$$('[data-insert]')].find((button) => button.textContent === 'Fraction').click();
  const rapidField = $('#composerEditor math-field');
  const rapidInput = new w.InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: '7' });
  $('#composerEditor').dispatchEvent(rapidInput);
  assert.equal(rapidInput.defaultPrevented, true, 'the first keystroke must not become surrounding prose while MathLive focuses');
  await until(() => rapidField.value.includes('7'));
  assert.ok($('#in').value.startsWith('Rapid input $'), 'the first keystroke should be inserted into the visual math field');
  assert.doesNotMatch($('#in').value, /\$[^$]*\$ 7/, 'the first keystroke must not be appended after the math field');
  assert.equal($$('#equationList .equation-item').length, 1, 'inserted equations should have individual selection and deletion controls');
  setMessage('Evaluate ');
  [...$$('[data-insert]')].find((button) => button.textContent.trim() === 'Fraction').click();
  const evaluatedFraction = $('#composerEditor math-field');
  evaluatedFraction.value = '\\frac{3}{4}';
  evaluatedFraction.dispatchEvent(new w.Event('input', { bubbles: true }));
  $('#evaluateEquation').click();
  assert.match($('#calculatorResult').textContent, /0\.75/, 'the calculator should evaluate a numeric fraction');
  setMessage('Evaluate ');
  $('#addEquation').click();
  const evaluatedTrig = $('#composerEditor math-field');
  evaluatedTrig.value = '\\sin\\left(\\pi\\div2\\right)';
  evaluatedTrig.dispatchEvent(new w.Event('input', { bubbles: true }));
  $('#evaluateEquation').click();
  assert.match($('#calculatorResult').textContent, /1/, 'the calculator should normalize MathLive division syntax in trigonometric expressions');
  setMessage('Equation 1: ');
  $('#addEquation').click();
  const firstEquation = $('#composerEditor math-field');
  $('#addEquation').click();
  assert.equal($$('#composerEditor math-field').length, 1, 'a blank equation should block duplicate empty equations');
  firstEquation.value = '\\frac{\\placeholder{}}{\\placeholder{}}';
  $('#addEquation').click();
  assert.equal($$('#composerEditor math-field').length, 1, 'an incomplete template should block adding another equation');
  firstEquation.value = 'x^2=4';
  firstEquation.dispatchEvent(new w.Event('input', { bubbles: true }));
  $('#addEquation').click();
  assert.equal($$('#composerEditor math-field').length, 2, 'Add equation should create a separate editable field');
  assert.equal($$('#equationList .equation-item').length, 2, 'each equation should have its own controls');
  [...$$('#equationList .equation-item button[aria-label^="Delete"]')].at(-1).click();
  assert.equal($$('#composerEditor math-field').length, 1, 'deleting one equation should preserve the other');
  $('#undoEquation').click();
  assert.equal($$('#composerEditor math-field').length, 2, 'Undo should restore a deleted equation');
  $('#redoEquation').click();
  assert.equal($$('#composerEditor math-field').length, 1, 'Redo should reapply the deletion');
  $('#resetWorkspace').click();
  assert.equal($$('#composerEditor math-field').length, 0, 'Reset should return the workspace to its initial state');
  setMessage('Please solve ');
  const insertionButtons = [...$$('[data-insert]')];
  for (const label of ['Fraction', 'Superscript', 'Subscript', 'Square root', 'Nth root', 'Integral',
    'Double integral', 'Triple integral', 'Summation', 'Limit', 'Derivative', 'Partial derivative',
    'α', 'β', 'θ', '≤', '≥', '≠', 'Matrix product', 'Matrix inverse', 'Parentheses', 'Brackets', 'Braces',
    '0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'sin', 'cos', 'tan', 'sin⁻¹', 'cos⁻¹', 'tan⁻¹',
    'log₁₀', 'ln', 'exp', 'π', 'e', '!', '÷', '×']) {
    assert.ok(insertionButtons.some((button) => button.textContent.trim() === label), `${label} calculator key should exist`);
  }
  assert.equal($$('#mathEditor details.math-key-group').length, 6, 'calculator keys should be organized into collapsible groups');
  assert.equal($('#evaluateEquation').disabled, false);
  insertionButtons.forEach((button) => {
    const source = button.dataset.insert;
    const editableSource = source.replace(/\{\}/g, '{\\placeholder{}}');
    setMessage('Please solve ');
    button.click();
    assert.ok($('#in').value.includes(editableSource), `${button.textContent} should synchronize its LaTeX source`);
    assert.ok($('#in').value.startsWith('Please solve '), `${button.textContent} should preserve existing text`);
    assert.equal($('#composerEditor math-field').value, editableSource, `${button.textContent} should be inserted as a directly editable field`);
    assert.ok($('#mathPreview').querySelector('.katex'), `${button.textContent} should update the rendered preview`);
    assert.doesNotMatch($('#mathPreview').textContent, /\\(?:frac|sqrt|int|sum|lim|alpha|beta|theta|pi|begin|left)/, `${button.textContent} must not leave raw LaTeX in the preview`);
    if (source.includes('{}')) assert.ok(katexCalls.at(-1).source.includes('\\square'), `${button.textContent} should render an editable placeholder`);
  });
  const finalField = $('#composerEditor math-field');
  finalField.value = finalField.value.replace(/\\placeholder\{\}/g, 'x');
  finalField.dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.equal($('#send').disabled, false, 'button-inserted expressions should enable chat submission');
  setMessage('');
  [...$$('[data-insert]')].find((button) => button.textContent === 'Fraction').click();
  const editableFraction = $('#composerEditor math-field');
  assert.match($('#in').value, /\$\\frac\{\\placeholder\{\}\}\{\\placeholder\{\}\}\$/);
  assert.equal($('#send').disabled, true, 'empty mathematical slots must not be submitted');
  assert.match($('#composerError').textContent, /Complete the empty parts/);
  editableFraction.value = '\\frac{3}{4}';
  editableFraction.dispatchEvent(new w.Event('input', { bubbles: true }));
  assert.match($('#in').value, /\$\\frac\{3\}\{4\}\$/);
  assert.equal($('#send').disabled, false, 'completed mathematical fields should be submittable');
  setMessage('Solve x= ');
  [...$$('[data-insert]')].find((button) => button.textContent === 'Fraction').click();
  assert.match($('#in').value, /^Solve x= \$\\frac\{\\placeholder\{\}\}\{\\placeholder\{\}\}\$/);
  setMessage('Matrix A = ');
  const cells = $$('#matrixGrid input');
  ['1', '2', '3', '4'].forEach((value, i) => { cells[i].value = value; cells[i].dispatchEvent(new w.Event('input')); });
  $('#insertMatrix').click();
  assert.match($('#in').value, /\$\\begin\{bmatrix\}1 & 2 \\\\ 3 & 4\\end\{bmatrix\}\$/);
  setMessage('Find the determinant of ');
  $('#insertDeterminant').click();
  assert.match($('#in').value, /\$\\begin\{vmatrix\}1 & 2 \\\\ 3 & 4\\end\{vmatrix\}\$/);
  assert.equal($('#mathPreview').textContent.includes('\\begin'), false, 'math editor should not rely on raw LaTeX as its preview');
  const edited = $('#in').value, assistantCount = $$('.msg.a').length;
  $('#send').click();
  await until(() => $$('.msg.a').length > assistantCount);
  assert.ok(seen.at(-1).includes(edited.trim()), 'inserted equation and matrix reach Gemini');
  await send('MULTI_FIXTURE: solve 2+3; solve x+1=4; solve x^2=9');
  assert.equal($$('.multi-solution').length, 3);
  assert.equal($('#welcome').hidden, true);
  $('#theme').value = 'dark'; $('#theme').dispatchEvent(new w.Event('change'));
  assert.equal(w.document.documentElement.dataset.theme, 'dark'); assert.equal(w.localStorage.getItem('ema_theme'), 'dark');
  $('#nav [data-view=lib]').click(); assert.equal($('#app').dataset.view, 'lib');
  $('#lq').value = 'Laplace'; $('#lf').dispatchEvent(new w.Event('submit', { cancelable: true })); await until(() => $('#lres .fcard'));
  $('#lq').value = 'EmptyTopic'; $('#lf').dispatchEvent(new w.Event('submit', { cancelable: true })); await until(() => $('#lres .empty'));
  assert.match($('#lres .empty').textContent, /No formulas found/);
  $('#lq').value = 'ErrorTopic'; $('#lf').dispatchEvent(new w.Event('submit', { cancelable: true })); await until(() => $('#lres .err'));
  $('#nav [data-view=prac]').click();
  assert.equal($('#prac h2').textContent, 'Practice Centre');
  assert.match($('#prac .practice-heading p').textContent, /Choose a mathematics topic/);
  $('#theme').value = 'light'; $('#theme').dispatchEvent(new w.Event('change'));
  assert.equal(w.document.documentElement.dataset.theme, 'light');
  assert.equal($$('.practice-topic.selected').length, 1, 'only one practice topic should be selected');
  [...$$('.practice-topic')].find((button) => button.dataset.practiceTopic === 'Vector Calculus').click();
  assert.equal($$('.practice-topic.selected').length, 1);
  assert.equal($('#pq').value, 'Vector Calculus');
  [...$$('.practice-topic')].find((button) => button.dataset.practiceTopic === 'Calculus').click();
  assert.deepEqual([...$('#pn').options].map((option) => option.value), ['5', '10', '15', '20', 'custom']);
  $('#pq').value = 'Calculus'; $('#pn').value = '5'; $('#pd').value = 'medium';
  $('#pf').dispatchEvent(new w.Event('submit', { cancelable: true }));
  await until(() => !$('#practiceWorkspace').hidden);
  assert.match($('#practiceCounter').textContent, /Question 1 of 5/);
  assert.match($('#practiceHintText').textContent, /Hint: H1/);
  $('#practiceHint').click(); assert.equal($('#practiceHintText').hidden, false);
  $('#practiceSolution').click();
  assert.equal($('#practiceSolutionText').hidden, false);
  assert.match($('#practiceSolutionText').textContent, /Final answer/);
  assert.ok($('#practiceSolutionText .katex'), 'step-by-step solution math should render');
  $('#practiceCheck').click();
  assert.match($('#practiceFeedback').textContent, /Enter an answer/);
  assert.equal(JSON.parse(w.localStorage.getItem('ema_practice_active')).attempted, 0, 'empty submissions must not count as attempts');
  $('#practiceAnswer').value = '1/2'; $('#practiceAnswer').dispatchEvent(new w.Event('input'));
  $('#practiceCheck').click(); assert.match($('#practiceFeedback').textContent, /Not equivalent/);
  assert.match($('#practiceFeedback').textContent, /Expected answer/);
  assert.ok($('#practiceFeedback .katex'), 'expected answers should be rendered as mathematics');
  assert.equal(JSON.parse(w.localStorage.getItem('ema_practice_active')).attempted, 1);
  $('#practiceAnswer').value = '4/6'; $('#practiceAnswer').dispatchEvent(new w.Event('input'));
  assert.equal($('#practiceFeedback').hidden, true, 'editing an answer should invalidate stale feedback');
  $('#practiceCheck').click(); assert.match($('#practiceFeedback').textContent, /Correct/);
  $('#practiceCheck').click();
  assert.equal(JSON.parse(w.localStorage.getItem('ema_practice_active')).attempted, 1, 'rechecking a question must not inflate unique question attempts');
  assert.ok(w.localStorage.getItem('ema_practice_active'), 'active practice progress should be persisted');
  $('#practiceNext').click(); assert.match($('#practiceCounter').textContent, /Question 2 of 5/);
  $('#practiceAnswer').value = 'x^2'; $('#practiceAnswer').dispatchEvent(new w.Event('input'));
  $('#practiceCheck').click(); assert.match($('#practiceFeedback').textContent, /Correct/);
  $('#practiceAnswer').value = 'x+1'; $('#practiceAnswer').dispatchEvent(new w.Event('input'));
  $('#practiceCheck').click(); assert.match($('#practiceFeedback').textContent, /Unable to verify automatically/);
  $('#practicePrevious').click(); assert.match($('#practiceCounter').textContent, /Question 1 of 5/);
  assert.equal($('#practiceAnswer').value, '4/6');
  $('#practiceNext').click(); $('#practiceNext').click();
  assert.match($('#practiceCounter').textContent, /Question 3 of 5/);
  $('#practiceAnswer').value = 'y=2'; $('#practiceAnswer').dispatchEvent(new w.Event('input'));
  $('#practiceCheck').click();   assert.match($('#practiceFeedback').textContent, /Unable to verify automatically/);
  $('#practiceAnswer').value = '2'; $('#practiceAnswer').dispatchEvent(new w.Event('input'));
  $('#practiceCheck').click(); assert.match($('#practiceFeedback').textContent, /Correct/);
  $('#practiceNext').click(); $('#practiceNext').click(); $('#practiceNext').click();
  assert.equal(w.localStorage.getItem('ema_practice_active'), null, 'completed practice sessions should clear the active-session restore key');
  let practiceHistory = JSON.parse(w.localStorage.getItem('ema_practice_history') || '[]');
  assert.equal(practiceHistory.length, 1, 'completed practice sessions should be saved');
  assert.match($('#practiceSummary').textContent, /Total questions\s*5[\s\S]*Answered\s*3[\s\S]*Correct\s*2[\s\S]*Incorrect\s*0[\s\S]*Unanswered\s*2[\s\S]*100%/);
  assert.match($('#practiceHistory').textContent, /Calculus[\s\S]*medium[\s\S]*2\/5[\s\S]*100%[\s\S]*Answered[\s\S]*3[\s\S]*Correct[\s\S]*2[\s\S]*Incorrect[\s\S]*0[\s\S]*Unanswered[\s\S]*2/);
  assert.deepEqual(
    (({ topic, difficulty, total, completed, attempted, answered, skipped, correct, incorrect, inconclusive, unanswered, accuracy, endedEarly }) =>
      ({ topic, difficulty, total, completed, attempted, answered, skipped, correct, incorrect, inconclusive, unanswered, accuracy, endedEarly }))(practiceHistory[0]),
    { topic: 'Calculus', difficulty: 'medium', total: 5, completed: true, attempted: 3, answered: 3, skipped: 2,
      correct: 2, incorrect: 0, inconclusive: 1, unanswered: 2, accuracy: 100, endedEarly: false },
    'stored session counters should be derived from its question states'
  );
  assert.equal($('#practiceSetup').hidden, true, 'the completion view should not leave setup controls behind it');
  localPracticeMock = true;
  const startPractice = async (topic, count = 5, customCount = 13) => {
    if (!$('#practiceSummary').hidden) $('#practiceBack').click();
    [...$$('.practice-topic')].find((button) => button.dataset.practiceTopic === topic).click();
    $('#pn').value = count === 'custom' ? 'custom' : String(count);
    $('#pn').dispatchEvent(new w.Event('change'));
    if (count === 'custom') $('#pnCustom').value = String(customCount);
    $('#pd').value = 'easy';
    $('#pf').dispatchEvent(new w.Event('submit', { cancelable: true }));
    await until(() => !$('#practiceWorkspace').hidden);
  };
  const checkPracticeAnswer = (answer) => {
    $('#practiceAnswer').value = answer;
    $('#practiceAnswer').dispatchEvent(new w.Event('input'));
    $('#practiceCheck').click();
  };
  await startPractice('Calculus');
  const practiceKeyboardKeys = [
    'fraction', 'nested-fraction', 'power', 'subscript', 'square-root', 'nth-root', 'integral',
    'definite-integral', 'derivative', 'partial-derivative', 'limit', 'summation', 'matrix',
    'determinant', 'parentheses', 'brackets', 'absolute-value', 'pi', 'theta', 'infinity',
    'plus-minus', 'less-equal', 'greater-equal', 'sin', 'cos', 'tan', 'log', 'ln'
  ];
  practiceKeyboardKeys.forEach((key) => assert.ok($(`[data-practice-key="${key}"]`), `${key} keyboard key should exist`));
  assert.equal(
    Array.from($$('.practice-math-key-group')).find((group) => group.querySelector('summary').textContent === 'Fractions, powers and brackets').open,
    true,
    'the keyboard should open with its fraction and bracket templates visible'
  );
  assert.equal($('#practiceMathKeyboardToggle').textContent, 'Math Keyboard');
  $('#practiceAnswer').value = 'keep this answer';
  $('#practiceAnswer').dispatchEvent(new w.Event('input'));
  $('#practiceAnswer').setSelectionRange(5, 5);
  $('#practiceMathKeyboardToggle').click();
  assert.equal($('#practiceMathKeyboardBackdrop').hidden, false);
  $('#practiceKeyboardDone').click();
  assert.equal($('#practiceAnswer').value, 'keep this answer', 'opening and closing the keyboard without edits must preserve the answer');
  $('#practiceAnswer').value = 'answer=';
  $('#practiceAnswer').dispatchEvent(new w.Event('input'));
  $('#practiceAnswer').setSelectionRange(7, 7);
  $('#practiceMathKeyboardToggle').click();
  $('#practiceMathField').focus();
  $('[data-practice-key="one"]').click();
  $('#practiceKeyboardBackspace').click();
  assert.equal($('#practiceMathField').value, '', 'Backspace should edit the keyboard expression');
  $('[data-practice-key="fraction"]').click();
  $('#practiceKeyboardClear').click();
  assert.equal($('#practiceMathField').value, '', 'Clear should remove the keyboard expression');
  $('[data-practice-key="fraction"]').click();
  $('[data-practice-key="three"]').click();
  $('[data-practice-key="four"]').click();
  assert.ok($('#practiceMathPreview .katex'), 'keyboard expressions should render in the KaTeX preview');
  $('#practiceKeyboardDone').click();
  assert.equal($('#practiceAnswer').value, 'answer=3/4', 'Done should convert an editable fraction and insert it at the saved cursor');
  for (const answer of ['2/3', 'x^2', '2', '4', '5']) {
    checkPracticeAnswer(answer);
    assert.match($('#practiceFeedback').textContent, /Correct/);
    $('#practiceNext').click();
  }
  practiceHistory = JSON.parse(w.localStorage.getItem('ema_practice_history') || '[]');
  assert.equal(practiceHistory.length, 2, 'a new session must preserve the previous result');
  assert.match($('#practiceSummary').textContent, /Total questions\s*5[\s\S]*Answered\s*5[\s\S]*Correct\s*5[\s\S]*Incorrect\s*0[\s\S]*Unanswered\s*0[\s\S]*100%/);
  await startPractice('Eigenvalues');
  for (const answer of ['0', '0', '0', '0', '0']) {
    checkPracticeAnswer(answer);
    assert.match($('#practiceFeedback').textContent, /Not equivalent/);
    $('#practiceNext').click();
  }
  practiceHistory = JSON.parse(w.localStorage.getItem('ema_practice_history') || '[]');
  assert.equal(practiceHistory.length, 3);
  assert.match($('#practiceSummary').textContent, /Total questions\s*5[\s\S]*Answered\s*5[\s\S]*Correct\s*0[\s\S]*Incorrect\s*5[\s\S]*Unanswered\s*0[\s\S]*0%/);
  await startPractice('Calculus');
  checkPracticeAnswer('2/3');
  $('#practiceNext').click();
  $('#practiceNext').click();
  checkPracticeAnswer('0');
  $('#practiceNext').click();
  $('#practiceNext').click(); $('#practiceNext').click();
  practiceHistory = JSON.parse(w.localStorage.getItem('ema_practice_history') || '[]');
  assert.equal(practiceHistory.length, 4);
  assert.match($('#practiceSummary').textContent, /Total questions\s*5[\s\S]*Answered\s*2[\s\S]*Correct\s*1[\s\S]*Incorrect\s*1[\s\S]*Unanswered\s*3[\s\S]*50%/);
  await startPractice('Eigenvalues');
  $('#practiceExit').click();
  practiceHistory = JSON.parse(w.localStorage.getItem('ema_practice_history') || '[]');
  assert.equal(practiceHistory.length, 5, 'ending an unanswered session early must still save one history record');
  assert.match($('#practiceSummary').textContent, /Session ended early[\s\S]*Total questions\s*5[\s\S]*Answered\s*0[\s\S]*Unanswered\s*5/);
  assert.match($('#practiceHistory').textContent, /Ended early/);
  $('#practiceAgain').click();
  await until(() => !$('#practiceWorkspace').hidden);
  const firstEarlySession = JSON.parse(w.localStorage.getItem('ema_practice_active'));
  assert.equal(firstEarlySession.topic, 'Eigenvalues');
  assert.equal(firstEarlySession.total, 5);
  assert.deepEqual(firstEarlySession.answers, {}, 'Practise Again should create a fresh session');
  $('#practiceExit').click();
  assert.equal(JSON.parse(w.localStorage.getItem('ema_practice_history')).length, 6);
  $('#practiceBack').click();
  assert.equal($('#practiceSummary').hidden, true);
  assert.equal($('#practiceSetup').hidden, false);
  await startPractice('Laplace Transforms', 15);
  assert.match($('#practiceCounter').textContent, /Question 1 of 15/);
  assert.deepEqual(localPracticeCounts.slice(-2), [10, 5], '15 questions should use only the two batches permitted by the existing API');
  const fifteenQuestionSession = JSON.parse(w.localStorage.getItem('ema_practice_active'));
  assert.equal(new Set(fifteenQuestionSession.questions.map((question) => question.id)).size, 15, 'combined batches must retain unique question identities');
  $('#practiceExit').click();
  assert.equal(JSON.parse(w.localStorage.getItem('ema_practice_history')).length, 7);
  const firstHistory = $('#practiceHistory .practice-history-item');
  firstHistory.querySelector('summary').click();
  assert.equal(firstHistory.open, true, 'selecting a history row should open detailed results');
  assert.equal(firstHistory.querySelectorAll('.practice-history-question').length, 15);
  assert.ok(firstHistory.querySelector('.katex'), 'history question and answer formulas should render');
  assert.doesNotMatch(firstHistory.textContent, /\\(?:frac|arccos|int)\b/, 'history details must not leak raw LaTeX');
  const countStart = localPracticeCounts.length;
  await startPractice('Fourier Series', 20);
  assert.equal(JSON.parse(w.localStorage.getItem('ema_practice_active')).questions.length, 20);
  assert.match($('#practiceCounter').textContent, /Question 1 of 20/);
  assert.equal($('#practiceProgress').getAttribute('aria-valuenow'), '0');
  $('#practiceNext').click();
  assert.match($('#practiceCounter').textContent, /Question 2 of 20/);
  assert.equal($('#practiceProgress').getAttribute('aria-valuenow'), '5');
  $('#practicePrevious').click();
  assert.match($('#practiceCounter').textContent, /Question 1 of 20/);
  assert.equal($('#practiceProgress').getAttribute('aria-valuenow'), '0', 'Previous should remove the skipped state when returning to an unanswered question');
  for (let i = 0; i < 19; i++) $('#practiceNext').click();
  assert.match($('#practiceCounter').textContent, /Question 20 of 20/);
  assert.equal($('#practiceProgress').getAttribute('aria-valuenow'), '95');
  assert.equal($('#practiceNext').textContent, 'Complete session');
  $('#practiceNext').click();
  assert.match($('#practiceSummary').textContent, /Total questions\s*20[\s\S]*Answered\s*0[\s\S]*Unanswered\s*20/);
  assert.deepEqual(localPracticeCounts.slice(countStart), [10, 10], '20 selected questions should be generated in exact 10-question batches');
  $('#practiceBack').click();
  const customStart = localPracticeCounts.length;
  await startPractice('Vector Calculus', 'custom', 13);
  const customSession = JSON.parse(w.localStorage.getItem('ema_practice_active'));
  assert.equal(customSession.total, 13);
  assert.equal(customSession.questions.length, 13, 'custom count should produce exactly the requested number of questions');
  assert.match($('#practiceCounter').textContent, /Question 1 of 13/);
  assert.equal($('#practiceProgress').getAttribute('aria-valuenow'), '0');
  assert.deepEqual(localPracticeCounts.slice(customStart), [10, 3], 'custom counts should batch the remainder exactly');
  $('#practiceExit').click();
  assert.match($('#practiceSummary').textContent, /Session ended early[\s\S]*Total questions\s*13[\s\S]*Answered\s*0[\s\S]*Unanswered\s*13/);
  $('#practiceBack').click();
  const maxCustomStart = localPracticeCounts.length;
  await startPractice('Vector Calculus', 'custom', 100);
  assert.equal(JSON.parse(w.localStorage.getItem('ema_practice_active')).questions.length, 100, 'the custom upper bound should be supported');
  assert.deepEqual(localPracticeCounts.slice(maxCustomStart), Array(10).fill(10), '100 questions should use ten valid API batches');
  $('#practiceExit').click(); $('#practiceBack').click();
  const invalidCountStart = localPracticeCounts.length;
  $('#pn').value = 'custom'; $('#pn').dispatchEvent(new w.Event('change')); $('#pnCustom').value = '101';
  $('#pf').dispatchEvent(new w.Event('submit', { cancelable: true }));
  assert.match($('#practiceError').textContent, /1 to 100/);
  assert.equal(localPracticeCounts.length, invalidCountStart, 'invalid custom counts must not call the practice API');
  $('#pnCustom').value = '';
  $('#pf').dispatchEvent(new w.Event('submit', { cancelable: true }));
  assert.match($('#practiceError').textContent, /1 to 100/);
  assert.equal(localPracticeCounts.length, invalidCountStart, 'blank custom counts must not call the practice API');
  localPracticeAnswers = ['-1/2'];
  await startPractice('Calculus');
  for (const equivalent of ['-1/2', '-0.5', '-0.500']) {
    checkPracticeAnswer(equivalent);
    assert.match($('#practiceFeedback').textContent, /Correct/, `equivalent fraction ${equivalent} should be accepted`);
  }
  assert.equal(JSON.parse(w.localStorage.getItem('ema_practice_active')).attempted, 1, 'equivalent resubmissions should count as one attempted question');
  $('#practiceExit').click(); $('#practiceBack').click();
  localPracticeAnswers = ['Maximum: x=0, y=3; Minimum: x=2, y=-1'];
  localPracticeQuestion = 'Find the absolute maximum and minimum, including their x-values.';
  await startPractice('Calculus');
  checkPracticeAnswer('minimum x-coordinate=2, y=-1.000, maximum x-coordinate=0, y=3.0');
  assert.match($('#practiceFeedback').textContent, /Correct/, 'reordered maximum/minimum answers with equivalent decimals should be accepted');
  $('#practiceExit').click(); $('#practiceBack').click();
  localPracticeAnswers = ['x^3/3*ln(x)-x^3/9+C'];
  localPracticeQuestion = 'Integrate x^2 ln(x) with respect to x.';
  await startPractice('Calculus');
  const derivativeCallCount = practiceDerivativeCalls.length;
  checkPracticeAnswer('x^3/3*ln(x)-x^3/9');
  assert.match($('#practiceFeedback').textContent, /Correct/,
    'integration answers equivalent up to a constant should be accepted');
  assert.equal(practiceDerivativeCalls.length, derivativeCallCount + 2, 'integration comparison should differentiate both expressions');
  $('#practiceExit').click(); $('#practiceBack').click();
  localPracticeAnswers = null;
  localPracticeQuestion = null;
  const cid = w.localStorage.getItem('ema_cid');
  await until(async () => 1 && false || true, 1);
  let saved; for (let i = 0; i < 40 && !saved; i++) { const r = await call('GET', '/api/v1/conversations', { headers: { 'x-client-id': cid } }); if (r.body.result.conversations[0]?.messages.length >= 4) saved = true; else await sleep(100); }
  assert.ok(saved, 'conversation should be saved on the server');
  const firstConversationId = w.localStorage.getItem('ema_current_session');
  $('#new').click();
  assert.equal($('#welcome').hidden, false, 'New chat should open an independent empty conversation');
  await send('Solve $\\frac{3}{4}$');
  assert.equal($$('.row .ti').length, 2, 'creating a second chat should not overwrite the first');
  assert.match($$('.row .ti')[0].textContent, /^Solve 3\/4$/, 'LaTeX should be normalized into a readable title');
  assert.equal($$('.msg.u .katex').length, 1, 'user message mathematics should render with KaTeX');
  const secondConversationId = w.localStorage.getItem('ema_current_session');
  assert.notEqual(secondConversationId, firstConversationId, 'each conversation should have its own id');
  assert.equal(JSON.parse(w.localStorage.getItem('ema_sessions')).length, 2, 'local history should persist both conversations');
  [...$$('.row .ti')].at(-1).click();
  assert.match($('#msgs').textContent, /Hello from mock Gemini/);
  assert.doesNotMatch($('#msgs').textContent, /Solve 3\/4/, 'switching chats should restore only that conversation');
  [...$$('.row .ti')][0].click();
  assert.match($('#msgs').textContent, /Solve Rendered mathematics/, 'switching back should restore the other conversation');
  $('#new').click();
  const longPrompt = 'Solve $x^2 + 2x + 3x + 4x + 5x + 6x + 7x + 8x + 9x + 10x + 11x + 12x + 13x + 14x + 15x + 16x + 17x$';
  await send(longPrompt);
  assert.ok($$('.row .ti')[0].textContent.length <= 72, 'long mathematical titles should be bounded');
  assert.doesNotMatch($$('.row .ti')[0].textContent, /undefined|null|\$|\\frac|\{/i, 'history titles must not expose raw markup or invalid values');
  const firstRow = [...$$('.row')].find((row) => row.querySelector('.ti').textContent === 'hi');
  firstRow.querySelector('.del').click();
  await until(() => ![...$$('.row .ti')].some((button) => button.textContent === 'hi'));
  $('#gear').click(); $('#clear').click();
  await until(() => $$('.row .ti').length === 0);
  assert.deepEqual(JSON.parse(w.localStorage.getItem('ema_sessions')), [], 'Clear history should remove every local conversation');
  let serverHistory;
  for (let i = 0; i < 40; i++) {
    serverHistory = await call('GET', '/api/v1/conversations', { headers: { 'x-client-id': cid } });
    if (serverHistory.body.result.conversations.length === 0) break;
    await sleep(50);
  }
  assert.equal(serverHistory.body.result.conversations.length, 0, 'individual and bulk deletions should remove server history');
  const savedPracticeIds = JSON.parse(w.localStorage.getItem('ema_practice_history') || '[]').map((session) => session.id);
  w.eval(fs.readFileSync(path.join(root, 'public/chat.js'), 'utf8'));
  await sleep(100);
  assert.equal($$('.practice-history-item').length, savedPracticeIds.length, 'reinitializing the page should reopen the same saved history without duplicates');
  assert.deepEqual(JSON.parse(w.localStorage.getItem('ema_practice_history') || '[]').map((session) => session.id), savedPracticeIds);
  assert.equal($$('.practice-history-item').length, 13, 'all sessions should remain available after reinitialization');
  assert.deepEqual(errors, []);
});
