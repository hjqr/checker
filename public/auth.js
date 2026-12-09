'use strict';
const $ = s => document.querySelector(s);
let mode = 'login';

function setMode(m) {
  mode = m;
  $('#tab-login').classList.toggle('on', m === 'login');
  $('#tab-reg').classList.toggle('on', m === 'register');
  $('#submit').textContent = m === 'login' ? 'Se connecter' : 'Créer le compte';
  $('#password').setAttribute('autocomplete', m === 'login' ? 'current-password' : 'new-password');
  $('#err').textContent = '';
}
$('#tab-login').onclick = () => setMode('login');
$('#tab-reg').onclick = () => setMode('register');

$('#form').onsubmit = async e => {
  e.preventDefault();
  const btn = $('#submit');
  btn.disabled = true;
  $('#err').textContent = '';
  try {
    const r = await fetch('/api/' + mode, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: $('#email').value, password: $('#password').value })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'échec');
    location.href = '/dashboard.html';
  } catch (err) {
    $('#err').textContent = err.message;
    btn.disabled = false;
  }
};

$('#google').onclick = async () => {
  const btn = $('#google');
  btn.disabled = true;
  $('#err').textContent = '';
  try {
    if (!window.firebase.apps.length) firebase.initializeApp(window.FIREBASE_CONFIG);
    const prov = new firebase.auth.GoogleAuthProvider();
    prov.setCustomParameters({ prompt: 'select_account' });
    const res = await firebase.auth().signInWithPopup(prov);
    const idToken = await res.user.getIdToken();
    const r = await fetch('/api/google', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ idToken })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'connexion refusée');
    location.href = '/dashboard.html';
  } catch (e) {
    const c = String(e.code || '');
    $('#err').textContent =
      c === 'auth/popup-closed-by-user' ? 'fenêtre fermée'
      : c === 'auth/unauthorized-domain' ? 'domaine non autorisé dans la console Firebase'
      : (e.message || 'échec');
    btn.disabled = false;
  }
};

fetch('/api/me').then(r => { if (r.ok) location.href = '/dashboard.html'; }).catch(() => {});
