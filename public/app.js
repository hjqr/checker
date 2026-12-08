/* ============================================================
   Discord Checker — client-side
   made by bazilik — 2026
   ============================================================ */
'use strict';

const $ = s => document.querySelector(s);
const KEY = 'dchecker.bazilik.v1';
const USER_API = 'https://discord.com/api/v9/unique-username/username-attempt-unauthed';
const INV_API  = 'https://discord.com/api/v9/invites/';
const INV_RE   = /^[A-Za-z0-9_-]{2,32}$/;
const HDR = {
  'accept': '*/*',
  'accept-language': 'en-US,en;q=0.9',
  'content-type': 'application/json',
  'origin': 'https://discord.com',
  'referer': 'https://discord.com/',
  'x-discord-locale': 'en-US'
};
const CHARSET = {
  letters: 'abcdefghijklmnopqrstuvwxyz',
  numbers: '0123456789',
  mixed: 'abcdefghijklmnopqrstuvwxyz0123456789',
  all: 'abcdefghijklmnopqrstuvwxyz0123456789.'
};

const S = { mode:'relay', relay:'/relay', rtoken:'', rot:'rr', kind:'user', conc:50, tmo:5000, ret:3, bo:400, wh:'', src:'gen' };
const R = { run:false, paused:false, done:0, free:0, taken:0, retries:0, err:0, total:0, t0:0, throttle:0, rr:0, items:[], idx:0 };
const rows = [];
let filter = 'all';
let fileText = '';

/* ---------------- persistence ---------------- */
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ S, proxies: $('#proxies').value, list: $('#listVal').value }));
  } catch (e) {}
}

function setSeg(sel, v) {
  document.querySelectorAll(sel + ' button').forEach(b => b.classList.toggle('act', b.dataset.v === v));
}

function load() {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) || '{}');
    if (j.S) Object.assign(S, j.S);
    if (j.proxies) $('#proxies').value = j.proxies;
    if (j.list) $('#listVal').value = j.list;
  } catch (e) {}
  $('#relay').value = S.relay;
  $('#rtoken').value = S.rtoken;
  $('#rot').value = S.rot;
  $('#conc').value = S.conc;
  $('#tmo').value = S.tmo;
  $('#ret').value = S.ret;
  $('#bo').value = S.bo;
  $('#wh').value = S.wh;
  setSeg('#modeSeg', S.mode);
  setSeg('#kindSeg', S.kind);
  setSeg('#srcSeg', S.src);
  applySeg();
  countProxies();
}

/* ---------------- proxies ---------------- */
function parseProxy(line) {
  let l = line.trim();
  if (!l || l.startsWith('#')) return null;
  if (!/^[a-z0-9]+:\/\//i.test(l)) {
    const p = l.split(':');
    l = p.length === 4 ? 'socks5://' + p[2] + ':' + p[3] + '@' + p[0] + ':' + p[1] : 'socks5://' + l;
  }
  return l;
}

function proxies() {
  return $('#proxies').value.split('\n').map(parseProxy).filter(Boolean);
}

function countProxies() {
  const n = proxies().length;
  $('#pCount').textContent = n + ' proxy' + (n > 1 ? 's' : '');
  updateTransportPill();
}

function nextProxy() {
  const p = proxies();
  if (!p.length) return null;
  if (S.rot === 'one') return p[0];
  if (S.rot === 'rand') return p[Math.floor(Math.random() * p.length)];
  return p[(R.rr++) % p.length];
}

function updateTransportPill() {
  const el = $('#trPill');
  if (S.mode === 'direct') { el.className = 'pill on'; el.textContent = 'direct'; return; }
  if (!S.relay) { el.className = 'pill off'; el.textContent = 'relais manquant'; return; }
  if (S.mode === 'relay' && !proxies().length) { el.className = 'pill off'; el.textContent = '0 proxy'; return; }
  el.className = 'pill on';
  el.textContent = S.mode === 'relay' ? 'proxy prêt' : 'relais direct';
}

