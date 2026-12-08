/* Discord Checker — static host + SOCKS5/HTTP relay — made by bazilik */
'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { SocksProxyAgent } = require('socks-proxy-agent');
const { HttpsProxyAgent } = require('https-proxy-agent');

const PORT = process.env.PORT || 8787;
const TOKEN = process.env.RELAY_TOKEN || '';
const ROOT = path.join(__dirname, 'public');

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
  return e.n > 80;
}
setInterval(() => {
  const now = Date.now();
  for (const [k, v] of hits) if (now - v.t > 5000) hits.delete(k);
}, 5000).unref();

const cache = new Map();
function agentFor(proxy) {
  if (!proxy) return undefined;
  if (cache.has(proxy)) return cache.get(proxy);
  const a = proxy.startsWith('socks')
    ? new SocksProxyAgent(proxy)
    : new HttpsProxyAgent(proxy);
  cache.set(proxy, a);
  if (cache.size > 3000) cache.clear();
  return a;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type,x-relay-token',
  'access-control-allow-methods': 'POST,OPTIONS',
  'access-control-max-age': '86400'
};

function ipOf(req) {
  return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '?';
}

function serveStatic(req, res) {
  const rel = decodeURIComponent(req.url.split('?')[0]);
  const file = path.join(ROOT, rel === '/' ? 'index.html' : rel);
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end('403'); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('404'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    res.end(buf);
  });
}

function relay(req, res) {
  if (TOKEN && req.headers['x-relay-token'] !== TOKEN) {
    res.writeHead(401, Object.assign({ 'content-type': 'application/json' }, CORS));
    return res.end('{"error":"bad token"}');
  }
  if (limited(ipOf(req))) {
    res.writeHead(429, Object.assign({ 'content-type': 'application/json' }, CORS));
    return res.end('{"status":429,"data":{"message":"relay rate limit"}}');
  }

  let raw = '';
  req.on('data', c => { raw += c; if (raw.length > 2e6) req.destroy(); });
  req.on('end', () => {
    let p;
    try { p = JSON.parse(raw); } catch {
      res.writeHead(400, Object.assign({ 'content-type': 'application/json' }, CORS));
      return res.end('{"error":"bad json"}');
    }

    let target;
    try { target = new URL(p.url); } catch {
      res.writeHead(200, Object.assign({ 'content-type': 'application/json' }, CORS));
      return res.end('{"status":0,"error":"bad url"}');
    }

    const lib = target.protocol === 'https:' ? https : http;
    const body = p.body ? JSON.stringify(p.body) : null;
    const headers = Object.assign({}, p.headers || {});
    if (body) headers['content-length'] = Buffer.byteLength(body);

    const out = lib.request(target, {
      method: p.method || 'GET',
      headers,
      agent: agentFor(p.proxy),
      timeout: 20000
    }, up => {
      let d = '';
      up.on('data', c => { d += c; if (d.length > 1e6) up.destroy(); });
      up.on('end', () => {
        let data;
        try { data = JSON.parse(d); } catch { data = d.slice(0, 300); }
        res.writeHead(200, Object.assign({ 'content-type': 'application/json' }, CORS));
        res.end(JSON.stringify({ status: up.statusCode, data }));
      });
    });

    out.on('timeout', () => out.destroy());
    out.on('error', e => {
      if (res.headersSent) return;
      res.writeHead(200, Object.assign({ 'content-type': 'application/json' }, CORS));
      res.end(JSON.stringify({ status: 0, error: e.code || e.message }));
    });

    if (body) out.write(body);
    out.end();
  });
}

http.createServer((req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  if (req.url === '/relay-token') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    return res.end(TOKEN);
  }
  if (req.url.split('?')[0] === '/relay') {
    if (req.method !== 'POST') { res.writeHead(405, CORS); return res.end('POST only'); }
    return relay(req, res);
  }
  serveStatic(req, res);
}).listen(PORT, '0.0.0.0', () => console.log('listening on ' + PORT));
