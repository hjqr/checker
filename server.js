'use strict';
const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { SocksProxyAgent } = require('socks-proxy-agent');
const { HttpsProxyAgent } = require('https-proxy-agent');

/* ---------- .env local ---------- */
(function loadEnv() {
  const f = path.join(__dirname, '.env');
  if (!fs.existsSync(f)) return;
  for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2].trim();
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
})();

const db = require('./db');

const PORT = process.env.PORT || 8787;
const ROOT = path.resolve(__dirname, 'public');
const SELF_URL = (process.env.SELF_URL || process.env.RENDER_EXTERNAL_URL || '').replace(/\/$/, '');
const SECURE = SELF_URL.startsWith('https://');
const RELAY_TOKEN = process.env.RELAY_TOKEN || '';
const ALLOW_REGISTER = process.env.ALLOW_REGISTER !== 'false';
const TTL = (+process.env.SESSION_TTL_HOURS || 168) * 3600e3;
const LOGIN_MAX = +process.env.LOGIN_MAX || 10;
const ADMINS = (process.env.ADMIN_EMAILS || '').split(',')
  .map(s => s.trim().toLowerCase()).filter(Boolean);

const isAdmin = u => !!u && (u.admin === true || ADMINS.includes(u.email));

process.on('uncaughtException', e => console.error('uncaught', e));
process.on('unhandledRejection', e => console.error('unhandled', e));

/* ---------- utilitaires ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon'
};
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,x-relay-token',
  'access-control-allow-methods': 'POST,PUT,PATCH,DELETE,GET,OPTIONS',
  'access-control-max-age': '86400'
};

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}
const redirect = (res, to) => { res.writeHead(302, { location: to, 'cache-control': 'no-store' }); res.end(); };

function body(res, req, limit, cb) {
  const len = +req.headers['content-length'] || 0;
  if (len > limit) return json(res, 413, { error: 'trop volumineux' });
  let raw = '', over = false;
  req.on('data', c => {
    if (over) return;
    raw += c;
    if (raw.length > limit) { over = true; json(res, 413, { error: 'trop volumineux' }); req.pause(); }
  });
  req.on('end', () => { if (!over) cb(raw); });
}

const ipOf = req => (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';

function cookies(req) {
  const out = {};
  for (const p of String(req.headers.cookie || '').split(';')) {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  }
  return out;
}
function setCookie(res, name, val, ms) {
  const p = [`${name}=${val}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  p.push(ms > 0 ? `Max-Age=${Math.floor(ms / 1000)}` : 'Max-Age=0');
  if (SECURE) p.push('Secure');
  res.setHeader('set-cookie', p.join('; '));
}

async function currentUser(req) {
  const sid = cookies(req).sid;
  if (!sid) return null;
  const s = await db.getSession(sid);
  if (!s) return null;
  if (s.exp < Date.now()) { db.delSession(sid).catch(() => {}); return null; }
  return { email: s.email, admin: !!s.admin, sid };
}

/* ---------- mots de passe ---------- */
const scrypt = (pw, salt) => new Promise((ok, ko) =>
  crypto.scrypt(pw, salt, 64, (e, k) => e ? ko(e) : ok(k)));
async function hashPw(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return { salt, hash: (await scrypt(pw, salt)).toString('hex') };
}
async function checkPw(pw, u) {
  if (!u || !u.salt || !u.hash) return false;
  const k = await scrypt(pw, u.salt);
  const h = Buffer.from(u.hash, 'hex');
  return k.length === h.length && crypto.timingSafeEqual(k, h);
}

/* ---------- limitations ---------- */
const hits = new Map();
function limited(key, max, win) {
  const now = Date.now();
  let e = hits.get(key);
  if (!e || now - e.t > win) { e = { t: now, n: 0 }; hits.set(key, e); }
  return ++e.n > max;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (now - v.t > 60e3) hits.delete(k);
}, 30e3).unref();
setInterval(() => db.purgeSessions().catch(() => {}), 10 * 60e3).unref();

/* ---------- csrf ---------- */
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return true;
  if (o === SELF_URL) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
}

/* ---------- proxies sortants ---------- */
const agents = new Map();
function agentFor(proxy) {
  if (!proxy) return undefined;
  if (agents.has(proxy)) return agents.get(proxy);
  let a = null;
  try { a = proxy.startsWith('socks') ? new SocksProxyAgent(proxy) : new HttpsProxyAgent(proxy); } catch { a = null; }
  agents.set(proxy, a);
  if (agents.size > 3000) agents.clear();
  return a;
}

