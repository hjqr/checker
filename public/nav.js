'use strict';
const $ = s => document.querySelector(s);
const bd = $('#backdrop');
const rail = $('#rail');

const close = () => document.body.classList.remove('nav-open');
const toggle = () => document.body.classList.toggle('nav-open');

$('#fab').onclick = toggle;
bd.onclick = close;
document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
rail.querySelectorAll('a[href]').forEach(a => a.onclick = close);

$('#logout').onclick = async () => {
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  try { firebase.auth().signOut(); } catch {}
  location.href = '/';
};

const sel = $('#kind');
if (sel) {
  const btns = [...document.querySelectorAll('.kbtn')];
  const sync = () => btns.forEach(b => b.classList.toggle('on', b.dataset.kind === sel.value));
  btns.forEach(b => b.onclick = () => {
    sel.value = b.dataset.kind;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    sync();
    if (innerWidth < 1000) close();
  });
  sel.addEventListener('change', sync);
  sync();
}

(async () => {
  try {
    const r = await fetch('/api/me');
    if (r.status === 401) return location.href = '/';
    const j = await r.json();
    $('#wemail').textContent = j.email;
    const p = $('#panelink');
    if (p) p.hidden = !j.admin;
  } catch {}
})();
