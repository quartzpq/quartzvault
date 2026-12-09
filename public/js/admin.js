import { api, $, toast } from './core.js';

const show = (id) => ['login', 'editor', 'off'].forEach((v) => ($('#' + v).hidden = v !== id));
const when = (ms) => (ms ? new Date(ms).toLocaleString() : 'never');
function fill(site) {
  $('#ca').value = site.tokenAddress || '';
  $('#xl').value = site.x || '';
  $('#gh').value = site.github || '';
  $('#saved-at').textContent = `Last saved: ${when(site.updated_at)}`;
}
async function load() {
  try {
    const me = await api('/api/admin/me');
    if (!me.enabled) return show('off');
    if (!me.authed) { show('login'); return $('#pw').focus(); }
    fill(me.site);
    show('editor');
  } catch (e) { toast('The node is not answering: ' + e.message); }
}

function busy(btn, text) { btn.disabled = true; btn.dataset.label ??= btn.textContent; btn.textContent = text; }
function idle(btn) { btn.disabled = false; btn.textContent = btn.dataset.label; }

$('#login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#login-go');
  busy(btn, 'Checking…');
  try {
    await api('/api/admin/login', { method: 'POST', body: { password: $('#pw').value } });
    $('#pw').value = '';
    $('#login-note').textContent = '';
    await load();
  } catch (err) { $('#login-note').textContent = err.message; $('#pw').select(); }
  idle(btn);
});

$('#editor').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#save');
  busy(btn, 'Saving…');
  try {
    const r = await api('/api/admin/site', { method: 'POST', body: { tokenAddress: $('#ca').value, x: $('#xl').value, github: $('#gh').value } });
    fill(r.site);
    toast(r.changed.length ? 'Saved. The live site shows the new links now.' : 'Nothing changed');
  } catch (err) {
    if (/session|log in/i.test(err.message)) { toast(err.message); show('login'); }
    else toast(err.message);
  }
  idle(btn);
});

$('#logout').onclick = async () => {
  await api('/api/admin/logout', { method: 'POST', body: {} }).catch(() => {});
  show('login');
};

load();