function testProxy(url) {
  return new Promise(resolve => {
    let done = false;
    const fin = v => { if (!done) { done = true; resolve(v); } };
    try {
      const r = https.request('https://api.ipify.org?format=json',
        { agent: agentFor(url), timeout: 8000, headers: { accept: 'application/json' } },
        up => { up.on('data', () => {}); up.on('end', () => fin(up.statusCode === 200)); });
      r.on('timeout', () => r.destroy());
      r.on('error', () => fin(false));
      r.end();
    } catch { fin(false); }
  });
}

/* ---------- API ---------- */
const CFG_FIELDS = ['conc', 'tmo', 'ret', 'rot', 'wh', 'budget', 'kind', 'mode', 'len', 'cap', 'chars'];

async function api(req, res, route, url) {
  if (req.method !== 'GET' && !sameOrigin(req)) return json(res, 403, { error: 'origine' });

  const user = await currentUser(req);
  const p = route.split('/').filter(Boolean).slice(1);
  const m = req.method;

  /* --- public --- */
  if (p[0] === 'register') {
    if (m !== 'POST') return json(res, 405, {});
    return body(res, req, 4e3, async raw => {
      if (!ALLOW_REGISTER && (await db.countUsers()) > 0) return json(res, 403, { error: 'inscriptions fermées' });
      let d;
      try { d = JSON.parse(raw); } catch { return json(res, 400, { error: 'json' }); }
      const email = String(d.email || '').trim().toLowerCase();
      const pw = String(d.password || '');
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return json(res, 400, { error: 'adresse invalide' });
      if (pw.length < 8) return json(res, 400, { error: 'mot de passe : 8 caractères minimum' });
      if (await db.getUser(email)) return json(res, 409, { error: 'compte existant' });
      if (limited('reg:' + ipOf(req), 5, 3600e3)) return json(res, 429, { error: 'trop de créations' });
      const first = (await db.countUsers()) === 0;
      const { salt, hash } = await hashPw(pw);
      await db.createUser(email, salt, hash, first || ADMINS.includes(email), 'password');
      const sid = await db.newSession(email, first || ADMINS.includes(email), TTL, ipOf(req));
      setCookie(res, 'sid', sid, TTL);
      json(res, 200, { ok: true });
    });
  }

  if (p[0] === 'login') {
    if (m !== 'POST') return json(res, 405, {});
    return body(res, req, 4e3, async raw => {
      let d;
      try { d = JSON.parse(raw); } catch { return json(res, 400, { error: 'json' }); }
      const email = String(d.email || '').trim().toLowerCase();
      const pw = String(d.password || '');
      if (limited('ip:' + ipOf(req), LOGIN_MAX * 3, 900e3) || limited('em:' + email, LOGIN_MAX, 900e3)) {
        return json(res, 429, { error: 'trop de tentatives, réessaie dans 15 min' });
      }
      const u = await db.getUser(email);
      if (!(await checkPw(pw, u))) return json(res, 401, { error: 'identifiants incorrects' });
      if (u.disabled) return json(res, 403, { error: 'compte désactivé' });
      await db.touchUser(u.id);
      const sid = await db.newSession(email, u.admin, TTL, ipOf(req));
      setCookie(res, 'sid', sid, TTL);
      json(res, 200, { ok: true });
    });
  }

  if (p[0] === 'google') {
    if (m !== 'POST') return json(res, 405, {});
    return body(res, req, 8e3, async raw => {
      let d;
      try { d = JSON.parse(raw); } catch { return json(res, 400, { error: 'json' }); }
      if (limited('g:' + ipOf(req), 30, 900e3)) return json(res, 429, { error: 'trop de tentatives' });
      let t;
      try { t = await db.verifyIdToken(String(d.idToken || '')); }
      catch { return json(res, 401, { error: 'jeton Google invalide' }); }
      const email = String(t.email || '').trim().toLowerCase();
      if (!email || t.email_verified !== true) return json(res, 403, { error: 'e-mail Google non vérifié' });

      let u = await db.getUser(email);
      if (u && u.disabled) return json(res, 403, { error: 'compte désactivé' });
      if (!u) {
        if (!ALLOW_REGISTER && (await db.countUsers()) > 0) return json(res, 403, { error: 'inscriptions fermées' });
        const first = (await db.countUsers()) === 0;
        await db.createUser(email, '', '', first || ADMINS.includes(email), 'google');
        u = await db.getUser(email);
      }
      if (!u) return json(res, 500, { error: 'création impossible' });
      await db.touchUser(u.id);
      const sid = await db.newSession(email, u.admin, TTL, ipOf(req));
      setCookie(res, 'sid', sid, TTL);
      json(res, 200, { ok: true });
    });
  }

  if (p[0] === 'logout') {
    const sid = cookies(req).sid;
    if (sid) await db.delSession(sid).catch(() => {});
    setCookie(res, 'sid', '', 0);
    return json(res, 200, { ok: true });
  }

  if (!user) return json(res, 401, { error: 'connexion requise' });

  if (p[0] === 'me') return json(res, 200, { email: user.email, admin: isAdmin(user) });

  /* --- config --- */
  if (p[0] === 'config') {
    if (m === 'GET') return json(res, 200, await db.getConfig(user.email));
    if (m === 'PUT') return body(res, req, 8e3, async raw => {
      let d;
      try { d = JSON.parse(raw); } catch { return json(res, 400, { error: 'json' }); }
      const c = {};
      for (const k of CFG_FIELDS) if (d[k] !== undefined) c[k] = d[k];
      await db.putConfig(user.email, c);
      json(res, 200, { ok: true });
    });
  }

  if (p[0] === 'pool') return json(res, 200, { count: await db.countPool() });

  /* --- listes --- */
  if (p[0] === 'wordlists') {
    if (m === 'GET' && !p[1]) return json(res, 200, { items: await db.listLists(user.email) });
    if (m === 'GET' && p[1]) {
      const l = await db.getList(p[1]);
      if (!l || (l.by !== user.email && !isAdmin(user))) return json(res, 404, {});
      return json(res, 200, { name: l.name, lines: l.lines });
    }
    if (m === 'POST') return body(res, req, 2e6, async raw => {
      let d;
      try { d = JSON.parse(raw); } catch { return json(res, 400, { error: 'json' }); }
      const lines = (d.lines || []).slice(0, 300000).map(String);
      if (!lines.length) return json(res, 400, { error: 'liste vide' });
      json(res, 200, { id: await db.addList(user.email, d.name, lines) });
    });
    if (m === 'DELETE' && p[1]) {
      const l = await db.getList(p[1]);
      if (l && (l.by === user.email || isAdmin(user))) await db.delList(p[1]);
      return json(res, 200, { ok: true });
    }
  }

  /* --- admin --- */
  if (p[0] === 'proxies' || p[0] === 'users') {
    if (!isAdmin(user)) return json(res, 403, { error: 'réservé aux admins' });

    if (p[0] === 'users') {
      if (m === 'GET') return json(res, 200, { items: await db.listUsers() });
      if (m === 'PATCH' && p[1]) return body(res, req, 2e3, async raw => {
        let d; try { d = JSON.parse(raw); } catch { return json(res, 400, { error: 'json' }); }
        const patch = {};
        if (d.admin !== undefined) patch.admin = !!d.admin;
        if (d.disabled !== undefined) patch.disabled = !!d.disabled;
        await db.setUser(p[1], patch);
        json(res, 200, { ok: true });
      });
      return json(res, 405, {});
    }

    if (m === 'GET' && !p[1]) return json(res, 200, { items: await db.listProxies() });

    if (m === 'POST' && p[1] === 'test') {
      const all = await db.listProxies();
      const out = [];
      const queue = all.slice(0, 80);
      for (let i = 0; i < queue.length; i += 8) {
        const slice = queue.slice(i, i + 8);
        const r = await Promise.all(slice.map(async x => {
          const full = await db.getProxy(x.id);
          const ok = full ? await testProxy(full.url) : false;
          if (full) await db.setProxy(x.id, { status: ok ? 'ok' : 'hs', fails: ok ? 0 : 5, checkedAt: Date.now() });
          return [x.id, ok];
        }));
        out.push(...r);
      }
      return json(res, 200, { out });
    }

    if (m === 'POST' && !p[1]) return body(res, req, 2e6, async raw => {
      let d; try { d = JSON.parse(raw); } catch { return json(res, 400, { error: 'json' }); }
      const lines = String(d.lines || '').split('\n');
      json(res, 200, { added: await db.addProxies(lines, user.email) });
    });

    if (m === 'PATCH' && p[1]) return body(res, req, 2e3, async raw => {
      let d; try { d = JSON.parse(raw); } catch { return json(res, 400, { error: 'json' }); }
      await db.setProxy(p[1], { enabled: !!d.enabled, status: 'new', fails: 0 });
      json(res, 200, { ok: true });
    });

    if (m === 'DELETE' && p[1]) { await db.delProxy(p[1]); return json(res, 200, { ok: true }); }
    return json(res, 405, {});
  }

  json(res, 404, { error: 'route inconnue' });
}

