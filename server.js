/* Discord Checker — static host + SOCKS5/HTTP relay — made by bazilik */
'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { SocksProxyAgent } = require('socks-proxy-agent');
const { HttpsProxyAgent } = require('https-proxy-agent');

const PORT = process.env.PORT || 8787;
const TOKEN = process.env.RELAY_TOKEN || '';
const ROOT = path.resolve(__dirname, 'public');

const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const ALLOWED_EMAILS = (process.env.ALLOWED_EMAILS || '')
  .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const AUTH = GOOGLE_CLIENT_ID.length > 0;
const SESSION_TTL = 12 * 3600e3;
const sessions = new Map();

const SELF_URL = process.env.RENDER_EXTERNAL_URL || process.env.SELF_URL || '';
const PING_EVERY = 10 * 60e3;
const STARTED = Date.now();
let lastInbound = Date.now();

process.on('uncaughtException', e => console.error('uncaught', e));
process.on('unhandledRejection', e => console.error('unhandled', e));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

const hits = new Map();
function limited(ip) {
  const now = Date.now();
  let e = hits.get(ip);
  if (!e || now - e.t > 1000) { e = { t: now, n: 0 }; hits.set(ip, e); }
  e.n++;
  return e.n > 600;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (now - v.t > 5000) hits.delete(k);
  for (const [k, v] of sessions) if (v.exp < now) sessions.delete(k);
}, 5000).unref();

const cache = new Map();
function agentFor(proxy) {
  if (!proxy) return undefined;
  if (cache.has(proxy)) return cache.get(proxy);
  let a = null;
  try {
    a = proxy.startsWith('socks') ? new SocksProxyAgent(proxy) : new HttpsProxyAgent(proxy);
  } catch { a = null; }
  cache.set(proxy, a);
  if (cache.size > 3000) cache.clear();
  return a;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,x-relay-token,x-session',
  'access-control-allow-methods': 'POST,OPTIONS',
  'access-control-max-age': '86400'
};

function json(res, code, obj) {
  res.writeHead(code, Object.assign({ 'content-type': 'application/json' }, CORS));
  res.end(JSON.stringify(obj));
}

function body(res, req, limit, cb) {
  const len = +req.headers['content-length'] || 0;
  if (len > limit) return json(res, 413, { error: 'too large' });
  let raw = '', over = false;
  req.on('data', c => {
    if (over) return;
    raw += c;
    if (raw.length > limit) { over = true; req.pause(); json(res, 413, { error: 'too large' }); }
  });
  req.on('end', () => { if (!over) cb(raw); });
}

function ipOf(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
}

function sessionOf(req) {
  const s = sessions.get(req.headers['x-session'] || '');
  if (!s || s.exp < Date.now()) return null;
  return s;
}

function serveStatic(req, res) {
  let rel;
  try { rel = decodeURIComponent(req.url.split('?')[0]); }
  catch { res.writeHead(400, { 'content-type': 'text/plain' }); return res.end('400'); }
  const file = path.resolve(ROOT, '.' + (rel === '/' ? '/index.html' : rel));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'content-type': 'text/plain' });
    return res.end('403');
  }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('404'); }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-cache'
    });
    res.end(buf);
  });
}