/* ---------------- transport ---------------- */
async function call(url, method, body) {
  if (S.mode === 'direct') {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), S.tmo);
    try {
      const r = await fetch(url, { method, headers: HDR, body: body ? JSON.stringify(body) : undefined, signal: ac.signal });
      let d = null;
      try { d = await r.json(); } catch (e) {}
      return { status: r.status, data: d };
    } finally { clearTimeout(t); }
  }
  const proxy = S.mode === 'relay' ? nextProxy() : null;
  if (S.mode === 'relay' && !proxy) throw new Error('no proxy');
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), S.tmo + 2500);
  try {
    const r = await fetch(S.relay, {
      method: 'POST',
      headers: Object.assign({ 'content-type': 'application/json' }, S.rtoken ? { 'x-relay-token': S.rtoken } : {}),
      body: JSON.stringify({ proxy, url, method, body, headers: HDR }),
      signal: ac.signal
    });
    if (!r.ok) throw new Error('relay ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return { status: j.status, data: j.data };
  } finally { clearTimeout(t); }
}

/* ---------------- helpers ---------------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const backoff = a => Math.min(S.bo * Math.pow(2, a), 20000) * (0.6 + Math.random() * 0.8);
const esc = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function fmtEta(s) {
  if (!isFinite(s) || s < 0) return '--';
  if (s >= 3600) return Math.floor(s / 3600) + 'h' + String(Math.floor(s % 3600 / 60)).padStart(2, '0') + 'm';
  if (s >= 60) return Math.floor(s / 60) + 'm' + String(Math.floor(s % 60)).padStart(2, '0') + 's';
  return Math.floor(s) + 's';
}

function log(txt, cls) {
  const d = document.createElement('div');
  d.className = cls || '';
  d.textContent = txt;
  const L = $('#log');
  L.appendChild(d);
  while (L.children.length > 400) L.removeChild(L.firstChild);
  L.scrollTop = L.scrollHeight;
}

function validName(n) {
  return n.length >= 1 && n.length <= 32 && !n.startsWith('.') && !n.endsWith('.')
    && !n.includes('..') && /^[a-z0-9._]+$/.test(n);
}

/* ---------------- source ---------------- */
function buildItems() {
  if (S.src === 'single') {
    const v = $('#singleVal').value.trim();
    if (!v) return [];
    return [S.kind === 'invite' ? v : v.toLowerCase()];
  }
  if (S.src === 'list') {
    const raw = fileText || $('#listVal').value;
    const arr = raw.split(/[\r\n,;]+/).map(x => x.trim()).filter(Boolean)
      .map(x => S.kind === 'invite' ? x : x.toLowerCase())
      .filter(x => S.kind === 'invite' ? INV_RE.test(x) : validName(x));
    return [...new Set(arr)];
  }
  let cs = CHARSET[$('#cs').value];
  if (S.kind === 'invite' && $('#cs').value === 'all') cs += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ-_';
  const len = Math.max(1, Math.min(8, +$('#len').value || 1));
  const cap = Math.max(1, Math.min(300000, +$('#cap').value || 50000));
  const ok = n => S.kind === 'invite' ? INV_RE.test(n) : validName(n);
  const combos = Math.pow(cs.length, len);
  const out = [];
  const seen = new Set();

  if (combos <= cap) {
    const idxs = new Array(len).fill(0);
    for (let i = 0; i < combos; i++) {
      let n = '';
      for (let k = 0; k < len; k++) n += cs[idxs[k]];
      if (ok(n)) out.push(n);
      for (let k = len - 1; k >= 0; k--) { if (++idxs[k] < cs.length) break; idxs[k] = 0; }
    }
  } else {
    let guard = 0;
    while (out.length < cap && guard < cap * 60) {
      guard++;
      let n = '';
      for (let k = 0; k < len; k++) n += cs[Math.floor(Math.random() * cs.length)];
      if (!ok(n) || seen.has(n)) continue;
      seen.add(n);
      out.push(n);
    }
  }
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/* ---------------- checks ---------------- */
async function checkName(name) {
  for (let a = 0; a <= S.ret; a++) {
    if (!R.run) return ['err', 'abandon'];
    while (R.paused && R.run) await sleep(120);
    const w = R.throttle - Date.now();
    if (w > 0) await sleep(w);
    try {
      const r = await call(USER_API, 'POST', { username: name });
      if (r.status === 429) { R.retries++; R.throttle = Math.max(R.throttle, Date.now() + 1200); await sleep(backoff(a)); continue; }
      if ([403, 500, 502, 503, 504].includes(r.status)) { R.err++; await sleep(backoff(a)); continue; }
      if (r.status === 200 && r.data && typeof r.data.taken === 'boolean') {
        return r.data.taken ? ['taken', 'pris'] : ['free', 'disponible'];
      }
      if (r.status === 400) {
        const m = String((r.data && r.data.message) || '').toLowerCase();
        if (m.includes('taken')) return ['taken', 'pris'];
        return ['err', 'rejeté'];
      }
      R.err++;
      await sleep(backoff(a));
    } catch (e) { R.err++; await sleep(backoff(a)); }
  }
  return ['err', 'abandon'];
}

async function checkInvite(code) {
  for (let a = 0; a <= S.ret; a++) {
    if (!R.run) return ['err', 'abandon'];
    while (R.paused && R.run) await sleep(120);
    const w = R.throttle - Date.now();
    if (w > 0) await sleep(w);
    try {
      const url = INV_API + encodeURIComponent(code) + '?with_counts=false&with_expiration=true';
      const r = await call(url, 'GET');
      if (r.status === 429) { R.retries++; R.throttle = Math.max(R.throttle, Date.now() + 1600); await sleep(backoff(a)); continue; }
      if ([403, 500, 502, 503, 504].includes(r.status)) { R.err++; await sleep(backoff(a)); continue; }
      if (r.status === 404) {
        const m = String((r.data && r.data.message) || '').toLowerCase();
        if ((r.data && r.data.code) === 10006 || m.includes('unknown invite')) return ['free', 'libre'];
        return ['err', '404 ' + m.slice(0, 22)];
      }
      if (r.status === 200) {
        const g = (r.data && r.data.guild && r.data.guild.name) || '?';
        return ['taken', g.slice(0, 34)];
      }
      R.err++;
      await sleep(backoff(a));
    } catch (e) { R.err++; await sleep(backoff(a)); }
  }
  return ['err', 'abandon'];
}

/* ---------------- results ---------------- */
function addRow(item, kind, detail, ms) {
  const tr = document.createElement('tr');
  tr.className = kind === 'free' ? 'g' : kind === 'taken' ? 't' : 'w';
  tr.dataset.f = kind;
  tr.dataset.v = (item + ' ' + detail).toLowerCase();
  tr.innerHTML = '<td>' + esc(item) + '</td><td>' +
    (kind === 'free' ? 'libre' : kind === 'taken' ? 'pris' : 'échec') +
    '</td><td>' + esc(detail) + '</td><td>' + ms + '</td>';
  const tb = $('#rows');
  if (tb.firstElementChild && tb.firstElementChild.colSpan === 4) tb.innerHTML = '';
  tb.prepend(tr);
  while (tb.children.length > 1200) tb.removeChild(tb.lastChild);
  rows.push({ item, kind, detail });
  applyFilter();
  $('#rCount').textContent = rows.length + ' lignes';
}

function applyFilter() {
  const q = $('#search').value.trim().toLowerCase();
  document.querySelectorAll('#rows tr').forEach(tr => {
    if (tr.colSpan === 4) return;
    const okF = filter === 'all' || tr.dataset.f === filter;
    const okQ = !q || tr.dataset.v.includes(q);
    tr.style.display = okF && okQ ? '' : 'none';
  });
}

async function webhook(item) {
  if (!S.wh) return;
  try {
    await fetch(S.wh, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ embeds: [{ title: '✅ ' + item, description: '**' + item + '** est libre', color: 5763719 }] })
    });
  } catch (e) {}
}