/* ---------- relais ---------- */
const relayHits = new Map();
function relayLimited(key) {
  const now = Date.now();
  let e = relayHits.get(key);
  if (!e || now - e.t > 1000) { e = { t: now, n: 0 }; relayHits.set(key, e); }
  return ++e.n > 400;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of relayHits) if (now - v.t > 5000) relayHits.delete(k);
}, 5e3).unref();

async function relay(req, res, user) {
  if (RELAY_TOKEN && req.headers['x-relay-token'] !== RELAY_TOKEN) return json(res, 401, { error: 'jeton' });
  if (relayLimited(user.email)) return json(res, 429, { status: 429, data: { message: 'débit' } });

  body(res, req, 2e6, async raw => {
    let p;
    try { p = JSON.parse(raw); } catch { return json(res, 400, { error: 'json' }); }

    let target;
    try { target = new URL(p.url); } catch { return json(res, 200, { status: 0, error: 'url' }); }
    if (target.protocol !== 'https:' && target.protocol !== 'http:') return json(res, 200, { status: 0, error: 'protocole' });

    let picked = null, proxy = p.proxy || null;
    if (!proxy) { picked = await db.pickProxy(); proxy = picked ? picked.url : null; }

    const lib = target.protocol === 'https:' ? https : http;
    const payload = p.body ? JSON.stringify(p.body) : null;
    const headers = Object.assign({}, p.headers || {});
    if (payload) headers['content-length'] = Buffer.byteLength(payload);

    let out;
    try {
      out = lib.request(target, {
        method: p.method || 'GET', headers, agent: agentFor(proxy), timeout: 20000
      }, up => {
        let d = '', sent = false;
        const send = o => { if (sent || res.writableEnded) return; sent = true; json(res, 200, o); };
        up.on('data', c => {
          d += c;
          if (d.length > 1e6) { up.destroy(); send({ status: up.statusCode, data: d.slice(0, 1e6) }); }
        });
        up.on('end', () => {
          if (picked) db.markProxy(picked.id, up.statusCode < 400).catch(() => {});
          let data;
          try { data = JSON.parse(d); } catch { data = d.slice(0, 300); }
          send({ status: up.statusCode, data });
        });
        up.on('close', () => send({ status: up.statusCode, data: d.slice(0, 1e6) }));
        up.on('error', e => { if (picked) db.markProxy(picked.id, false).catch(() => {}); send({ status: 0, error: e.code || e.message }); });
      });
    } catch (e) {
      return json(res, 200, { status: 0, error: e.code || e.message });
    }
    out.on('timeout', () => out.destroy());
    out.on('error', e => {
      if (picked) db.markProxy(picked.id, false).catch(() => {});
      if (!res.writableEnded) json(res, 200, { status: 0, error: e.code || e.message });
    });
    if (payload) out.write(payload);
    out.end();
  });
}

