'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const admin = require('firebase-admin');

function loadCred() {
  const env = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (env) return JSON.parse(env.startsWith('{') ? env : Buffer.from(env, 'base64').toString('utf8'));
  const f = process.env.FIREBASE_SERVICE_ACCOUNT_FILE || path.join(__dirname, 'serviceAccount.json');
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f, 'utf8'));
  throw new Error('FIREBASE_SERVICE_ACCOUNT manquant');
}

let cred;
try { cred = loadCred(); } catch (e) { console.error('clé Firebase illisible: ' + e.message); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(cred) });

const db = admin.firestore();
db.settings({ ignoreUndefinedProperties: true });

const U = 'users', SE = 'sessions', P = 'proxies', C = 'config', W = 'wordlists';
const uid = e => crypto.createHash('sha1').update(String(e).toLowerCase()).digest('hex');

/* ---------- auth ---------- */
const verifyIdToken = t => admin.auth().verifyIdToken(t);

/* ---------- users ---------- */
const getUser = async email => {
  const d = await db.collection(U).doc(uid(email)).get();
  return d.exists ? { id: d.id, ...d.data() } : null;
};
const getUserById = async id => {
  const d = await db.collection(U).doc(id).get();
  return d.exists ? { id: d.id, ...d.data() } : null;
};
const countUsers = async () => (await db.collection(U).limit(1).get()).size;
const createUser = (email, salt, hash, isAdmin, via) =>
  db.collection(U).doc(uid(email)).set({
    email: String(email).toLowerCase(), salt, hash, admin: !!isAdmin, via: via || 'password',
    disabled: false, createdAt: Date.now(), lastLogin: 0
  });
const touchUser = id => db.collection(U).doc(id).set({ lastLogin: Date.now() }, { merge: true });
const setUser = (id, patch) => db.collection(U).doc(id).set(patch, { merge: true });
const listUsers = async () => (await db.collection(U).orderBy('createdAt', 'desc').limit(500).get())
  .docs.map(d => ({ id: d.id, ...d.data(), salt: undefined, hash: undefined }));

/* ---------- sessions ---------- */
async function newSession(email, isAdmin, ttl, ip) {
  const sid = crypto.randomBytes(24).toString('hex');
  await db.collection(SE).doc(sid).set({
    email: String(email).toLowerCase(), admin: !!isAdmin, exp: Date.now() + ttl, ip: ip || ''
  });
  return sid;
}
const getSession = async sid => {
  const d = await db.collection(SE).doc(sid).get();
  return d.exists ? d.data() : null;
};
const delSession = sid => db.collection(SE).doc(sid).delete();
async function purgeSessions() {
  const s = await db.collection(SE).where('exp', '<', Date.now()).limit(400).get();
  if (s.empty) return;
  const b = db.batch();
  s.forEach(d => b.delete(d.ref));
  await b.commit();
}

/* ---------- proxies ---------- */
function norm(l) {
  let s = String(l).trim();
  if (!s || s.startsWith('#')) return null;
  const m = s.match(/^([^:\s]+):(\d+):([^:\s]+):(.+)$/);
  if (m) return `socks5://${m[3]}:${encodeURIComponent(m[4])}@${m[1]}:${m[2]}`;
  if (!/^[a-z0-9]+:\/\//i.test(s)) {
    const p = s.split(':');
    return p.length === 4
      ? `socks5://${p[2]}:${encodeURIComponent(p[3])}@${p[0]}:${p[1]}`
      : `socks5://${s}`;
  }
  return s;
}
const mask = u => String(u).replace(/\/\/[^@/]*@/, '//');

const listProxies = async () => (await db.collection(P).orderBy('createdAt', 'desc').limit(1000).get())
  .docs.map(d => ({ id: d.id, ...d.data(), url: mask(d.get('url')) }));

const getProxy = async id => {
  const d = await db.collection(P).doc(id).get();
  return d.exists ? { id: d.id, ...d.data() } : null;
};

async function addProxies(lines, by) {
  const have = new Set();
  (await db.collection(P).select('url').limit(5000).get()).forEach(d => have.add(d.get('url')));
  const b = db.batch();
  let n = 0;
  for (const l of lines) {
    const url = norm(l);
    if (!url || have.has(url)) continue;
    have.add(url);
    b.set(db.collection(P).doc(), {
      url, label: mask(url), enabled: true, status: 'new', fails: 0,
      createdAt: Date.now(), createdBy: by || '', usedAt: 0, checkedAt: 0
    });
    if (++n >= 500) break;
  }
  if (n) await b.commit();
  return n;
}
const setProxy = (id, patch) => db.collection(P).doc(id).set(patch, { merge: true });
const delProxy = id => db.collection(P).doc(id).delete();

function markProxy(id, ok) {
  if (ok) return setProxy(id, { status: 'ok', fails: 0, checkedAt: Date.now() });
  return db.runTransaction(async t => {
    const r = db.collection(P).doc(id);
    const d = await t.get(r);
    const f = (d.get('fails') || 0) + 1;
    t.set(r, { fails: f, status: f >= 5 ? 'hs' : 'bad', checkedAt: Date.now() }, { merge: true });
  });
}

let pool = [], turn = 0, poolAt = 0;
async function pickProxy() {
  if (Date.now() - poolAt > 30e3) {
    poolAt = Date.now();
    const s = await db.collection(P).where('enabled', '==', true).limit(2000).get();
    const all = s.docs.map(d => ({ id: d.id, url: d.get('url'), status: d.get('status') }));
    pool = all.filter(x => x.status !== 'hs');
    if (!pool.length) pool = all;
  }
  if (!pool.length) return null;
  const p = pool[turn++ % pool.length];
  setProxy(p.id, { usedAt: Date.now() }).catch(() => {});
  return p;
}
const countPool = async () => (await db.collection(P).where('enabled', '==', true).limit(500).get()).size;

/* ---------- config ---------- */
const getConfig = async email => {
  const d = await db.collection(C).doc(uid(email)).get();
  return d.exists ? d.data() : {};
};
const putConfig = (email, c) =>
  db.collection(C).doc(uid(email)).set({ ...c, updatedAt: Date.now() }, { merge: true });

/* ---------- wordlists ---------- */
const listLists = async email => (await db.collection(W).where('by', '==', email).orderBy('createdAt', 'desc').limit(100).get())
  .docs.map(d => ({ id: d.id, name: d.get('name'), count: d.get('count'), createdAt: d.get('createdAt') }));
const getList = async id => {
  const d = await db.collection(W).doc(id).get();
  return d.exists ? { id: d.id, ...d.data() } : null;
};
const addList = async (email, name, lines) =>
  (await db.collection(W).add({
    name: String(name || 'liste').slice(0, 60), lines, count: lines.length,
    by: email, createdAt: Date.now()
  })).id;
const delList = id => db.collection(W).doc(id).delete();

module.exports = {
  verifyIdToken,
  getUser, getUserById, countUsers, createUser, touchUser, setUser, listUsers,
  newSession, getSession, delSession, purgeSessions,
  listProxies, getProxy, addProxies, setProxy, delProxy, markProxy, pickProxy, countPool,
  getConfig, putConfig, listLists, getList, addList, delList
};
