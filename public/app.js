'use strict';

const $ = s => document.querySelector(s);
const KEY = 'checker.bazilik';
const USER_API = 'https://discord.com/api/v9/unique-username/username-attempt-unauthed';
const INV_API = 'https://discord.com/api/v9/invites/';
const INV_RE = /^[A-Za-z0-9_-]{2,32}$/;
const HDR = {
  accept: '*/*',
  'accept-language': 'en-US,en;q=0.9',
  'content-type': 'application/json',
  origin: 'https://discord.com',
  referer: 'https://discord.com/',
  'x-discord-locale': 'en-US'
};
const CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

const S = { relay:'/relay', conc:40, tmo:5000, ret:3, rot:'rr', wh:'' };
const R = { run:false, paused:false, done:0, free:0, total:0, t0:0, throttle:0, rr:0, items:[], idx:0 };
const found = [];

/* ---------- réglages ---------- */
function save() {
  S.relay = $('#relay').value; S.conc = +$('#conc').value; S.tmo = +$('#tmo').value;
  S.ret = +$('#ret').value; S.rot = $('#rot').value; S.wh = $('#wh').value;
  try { localStorage.setItem(KEY, JSON.stringify({ S, proxies: $('#proxies').value })); } catch (e) {}
}
function load() {
  let j = {};
  try { j = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
  if (j.S) Object.assign(S, j.S);
  if (j.proxies) $('#proxies').value = j.proxies;
  $('#relay').value = S.relay; $('#conc').value = S.conc; $('#tmo').value = S.tmo;
  $('#ret').value = S.ret; $('#rot').value = S.rot; $('#wh').value = S.wh;
}
['relay','conc','tmo','ret','rot','wh','proxies'].forEach(id =>
  $('#' + id).addEventListener('input', save));

/* ---------- proxies ---------- */
function proxies() {
  return $('#proxies').value.split('\n').map(l => {
    let s = l.trim();
    if (!s || s.startsWith('#')) return null;
    if (!/^[a-z0-9]+:\/\//i.test(s)) {
      const p = s.split(':');
      s = p.length === 4 ? `socks5://${p[2]}:${p[3]}@${p[0]}:${p[1]}` : `socks5://${s}`;
    }
    return s;
  }).filter(Boolean);
}
function nextProxy() {
  const p = proxies();
  if (!p.length) return null;
  if (S.rot === 'one') return p[0];
  if (S.rot === 'rand') return p[Math.floor(Math.random() * p.length)];
  return p[(R.rr++) % p.length];
}

/* ---------- requête ---------- */
async function call(url, method, body) {
  const proxy = nextProxy();
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), S.tmo + 2500);
  try {
    const r = await fetch(S.relay, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proxy, url, method, body, headers: HDR }),
      signal: ac.signal
    });
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j;
  } finally { clearTimeout(t); }
}

/* ---------- listes ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const validName = n => n.length <= 32 && !n.startsWith('.') && !n.endsWith('.')
  && !n.includes('..') && /^[a-z0-9._]+$/.test(n);

function build() {
  const invite = $('#kind').value === 'invite';
  const len = Math.max(1, Math.min(8, +$('#len').value || 1));
  const cap = Math.max(1, Math.min(300000, +$('#cap').value || 5000));
  const cs = invite ? CHARS + 'ABCDEFGHIJKLMNOPQRSTUVWXYZ-_' : CHARS;
  const ok = n => invite ? INV_RE.test(n) : validName(n);
  const combos = Math.pow(cs.length, len);
  const out = [];
  const seen = new Set();

  if (combos <= cap) {
    const i = new Array(len).fill(0);
    for (let c = 0; c < combos; c++) {
      let n = '';
      for (let k = 0; k < len; k++) n += cs[i[k]];
      if (ok(n)) out.push(n);
      for (let k = len - 1; k >= 0; k--) { if (++i[k] < cs.length) break; i[k] = 0; }
    }
  } else {
    let g = 0;
    while (out.length < cap && g++ < cap * 60) {
      let n = '';
      for (let k = 0; k < len; k++) n += cs[Math.floor(Math.random() * cs.length)];
      if (!ok(n) || seen.has(n)) continue;
      seen.add(n);
      out.push(n);
    }
  }
  return out.sort(() => Math.random() - 0.5);
}

/* ---------- vérification ---------- */
async function check(item, invite) {
  for (let a = 0; a <= S.ret; a++) {
    if (!R.run) return ['er', 'arrêté'];
    while (R.paused && R.run) await sleep(120);
    const w = R.throttle - Date.now();
    if (w > 0) await sleep(w);
    try {
      const r = invite
        ? await call(INV_API + encodeURIComponent(item) + '?with_counts=false', 'GET')
        : await call(USER_API, 'POST', { username: item });

      if (r.status === 429) { R.throttle = Date.now() + 1500; await sleep(300 * (a + 1)); continue; }
      if ([403, 500, 502, 503, 504, 0].includes(r.status)) { await sleep(400 * (a + 1)); continue; }

      if (invite) {
        if (r.status === 404) {
          const m = String((r.data && r.data.message) || '').toLowerCase();
          if ((r.data && r.data.code) === 10006 || m.includes('unknown')) return ['ok', 'libre'];
          return ['er', '404'];
        }
        if (r.status === 200) return ['no', ((r.data && r.data.guild && r.data.guild.name) || 'pris').slice(0, 40)];
      } else {
        if (r.status === 200 && r.data && typeof r.data.taken === 'boolean') {
          return r.data.taken ? ['no', 'pris'] : ['ok', 'libre'];
        }
        if (r.status === 400) {
          const m = String((r.data && r.data.message) || '').toLowerCase();
          return m.includes('taken') ? ['no', 'pris'] : ['er', 'refusé'];
        }
      }
      await sleep(300 * (a + 1));
    } catch (e) { await sleep(400 * (a + 1)); }
  }
  return ['er', 'échec'];
}