function relay(req, res) {
  if (TOKEN && req.headers['x-relay-token'] !== TOKEN) return json(res, 401, { error: 'bad token' });

  if (AUTH && !sessionOf(req)) return json(res, 401, { error: 'login required' });

  if (limited(ipOf(req))) return json(res, 429, { status: 429, data: { message: 'relay rate limit' } });

  body(res, req, 2e6, raw => {
    let p;
    try { p = JSON.parse(raw); } catch { return json(res, 400, { error: 'bad json' }); }

    let target;
    try { target = new URL(p.url); } catch { return json(res, 200, { status: 0, error: 'bad url' }); }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') {
      return json(res, 200, { status: 0, error: 'bad protocol' });
    }

    const lib = target.protocol === 'https:' ? https : http;
    const payload = p.body ? JSON.stringify(p.body) : null;
    const headers = Object.assign({}, p.headers || {});
    if (payload) headers['content-length'] = Buffer.byteLength(payload);

    let out;
    try {
      out = lib.request(target, {
        method: p.method || 'GET',
        headers,
        agent: agentFor(p.proxy),
        timeout: 20000
      }, up => {
        let d = '', sent = false;
        const send = o => {
          if (sent || res.writableEnded) return;
          sent = true;
          json(res, 200, o);
        };
        up.on('data', c => {
          d += c;
          if (d.length > 1e6) { up.destroy(); send({ status: up.statusCode, data: d.slice(0, 1e6) }); }
        });
        up.on('end', () => {
          let data;
          try { data = JSON.parse(d); } catch { data = d.slice(0, 300); }
          send({ status: up.statusCode, data });
        });
        up.on('close', () => send({ status: up.statusCode, data: d.slice(0, 1e6) }));
        up.on('error', e => send({ status: 0, error: e.code || e.message }));
      });
    } catch (e) {
      return json(res, 200, { status: 0, error: e.code || e.message });
    }

    out.on('timeout', () => out.destroy());
    out.on('error', e => {
      if (!res.writableEnded) json(res, 200, { status: 0, error: e.code || e.message });
    });

    if (payload) out.write(payload);
    out.end();
  });
}

function verify(req, res) {
  body(res, req, 8e3, async raw => {
    let p;
    try { p = JSON.parse(raw); } catch { return json(res, 400, { error: 'bad json' }); }
    if (!p.credential) return json(res, 400, { error: 'missing credential' });

    let j;
    try {
      const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' +
        encodeURIComponent(p.credential), { signal: AbortSignal.timeout(8000) });
      if (!r.ok) return json(res, 401, { error: 'invalid token' });
      j = await r.json();
    } catch { return json(res, 502, { error: 'google unreachable' }); }

    if (j.aud !== GOOGLE_CLIENT_ID) return json(res, 401, { error: 'wrong audience' });
    if (String(j.email_verified) !== 'true') return json(res, 401, { error: 'email unverified' });

    const email = String(j.email || '').toLowerCase();
    if (!email) return json(res, 401, { error: 'no email' });
    if (ALLOWED_EMAILS.length && !ALLOWED_EMAILS.includes(email)) {
      return json(res, 403, { error: 'not allowed' });
    }

    const token = crypto.randomUUID() + '.' + crypto.randomUUID();
    sessions.set(token, { email, exp: Date.now() + SESSION_TTL });
    json(res, 200, { session: token, email, name: j.name || '', picture: j.picture || '' });
  });
}

http.createServer((req, res) => {
  lastInbound = Date.now();
  const route = req.url.split('?')[0];

  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }

  if (route === '/health') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ ok: true, up: Math.round((Date.now() - STARTED) / 1000) }));
  }

  if (route === '/auth-config') return json(res, 200, { enabled: AUTH, clientId: GOOGLE_CLIENT_ID });

  if (route === '/verify') {
    if (req.method !== 'POST') return json(res, 405, { error: 'POST only' });
    return verify(req, res);
  }

  if (route === '/session') return json(res, sessionOf(req) ? 200 : 401, { ok: !!sessionOf(req) });

  if (route === '/logout') {
    sessions.delete(req.headers['x-session'] || '');
    return json(res, 200, { ok: true });
  }

  if (route === '/relay-token') {
    res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-cache' });
    return res.end(TOKEN);
  }

  if (route === '/relay') {
    if (req.method !== 'POST') { res.writeHead(405, CORS); return res.end('POST only'); }
    return relay(req, res);
  }

  serveStatic(req, res);
}).listen(PORT, '0.0.0.0', () => {
  console.log('listening on ' + PORT + (AUTH ? ' — auth ON' : ' — auth OFF'));
});

function keepalive() {
  if (!SELF_URL) { console.log('keepalive off (RENDER_EXTERNAL_URL absent)'); return; }
  setInterval(async () => {
    if (Date.now() - lastInbound < PING_EVERY - 60e3) return;
    try {
      await fetch(SELF_URL.replace(/\/$/, '') + '/health', { signal: AbortSignal.timeout(20000) });
    } catch (e) { console.log('keepalive fail: ' + e.message); }
  }, PING_EVERY + Math.random() * 45e3).unref();
  console.log('keepalive on -> ' + SELF_URL);
}

keepalive();
