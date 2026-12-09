'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[c]));
const api = (u, o = {}) => fetch(u, { headers: { 'content-type': 'application/json' }, ...o });
const day = t => t ? new Date(t).toLocaleDateString('fr-FR') : '—';

document.querySelectorAll('[data-pane]').forEach(b => b.onclick = () => {
  document.querySelectorAll('[data-pane]').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('.pane').forEach(p => p.classList.toggle('on', p.id === 'pane-' + b.dataset.pane));
  if (innerWidth < 1000) document.body.classList.remove('nav-open');
});

async function loadProxies() {
  const r = await api('/api/proxies');
  if (r.status === 401) return location.href = '/';
  if (!r.ok) return;
  const { items } = await r.json();
  $('#pcount').textContent = items.length;
  $('#rows').innerHTML = items.map(p => `
    <tr data-id="${p.id}">
      <td class="mono">${esc(p.url)}</td>
      <td><span class="tag ${esc(p.status)}">${esc(p.status)}</span></td>
      <td class="n">${p.fails || 0}</td>
      <td class="n">
        <button class="btn sm ${p.enabled ? 'on' : ''}" data-act="toggle">${p.enabled ? 'actif' : 'off'}</button>
        <button class="btn sm" data-act="del">suppr.</button>
      </td>
    </tr>`).join('');
}

async function loadUsers() {
  const r = await api('/api/users');
  if (!r.ok) return;
  const { items } = await r.json();
  $('#users').innerHTML = items.map(u => `
    <tr data-id="${u.id}">
      <td class="mono">${esc(u.email)}</td>
      <td><span class="tag">${u.via === 'google' ? 'google' : 'mdp'}</span></td>
      <td>${u.admin ? '<span class="tag ok">admin</span>' : 'membre'}</td>
      <td>${u.disabled ? '<span class="tag bad">bloqué</span>' : 'actif'}</td>
      <td class="n">${day(u.createdAt)}</td>
      <td class="n">
        <button class="btn sm" data-act="admin">${u.admin ? 'retirer admin' : 'admin'}</button>
        <button class="btn sm" data-act="block">${u.disabled ? 'débloquer' : 'bloquer'}</button>
      </td>
    </tr>`).join('');
}

$('#rows').onclick = async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const id = b.closest('tr').dataset.id;
  if (b.dataset.act === 'del') await api('/api/proxies/' + id, { method: 'DELETE' });
  else await api('/api/proxies/' + id, { method: 'PATCH', body: JSON.stringify({ enabled: !b.classList.contains('on') }) });
  loadProxies();
};

$('#users').onclick = async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const tr = b.closest('tr');
  const body = b.dataset.act === 'admin'
    ? { admin: !tr.querySelector('.tag.ok') }
    : { disabled: !tr.querySelector('.tag.bad') };
  await api('/api/users/' + tr.dataset.id, { method: 'PATCH', body: JSON.stringify(body) });
  loadUsers();
};

$('#add').onclick = async () => {
  const lines = $('#bulk').value;
  if (!lines.trim()) return;
  const r = await api('/api/proxies', { method: 'POST', body: JSON.stringify({ lines }) });
  const j = await r.json().catch(() => ({}));
  $('#msg').textContent = j.added !== undefined ? `${j.added} ajouté(s), doublons ignorés` : (j.error || 'échec');
  $('#bulk').value = '';
  loadProxies();
};

$('#testall').onclick = async () => {
  $('#msg').textContent = 'test en cours…';
  const r = await api('/api/proxies/test', { method: 'POST' });
  const j = await r.json().catch(() => ({}));
  $('#msg').textContent = `${(j.out || []).filter(x => x[1]).length} ok / ${(j.out || []).length}`;
  loadProxies();
};

$('#reload').onclick = loadProxies;

(async () => {
  const me = await fetch('/api/me');
  if (me.status === 401) return location.href = '/';
  const j = await me.json();
  if (!j.admin) return location.href = '/dashboard.html';
  loadProxies();
  loadUsers();
})();
