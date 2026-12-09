'use strict';

const $ = s => document.querySelector(s);
const KEY = 'checker.bazilik';
const USER_API = 'https://discord.com/api/v9/unique-username/username-attempt-unauthed';
const INV_API = 'https://discord.com/api/v9/invites/';
const HDR = {
  accept: '*/*',
  'accept-language': 'en-US,en;q=0.9',
  'content-type': 'application/json',
  origin: 'https://discord.com',
  referer: 'https://discord.com/',
  'x-discord-locale': 'en-US'
};

const SETS = {
  user: {
    letters: 'abcdefghijklmnopqrstuvwxyz',
    numbers: '0123456789',
    mixed: 'abcdefghijklmnopqrstuvwxyz0123456789',
    all: 'abcdefghijklmnopqrstuvwxyz0123456789._'
  },
  invite: {
    letters: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ',
    numbers: '0123456789',
    mixed: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
    all: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_'
  }
};

const S = { relay:'/relay', conc:40, tmo:5000, ret:3, rot:'rr', wh:'' };
const R = { run:false, paused:false, done:0, free:0, total:0, t0:0, throttle:0, rr:0, items:[], idx:0 };
const found = [];
let RELAY_TOKEN = '';
let PL = [];

/* ---------- réglages ---------- */
const clamp = (n, a, b) => Math.max(a, Math.min(b, n));

function save() {
  S.relay = $('#relay').value; S.conc = +$('#conc').value; S.tmo = +$('#tmo').value;
  S.ret = +$('#ret').value; S.rot = $('#rot').value; S.wh = $('#wh').value;
  try {
    localStorage.setItem(KEY, JSON.stringify({
      S,
      kind: $('#kind').value, mode: $('#mode').value, len: $('#len').value,
      cap: $('#cap').value, chars: $('#chars').value,
      proxies: $('#proxies').value, words: $('#words').value
    }));
  } catch (e) {}
}

function load() {
  let j = {};
  try { j = JSON.parse(localStorage.getItem(KEY) || '{}'); } catch (e) {}
  if (j.S) Object.assign(S, j.S);
  if (j.proxies) $('#proxies').value = j.proxies;
  if (j.words) $('#words').value = j.words;
  if (j.kind) $('#kind').value = j.kind;
  if (j.mode) $('#mode').value = j.mode;
  if (j.len) $('#len').value = j.len;
  if (j.cap) $('#cap').value = j.cap;
  if (j.chars) $('#chars').value = j.chars;
  $('#relay').value = S.relay; $('#conc').value = S.conc; $('#tmo').value = S.tmo;
  $('#ret').value = S.ret; $('#rot').value = S.rot; $('#wh').value = S.wh;
}

let saveTimer;
const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 350); };

['relay','conc','tmo','ret','rot','wh','proxies','len','cap','chars','words']
  .forEach(id => $('#' + id).addEventListener('input', saveSoon));
['kind','mode'].forEach(id => $('#' + id).addEventListener('change', save));

/* ---------- modes ---------- */
function charset(invite, mode) {
  if (mode === 'custom') {
    const bad = invite ? /[^A-Za-z0-9_-]/g : /[^a-z0-9._]/g;
    let raw = $('#chars').value;
    if (!invite) raw = raw.toLowerCase();
    return [...new Set(raw.replace(bad, ''))].join('');
  }
  return (SETS[invite ? 'invite' : 'user'][mode] || '');
}

function syncMode() {
  const m = $('#mode').value;
  const invite = $('#kind').value === 'invite';
  $('#singlebox').hidden = m !== 'single';
  $('#wordbox').hidden = m !== 'wordlist';
  $('#custombox').hidden = m !== 'custom';
  $('#genrow').hidden = m === 'single' || m === 'wordlist';
  $('#single').placeholder = invite ? 'code d\'invitation' : 'pseudo';
  $('#charhint').textContent = invite
    ? 'autorisés : a-z A-Z 0-9 - _  (min. 2)'
    : 'autorisés : a-z 0-9 . _  (min. 2, pas de point aux extrémités)';
  paint();
}