/* ---------- affichage ---------- */
function row(item, cls, detail) {
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = `<span>${item}</span><span>${detail}</span>`;
  $('#out').prepend(d);
  while ($('#out').children.length > 800) $('#out').lastChild.remove();
}

function paint() {
  const pct = R.total ? R.done / R.total * 100 : 0;
  $('#bar').style.width = pct + '%';
  $('#left').textContent = R.run
    ? `${R.done} / ${R.total}`
    : (R.total ? `${R.done} traités` : 'prêt');
  $('#right').textContent = R.free ? `${R.free} libres` : '';
}

async function worker(invite) {
  while (R.run) {
    if (R.paused) { await sleep(120); continue; }
    const i = R.idx++;
    if (i >= R.items.length) break;
    const item = R.items[i];
    const [cls, detail] = await check(item, invite);
    R.done++;
    if (cls === 'ok') {
      R.free++;
      found.push(item);
      row(item, 'ok', detail);
      if (S.wh) fetch(S.wh, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ embeds: [{ title: item, description: 'libre', color: 5763719 }] })
      }).catch(() => {});
    } else {
      row(item, cls, detail);
    }
    paint();
  }
}

/* ---------- contrôle ---------- */
$('#start').onclick = async () => {
  if (R.run) return;
  if (!proxies().length) { $('#left').textContent = 'ajoute au moins un proxy'; return; }
  const items = build();
  if (!items.length) return;

  R.run = true; R.paused = false; R.done = R.free = R.idx = 0;
  R.total = items.length; R.items = items; R.throttle = 0; R.rr = 0; R.t0 = Date.now();
  found.length = 0;
  $('#out').innerHTML = '';
  $('#acts').innerHTML = '<button class="btn sm" id="pause">Pause</button><button class="btn sm" id="stop">Arrêter</button>';
  $('#start').disabled = true;
  $('#pause').onclick = () => { R.paused = !R.paused; $('#pause').textContent = R.paused ? 'Reprendre' : 'Pause'; paint(); };
  $('#stop').onclick = () => { R.run = false; };
  paint();

  const n = Math.min(S.conc, items.length);
  await Promise.all(Array.from({ length: n }, () => worker($('#kind').value === 'invite')));

  R.run = false; R.paused = false;
  $('#start').disabled = false;
  $('#acts').innerHTML = '';
  paint();
  $('#left').textContent = `terminé, ${R.free} libre(s) sur ${R.total}`;
  exports();
};

/* ---------- exports ---------- */
function exports() {
  const box = $('#exports');
  box.innerHTML = '';
  if (!found.length) return;
  const a = document.createElement('button');
  a.className = 'btn sm';
  a.textContent = 'Copier les libres';
  a.onclick = () => navigator.clipboard.writeText(found.join('\n'));
  const b = document.createElement('button');
  b.className = 'btn sm';
  b.textContent = 'Télécharger .txt';
  b.onclick = () => {
    const u = URL.createObjectURL(new Blob([found.join('\n') + '\n'], { type: 'text/plain' }));
    const l = document.createElement('a');
    l.href = u; l.download = 'libres.txt'; l.click();
    setTimeout(() => URL.revokeObjectURL(u), 3000);
  };
  box.append(a, b);
}

/* ---------- outils ---------- */
$('#test').onclick = async () => {
  const list = proxies();
  const box = $('#ptest');
  box.textContent = '';
  if (!list.length) { box.textContent = 'aucun proxy'; return; }
  for (const p of list.slice(0, 15)) {
    const label = p.replace(/\/\/[^@]*@/, '//***@');
    try {
      const r = await fetch(S.relay, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ proxy: p, url: 'https://api.ipify.org?format=json', method: 'GET', headers: {} })
      });
      const j = await r.json();
      box.textContent += `${j.status === 200 ? 'ok' : 'hs'}  ${label}\n`;
    } catch (e) { box.textContent += `hs  ${label}\n`; }
  }
};

$('#clear').onclick = () => { $('#out').innerHTML = ''; $('#exports').innerHTML = ''; found.length = 0; };

load();
paint();
