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
