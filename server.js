// Buddy chat — tiny Node server (no dependencies).
// Serves public/ and proxies chat to the Anthropic Messages API with streaming.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const API_KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.MODEL || 'claude-opus-5-5';
const MAX_TOKENS = +process.env.MAX_TOKENS || 1024;
const RATE_LIMIT = +process.env.RATE_LIMIT || 20;            // messages per IP per window
const RATE_WINDOW_MS = (+process.env.RATE_WINDOW_MIN || 10) * 60e3;
const MAX_MSG_CHARS = 4000;
const MAX_HISTORY = 20;

const SYSTEM = process.env.SYSTEM_PROMPT ||
  'You are a friendly, concise assistant in a minimal terminal-style chat. Reply in plain text ' +
  '(no markdown headings, no tables; short lists are ok). Keep answers brief unless asked for detail. ' +
  'A tiny glowing ASCII character called Buddy lives on the input line; mention him rarely, only if it fits.';

const PUBLIC = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };

// --- per-IP rate limit (in memory) ---
const hits = new Map();
function limited(ip) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter(t => now - t < RATE_WINDOW_MS);
  if (list.length >= RATE_LIMIT) { hits.set(ip, list); return true; }
  list.push(now); hits.set(ip, list); return false;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some(t => now - t < RATE_WINDOW_MS)) hits.delete(k); }, 60e3).unref();

function json(res, code, obj) { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); }

function clientIp(req) {
  const xf = req.headers['x-forwarded-for'];
  return (xf ? xf.split(',')[0] : req.socket.remoteAddress || '').trim();
}

function readBody(req, limit = 200e3) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > limit) { reject(new Error('too_big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// keep only valid, alternating user/assistant turns that end on user
function clean(messages) {
  if (!Array.isArray(messages)) return null;
  const out = [];
  for (const m of messages.slice(-MAX_HISTORY)) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant') || typeof m.content !== 'string') continue;
    const content = m.content.trim(); if (!content) continue;
    if (content.length > MAX_MSG_CHARS) return 'too_long';
    if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += '\n\n' + content;
    else out.push({ role: m.role, content });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  if (!out.length || out[out.length - 1].role !== 'user') return null;
  return out;
}

async function chat(req, res) {
  if (!API_KEY) return json(res, 503, { error: 'not_configured' });
  if (limited(clientIp(req))) return json(res, 429, { error: 'rate_limited' });
  let body;
  try { body = JSON.parse(await readBody(req)); } catch { return json(res, 400, { error: 'bad_request' }); }
  const messages = clean(body.messages);
  if (messages === 'too_long') return json(res, 413, { error: 'too_long' });
  if (!messages) return json(res, 400, { error: 'bad_request' });

  const ac = new AbortController();
  res.on('close', () => ac.abort());

  let upstream;
  try {
    upstream = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: ac.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: MAX_TOKENS, system: SYSTEM, messages, stream: true }),
    });
  } catch (e) { return json(res, 502, { error: 'upstream' }); }

  if (!upstream.ok) {
    const detail = await upstream.text().catch(() => '');
    console.error('anthropic error', upstream.status, detail.slice(0, 500));
    return json(res, upstream.status === 429 ? 429 : 502, { error: upstream.status === 429 ? 'rate_limited' : 'upstream' });
  }

  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-cache', 'x-accel-buffering': 'no' });
  const dec = new TextDecoder(); let buf = '';
  try {
    for await (const chunk of upstream.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') res.write(ev.delta.text);
        else if (ev.type === 'error') console.error('stream error', ev.error);
      }
    }
  } catch (e) { if (e.name !== 'AbortError') console.error('stream failed', e.message); }
  res.end();
}

function serveStatic(req, res) {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p === '/') p = '/index.html';
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/api/chat') return chat(req, res).catch(e => { console.error(e); if (!res.headersSent) json(res, 500, { error: 'server' }); else res.end(); });
  if (req.method === 'GET' && req.url === '/healthz') return json(res, 200, { ok: true, model: MODEL, configured: !!API_KEY });
  if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res);
  res.writeHead(405); res.end();
}).listen(PORT, () => console.log(`Buddy listening on :${PORT} (model ${MODEL})`));
