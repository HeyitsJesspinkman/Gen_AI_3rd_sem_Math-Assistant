// Stores API keys, webhooks and conversations. Local: JSON files. Online: Upstash Redis (if configured).
const fs = require('fs');
const path = require('path');
const URL_ = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const ROOT = process.env.DATA_DIR || (process.env.VERCEL ? '/tmp' : __dirname);
const redisKey = (n) => (n === 'db' ? 'ciap_db' : 'ciap_' + n);
const file = (n) => path.join(ROOT, n === 'db' ? 'data.json' : path.join('data', n + '.json'));
const empty = (n) => (n === 'db' ? { keys: [], webhooks: [] } : { items: [] });

async function redis(cmd) {
  const r = await fetch(URL_, { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN }, body: JSON.stringify(cmd) });
  return (await r.json()).result;
}
async function load(name = 'db') {
  if (URL_ && TOKEN) { const v = await redis(['GET', redisKey(name)]); return v ? JSON.parse(v) : empty(name); }
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return empty(name); }
}
async function save(db, name = 'db') {
  if (URL_ && TOKEN) { await redis(['SET', redisKey(name), JSON.stringify(db)]); return; }
  fs.mkdirSync(path.dirname(file(name)), { recursive: true });
  fs.writeFileSync(file(name), JSON.stringify(db));
}
module.exports = { load, save };