$('#kind').addEventListener('change', () => {
  if ($('#mode').value === 'custom') $('#chars').value = SETS[$('#kind').value].mixed;
  syncMode();
});
$('#mode').addEventListener('change', syncMode);
$('#chars').addEventListener('input', () => {
  const cs = charset($('#kind').value === 'invite', 'custom');
  $('#charhint').textContent = `${cs.length} caractère(s) retenu(s)`;
});

/* ---------- proxies ---------- */
function parseProxies() {
  PL = $('#proxies').value.split('\n').map(l => {
    let s = l.trim();
    if (!s || s.startsWith('#')) return null;
    if (!/^[a-z0-9]+:\/\//i.test(s)) {
      const p = s.split(':');
      s = p.length === 4 ? `socks5://${p[2]}:${p[3]}@${p[0]}:${p[1]}` : `socks5://${s}`;
    }
    return s;
  }).filter(Boolean);
  R.rr = 0;
}
$('#proxies').addEventListener('input', parseProxies);

function nextProxy() {
  if (!PL.length) return null;
  if (S.rot === 'one') return PL[0];
  if (S.rot === 'rand') return PL[Math.floor(Math.random() * PL.length)];
  return PL[(R.rr++) % PL.length];
}

/* ---------- requête ---------- */
async function call(url, method, body) {
  const proxy = nextProxy();
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), S.tmo + 2500);
  const headers = { 'content-type': 'application/json' };
  if (RELAY_TOKEN) headers['x-relay-token'] = RELAY_TOKEN;
  try {
    const r = await fetch(S.relay, {
      method: 'POST',
      headers,
      body: JSON.stringify({ proxy, url, method, body, headers: HDR }),
      signal: ac.signal
    });
    if (!r.ok) throw new Error(r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    return j;
  } finally { clearTimeout(t); }
}

/* ---------- validation ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));

function validName(n) {
  return n.length >= 2 && n.length <= 32 && !n.startsWith('.')
    && !n.endsWith('.') && !n.includes('..') && /^[a-z0-9._]+$/.test(n);
}
function validInvite(n) {
  return n.length >= 2 && n.length <= 32 && /^[A-Za-z0-9_-]+$/.test(n);
}

/* ---------- liste ---------- */
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function build() {
  const invite = $('#kind').value === 'invite';
  const mode = $('#mode').value;
  const ok = invite ? validInvite : validName;
  const cap = clamp(+$('#cap').value || 5000, 1, 300000);

  if (mode === 'single') {
    let v = $('#single').value.trim();
    if (!invite) v = v.toLowerCase();
    return ok(v) ? [v] : [];
  }

  if (mode === 'wordlist') {
    const seen = new Set(), out = [];
    for (const line of $('#words').value.split('\n')) {
      let v = line.trim();
      if (!v || v.startsWith('#')) continue;
      if (!invite) v = v.toLowerCase();
      if (!ok(v) || seen.has(v)) continue;
      seen.add(v);
      out.push(v);
      if (out.length >= cap) break;
    }
    return shuffle(out);
  }

  const cs = charset(invite, mode);
  if (!cs.length) return [];
  const len = clamp(+$('#len').value || 2, 2, 8);
  const combos = Math.pow(cs.length, len);
  const out = [], seen = new Set();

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
  return shuffle(out);
}

/* ---------- vérification ---------- */
async function check(item, invite) {
  let tries = 0, throttles = 0;
  while (tries <= S.ret && throttles < 20) {
    if (!R.run) return ['er', 'arrêté'];
    while (R.paused && R.run) await sleep(120);
    const w = R.throttle - Date.now();
    if (w > 0) await sleep(w);
    try {
      const r = invite
        ? await call(INV_API + encodeURIComponent(item) + '?with_counts=false', 'GET')
        : await call(USER_API, 'POST', { username: item });

      if (r.status === 429) {
        throttles++;
        R.throttle = Date.now() + 1200 + Math.random() * 1500;
        await sleep(250 * (throttles + 1));
        continue;
      }
      if ([403, 500, 502, 503, 504, 0].includes(r.status)) {
        tries++;
        await sleep(400 * tries);
        continue;
      }
      tries++;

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
      await sleep(300 * tries);
    } catch (e) {
      tries++;
      await sleep(400 * tries);
    }
  }
  return ['er', 'échec'];
}