/* ---------- statique ---------- */
function serveStatic(res, rel) {
  const file = path.resolve(ROOT, '.' + (rel === '/' ? '/index.html' : rel));
  if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { 'content-type': 'text/plain' });
    return res.end('403');
  }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('404'); }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-cache', 'x-content-type-options': 'nosniff'
    });
    res.end(buf);
  });
}

/* ---------- serveur ---------- */
const STARTED = Date.now();

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const route = url.pathname;

  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }

    if (route === '/health') return json(res, 200, { ok: true, up: Math.round((Date.now() - STARTED) / 1000) });

    if (route === '/api' || route.startsWith('/api/')) return api(req, res, route, url);

    if (route === '/relay-token') {
      if (!(await currentUser(req))) return json(res, 401, {});
      res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
      return res.end(RELAY_TOKEN);
    }

    if (route === '/relay') {
      if (req.method !== 'POST') { res.writeHead(405, CORS); return res.end('POST uniquement'); }
      const user = await currentUser(req);
      if (!user) return json(res, 401, { error: 'connexion requise' });
      return relay(req, res, user);
    }

    let rel;
    try { rel = decodeURIComponent(route); } catch { res.writeHead(400); return res.end('400'); }

    const base = path.basename(rel === '/' ? '/index.html' : rel);
    const user = await currentUser(req);

    if ((rel === '/' || base === 'index.html') && user) return redirect(res, '/dashboard.html');
    if (base === 'dashboard.html' && !user) return redirect(res, '/');
    if (base === 'panel.html' || base === 'panel.js') {
      if (!user) return redirect(res, '/');
      if (!isAdmin(user)) return redirect(res, '/dashboard.html');
    }

    serveStatic(res, rel);
  } catch (e) {
    console.error(e);
    if (!res.writableEnded) json(res, 500, { error: 'serveur' });
  }
}).listen(PORT, '0.0.0.0', () => console.log('écoute sur ' + PORT));