/* ---------------- workers ---------------- */
async function worker() {
  while (R.run) {
    if (R.paused) { await sleep(120); continue; }
    const i = R.idx++;
    if (i >= R.items.length) break;
    const item = R.items[i];
    const t = performance.now();
    const [kind, detail] = S.kind === 'invite' ? await checkInvite(item) : await checkName(item);
    const ms = Math.round(performance.now() - t);
    R.done++;
    if (kind === 'free') { R.free++; log('✓  ' + item + '  ' + detail, 'f'); webhook(item); }
    else if (kind === 'taken') { R.taken++; log('✗  ' + item + '  ' + detail, 't'); }
    else { R.err++; log('⚠  ' + item + '  ' + detail, 'e'); }
    addRow(item, kind, detail, ms);
    tick();
  }
}

function tick() {
  const pct = R.total ? R.done / R.total * 100 : 0;
  const el = (performance.now() - R.t0) / 1000;
  const sp = el > 0.5 ? R.done / el : 0;
  $('#sDone').textContent = R.done;
  $('#sFree').textContent = R.free;
  $('#sTaken').textContent = R.taken;
  $('#sRet').textContent = R.retries;
  $('#sErr').textContent = R.err;
  $('#barFill').style.width = pct + '%';
  $('#mPct').textContent = pct.toFixed(1) + '%';
  $('#mSpeed').textContent = sp.toFixed(1) + '/s · eta ' + fmtEta(sp > 0 ? (R.total - R.done) / sp : Infinity);
  $('#liveInfo').textContent = R.run ? (R.paused ? 'en pause' : 'actif') : '';
}