/* ---------- affichage ---------- */
const esc = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));

function row(item, cls, detail) {
  const d = document.createElement('div');
  d.className = cls;
  d.innerHTML = `<span>${esc(item)}</span><span>${esc(detail)}</span>`;
  $('#out').prepend(d);
  while ($('#out').children.length > 800) $('#out').lastChild.remove();
}

function paint() {
  const pct = R.total ? R.done / R.total * 100 : 0;
  $('#bar').style.width = pct + '%';
  if (!R.run) {
    if (!$('#left').dataset.msg) {
      const n = build().length;
      $('#left').textContent = $('#mode').value === 'single'
        ? (n ? 'valeur valide' : 'valeur invalide')
        : `${n.toLocaleString('fr-FR')} entrée(s) à vérifier`;
    }
  }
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
  parseProxies();
  if (!PL.length) { $('#left').dataset.msg = '1'; $('#left').textContent = 'ajoute au moins un proxy'; return; }

  const items = build();
  if (!items.length) {
    $('#left').dataset.msg = '1';
    $('#left').textContent = $('#mode').value === 'single'
      ? 'valeur invalide' : 'aucune entrée valide';
    return;
  }

  delete $('#left').dataset.msg;
  R.run = true; R.paused = false; R.done = R.free = R.idx = 0;
  R.total = items.length; R.items = items; R.throttle = 0; R.rr = 0; R.t0 = Date.now();
  found.length = 0;
  $('#out').innerHTML = '';
  $('#acts').innerHTML = '<button class="btn sm" id="pause">Pause</button><button class="btn sm" id="stop">Arrêter</button>';
  $('#start').disabled = true;
  $('#pause').onclick = () => { R.paused = !R.paused; $('#pause').textContent = R.paused ? 'Reprendre' : 'Pause'; };
  $('#stop').onclick = () => { R.run = false; };
  paint();

  const n = Math.min(S.conc, items.length);
  await Promise.all(Array.from({ length: n }, () => worker($('#kind').value === 'invite')));

  R.run = false; R.paused = false;
  $('#start').disabled = false;
  $('#acts').innerHTML = '';
  $('#left').dataset.msg = '1';
  $('#left').textContent = `terminé, ${R.free} libre(s) sur ${R.total}`;
  paint();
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

/* ---------- liste importée ---------- */
$('#wload').onclick = () => $('#wfile').click();
$('#wfile').onchange = e => {
  const f = e.target.files[0];
  if (!f) return;
  const r = new FileReader();
  r.onload = () => { $('#words').value = String(r.result); save(); paint(); };
  r.readAsText(f);
  e.target.value = '';
};
$('#wdrop').onclick = () => { $('#words').value = ''; save(); paint(); };

/* ---------- outils ---------- */
$('#test').onclick = async () => {
  parseProxies();
  const box = $('#ptest');
  box.textContent = '';
  if (!PL.length) { box.textContent = 'aucun proxy'; return; }
  for (const p of PL.slice(0, 15)) {
    const label = p.replace(/\/\/[^@]*@/, '//***@');
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), S.tmo + 2000);
    try {
      const r = await fetch(S.relay, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ proxy: p, url: 'https://api.ipify.org?format=json', method: 'GET', headers: {} }),
        signal: ac.signal
      });
      const j = await r.json();
      box.textContent += `${j.status === 200 ? 'ok' : 'hs'}  ${label}\n`;
    } catch (e) { box.textContent += `hs  ${label}\n`; }
    finally { clearTimeout(t); }
  }
};

$('#clear').onclick = () => { $('#out').innerHTML = ''; $('#exports').innerHTML = ''; found.length = 0; };

load();
parseProxies();
if ($('#mode').value === 'custom' && !$('#chars').value) $('#chars').value = SETS[$('#kind').value].mixed;
syncMode();

fetch('/relay-token').then(r => r.text()).then(t => { RELAY_TOKEN = t.trim(); }).catch(() => {});