function finish() {
  R.run = false;
  R.paused = false;
  $('#startBtn').disabled = false;
  $('#pauseBtn').disabled = true;
  $('#stopBtn').disabled = true;
  $('#pauseBtn').textContent = 'pause';
  $('#stPill').className = 'pill off';
  $('#stPill').innerHTML = '<span class="dot r"></span>terminé';
  const el = (performance.now() - R.t0) / 1000;
  log('■  terminé · ' + R.done + ' traités · ' + R.free + ' libres · ' + el.toFixed(1) + 's · ' + (R.done / Math.max(el, 1)).toFixed(1) + '/s', '');
  tick();
  $('#liveInfo').textContent = '';
}

/* ---------------- export ---------------- */
function download(txt, name) {
  const b = new Blob([txt], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(b);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

/* ---------------- wiring ---------------- */
function applySeg() {
  $('#srcGen').style.display = S.src === 'gen' ? '' : 'none';
  $('#srcSingle').style.display = S.src === 'single' ? '' : 'none';
  $('#srcList').style.display = S.src === 'list' ? '' : 'none';
  $('#srcHint').textContent = S.kind === 'invite'
    ? 'Codes 2–32 car. (A-Z a-z 0-9 - _). 404/10006 = libre.'
    : 'Pseudo en minuscules. Points en tête/queue et ".." filtrés.';
  updateTransportPill();
}

document.querySelectorAll('#modeSeg button, #kindSeg button, #srcSeg button').forEach(b => {
  b.addEventListener('click', () => {
    const group = b.parentElement.id;
    if (group === 'modeSeg') S.mode = b.dataset.v;
    if (group === 'kindSeg') S.kind = b.dataset.v;
    if (group === 'srcSeg') S.src = b.dataset.v;
    setSeg('#' + group, b.dataset.v);
    applySeg();
    save();
  });
});

['relay', 'rtoken', 'rot', 'conc', 'tmo', 'ret', 'bo', 'wh', 'proxies', 'listVal'].forEach(id => {
  const el = $('#' + id);
  el.addEventListener('input', () => {
    S[id] = el.value;
    countProxies();
    updateTransportPill();
    save();
  });
});

['conc', 'tmo', 'ret', 'bo'].forEach(id => {
  $('#' + id).addEventListener('change', () => { S[id] = +$('#' + id).value; save(); });
});

$('#search').addEventListener('input', applyFilter);

document.querySelectorAll('#rTabs button').forEach(b => {
  b.addEventListener('click', () => {
    filter = b.dataset.f;
    document.querySelectorAll('#rTabs button').forEach(x => x.classList.toggle('act', x === b));
    applyFilter();
  });
});

$('#testBtn').addEventListener('click', async () => {
  const list = proxies();
  const box = $('#ptest');
  box.textContent = '';
  if (S.mode === 'direct') { box.textContent = 'mode direct : pas de proxy à tester'; return; }
  if (!list.length) { box.textContent = 'aucun proxy'; return; }
  $('#testBtn').disabled = true;
  for (const p of list.slice(0, 12)) {
    const short = p.replace(/\/\/[^@]*@/, '//***@');
    try {
      const r = await fetch(S.relay, {
        method: 'POST',
        headers: Object.assign({ 'content-type': 'application/json' }, S.rtoken ? { 'x-relay-token': S.rtoken } : {}),
        body: JSON.stringify({ proxy: p, url: 'https://api.ipify.org?format=json', method: 'GET', headers: {} })
      });
      const j = await r.json();
      box.textContent += (j.status === 200 ? 'OK  ' : 'BAD ') + short + '  ' + (j.data && j.data.ip ? '→ ' + j.data.ip : 'status ' + j.status) + '\n';
    } catch (e) {
      box.textContent += 'ERR ' + short + '  ' + e.message + '\n';
    }
  }
  $('#testBtn').disabled = false;
});

$('#startBtn').addEventListener('click', async () => {
  if (R.run) return;
  if (S.mode !== 'direct') {
    if (!S.relay) { log('⚠  URL de relais manquante', 'w'); return; }
    if (S.mode === 'relay' && !proxies().length) { log('⚠  aucun proxy fourni', 'w'); return; }
  }
  const items = buildItems();
  if (!items.length) { log('⚠  liste vide', 'w'); return; }

  R.run = true;
  R.paused = false;
  R.done = R.free = R.taken = R.retries = R.err = 0;
  R.idx = 0;
  R.throttle = 0;
  R.rr = 0;
  R.total = items.length;
  R.items = items;
  R.t0 = performance.now();

  $('#log').innerHTML = '';
  $('#rows').innerHTML = '';
  rows.length = 0;
  $('#rCount').textContent = '';
  $('#stPill').className = 'pill on';
  $('#stPill').innerHTML = '<span class="dot g"></span>running';
  $('#startBtn').disabled = true;
  $('#pauseBtn').disabled = false;
  $('#stopBtn').disabled = false;
  log('▶  ' + items.length + ' entrées · ' + (S.mode === 'direct' ? 'direct' : proxies().length + ' proxies · ' + S.mode) + ' · conc ' + S.conc, '');
  tick();

  const n = Math.min(Math.max(1, +S.conc || 1), items.length);
  await Promise.all(Array.from({ length: n }, worker));
  finish();
});

$('#pauseBtn').addEventListener('click', () => {
  R.paused = !R.paused;
  $('#pauseBtn').textContent = R.paused ? 'reprendre' : 'pause';
  tick();
});

$('#stopBtn').addEventListener('click', () => { R.run = false; });

$('#dlBtn').addEventListener('click', () => {
  const t = rows.filter(r => r.kind === 'free').map(r => r.item).join('\n');
  if (!t) { log('⚠  rien à exporter', 'w'); return; }
  download(t + '\n', (S.kind === 'invite' ? 'free_invites_' : 'free_names_') + Date.now() + '.txt');
});

$('#copyBtn').addEventListener('click', async () => {
  const t = rows.filter(r => r.kind === 'free').map(r => r.item).join('\n');
  if (!t) return;
  try {
    await navigator.clipboard.writeText(t);
    log('✓  ' + rows.filter(r => r.kind === 'free').length + ' entrées copiées', 'f');
  } catch (e) {
    log('⚠  presse-papiers refusé', 'w');
  }
});

$('#clrBtn').addEventListener('click', () => {
  rows.length = 0;
  $('#rows').innerHTML = '<tr><td colspan="4" style="color:var(--dim)">aucun résultat</td></tr>';
  $('#rCount').textContent = '';
});

$('#fileVal').addEventListener('change', e => {
  const f = e.target.files[0];
  if (!f) return;
  const rd = new FileReader();
  rd.onload = () => {
    fileText = String(rd.result || '');
    log('✓  fichier chargé : ' + f.name, 'f');
  };
  rd.readAsText(f);
});

/* ---------------- boot ---------------- */
load();
applySeg();
tick();

/* récupère le token du relais s'il est configuré côté serveur */
fetch('/relay-token').then(r => r.ok ? r.text() : '').then(t => {
  if (t && t.trim() && !S.rtoken) {
    S.rtoken = t.trim();
    $('#rtoken').value = S.rtoken;
    save();
  }
}).catch(() => {});
