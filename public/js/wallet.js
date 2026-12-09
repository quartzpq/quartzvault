import { generateMnemonic, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import * as P from './protocol.js';
import { api, $, $$, esc, num, short, ago, coins, link, toast, copy } from './core.js';

const KEY = 'qvlt_wallet';
const ITER = 310_000;
const AUTOLOCK_MS = 15 * 60_000;
let stored = JSON.parse(localStorage.getItem(KEY) || 'null');
let pendingWords = null, mode = 'create', address = null, account = null, chainInfo = null, refreshTimer = null, idleTimer = null;

// ---------- worker ----------
const worker = new Worker('/js/wallet-worker.js', { type: 'module' });
let seq = 0;
const waiting = new Map();
worker.onmessage = ({ data }) => { const w = waiting.get(data.id); waiting.delete(data.id); data.error ? w.reject(new Error(data.error)) : w.resolve(data); };
const ask = (msg) => new Promise((resolve, reject) => { const id = ++seq; waiting.set(id, { resolve, reject }); worker.postMessage({ id, ...msg }); });

// ---------- password lock (PBKDF2-SHA256 + AES-GCM, WebCrypto) ----------
const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
async function keyFrom(password, salt) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITER }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(words, password, addr) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFrom(password, salt), new TextEncoder().encode(words));
  return { v: 1, address: addr, kdf: { name: 'PBKDF2-SHA256', iterations: ITER }, salt: b64(salt), iv: b64(iv), ct: b64(ct) };
}
async function open(password) {
  try {
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(stored.iv) }, await keyFrom(password, unb64(stored.salt)), unb64(stored.ct));
    return new TextDecoder().decode(pt);
  } catch { throw new Error('Wrong password'); }
}

// ---------- views ----------
function show(id) { $$('.wv').forEach((v) => (v.hidden = v.id !== id)); window.scrollTo({ top: 0 }); }
function busy(btn, text) { btn.disabled = true; btn.dataset.label ??= btn.textContent; btn.textContent = text; }
function idle(btn) { btn.disabled = false; btn.textContent = btn.dataset.label; }

$$('[data-back]').forEach((b) => (b.onclick = () => show(stored ? 'v-locked' : 'v-start')));
$('#go-create').onclick = () => {
  mode = 'create';
  pendingWords = generateMnemonic(wordlist, 256);
  $('#words').innerHTML = pendingWords.split(' ').map((w) => `<li><span>${esc(w)}</span></li>`).join('');
  $('#wrote').checked = false;
  $('#words-next').disabled = true;
  show('v-words');
};
$('#wrote').onchange = (e) => ($('#words-next').disabled = !e.target.checked);
let checks = [];
$('#words-next').onclick = () => {
  const all = pendingWords.split(' ');
  checks = [];
  while (checks.length < 3) { const i = Math.floor(Math.random() * 24); if (!checks.includes(i)) checks.push(i); }
  checks.sort((a, b) => a - b);
  $('#confirm-fields').innerHTML = checks.map((i) => `<label for="c${i}">Word ${i + 1}</label><input id="c${i}" class="mono" autocomplete="off" autocapitalize="off" spellcheck="false">`).join('');
  show('v-confirm');
  void all;
};
$('#confirm-back').onclick = () => show('v-words');
$('#confirm-next').onclick = () => {
  const all = pendingWords.split(' ');
  const wrong = checks.filter((i) => $(`#c${i}`).value.trim().toLowerCase() !== all[i]);
  if (wrong.length) return toast(`Word ${wrong[0] + 1} doesn't match. Check what you wrote.`);
  $('#pass-step').textContent = 'Step 3 of 3';
  show('v-pass');
};
$('#go-restore').onclick = () => { mode = 'restore'; $('#rwords').value = ''; show('v-restore'); };
$('#forgot').onclick = () => { mode = 'restore'; $('#rwords').value = ''; show('v-restore'); };
$('#restore-next').onclick = () => {
  const w = $('#rwords').value.trim().toLowerCase().split(/\s+/).join(' ');
  if (w.split(' ').length !== 24) return toast(`That is ${w ? w.split(' ').length : 0} words; a Quartz wallet has 24`);
  if (!validateMnemonic(w, wordlist)) return toast("Those words don't form a valid wallet. Check the spelling and order.");
  pendingWords = w;
  $('#pass-step').textContent = 'Restore';
  show('v-pass');
};
$('#pass-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const p1 = $('#p1').value, p2 = $('#p2').value;
  if (p1.length < 8) return toast('Use at least 8 characters');
  if (p1 !== p2) return toast("The two passwords don't match");
  const btn = $('#pass-go');
  busy(btn, 'Making both keys…');
  try {
    const { address: a } = await ask({ cmd: 'unlock', mnemonic: pendingWords });
    stored = await seal(pendingWords, p1, a);
    localStorage.setItem(KEY, JSON.stringify(stored));
    pendingWords = null;
    $('#p1').value = $('#p2').value = '';
    enter(a);
    toast(mode === 'create' ? 'Wallet made. Your keys stay on this device.' : 'Wallet restored');
  } catch (err) { toast(err.message); }
  idle(btn);
});
$('#unlock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('#unlock-go');
  busy(btn, 'Unlocking…');
  try {
    const words = await open($('#up').value);
    const { address: a } = await ask({ cmd: 'unlock', mnemonic: words });
    if (a !== stored.address) throw new Error('These keys do not match the saved address');
    $('#up').value = '';
    enter(a);
  } catch (err) { toast(err.message); }
  idle(btn);
});

// ---------- unlocked app ----------
function tab(name) {
  $$('.wtabs [data-tab]').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  $$('.wtab').forEach((t) => (t.hidden = t.id !== `t-${name}`));
}
$$('.wtabs [data-tab]').forEach((b) => (b.onclick = () => tab(b.dataset.tab)));
document.addEventListener('click', (e) => { const g = e.target.closest('[data-goto]'); if (g) tab(g.dataset.goto); });

async function enter(a) {
  address = a;
  chainInfo = await api('/api/chain');
  $('#my-addr').textContent = short(a, 10);
  $('#recv-addr').textContent = a.replace(/^0x/, '0x ').replace(/(.{8})/g, '$1 ').trim();
  show('v-app');
  tab('overview');
  await refresh();
  clearInterval(refreshTimer);
  refreshTimer = setInterval(refresh, 10_000);
  bumpIdle();
}
async function lock() {
  await ask({ cmd: 'lock' });
  address = null; account = null;
  clearInterval(refreshTimer);
  $('#locked-addr').textContent = stored.address;
  $('#reveal-words').hidden = true;
  $('#reveal-words').innerHTML = '';
  show('v-locked');
}
$('#lock').onclick = lock;
function bumpIdle() { clearTimeout(idleTimer); if (address) idleTimer = setTimeout(() => { lock(); toast('Locked after 15 minutes without activity'); }, AUTOLOCK_MS); }
['click', 'keydown'].forEach((ev) => document.addEventListener(ev, bumpIdle));

const row = (t) => {
  const out = t.from === address;
  const other = out ? t.to : t.from;
  const st = t.status === 'pending' ? '<span class="tag v-pending">pending</span>' : t.final ? '<span class="tag v-early">final</span>' : `<span class="tag v-late">${t.confirmations}/7</span>`;
  return `<tr><td>${out ? 'Sent to' : 'Received from'} <a class="mono" href="${link.addr(other)}">${short(other, 6)}</a></td>
    <td class="r mono ${out ? '' : 'ok'}">${out ? '−' : '+'}${coins(BigInt(t.amount) + (out ? BigInt(t.fee) : 0n), 8)}</td><td>${st}</td>
    <td class="faint small"><a href="${link.tx(t.id)}">${ago(t.time)}</a></td></tr>`;
};
async function refresh() {
  if (!address) return;
  try {
    account = await api(`/api/address/${address}`);
    $('#bal').textContent = coins(account.balance, 8);
    const parts = [];
    if (account.incoming_pending !== '0') parts.push(`+${coins(account.incoming_pending, 8)} arriving`);
    if (account.spendable !== account.balance) parts.push(`${coins(account.spendable, 8)} spendable now`);
    if (account.blocks_mined) parts.push(`${num(account.blocks_mined)} blocks mined`);
    $('#bal-sub').textContent = parts.join(' · ');
    $('#send-avail').textContent = `Available: ${coins(account.spendable, 8)} QVLT`;
    const table = (txs) => (txs.length ? `<table class="t"><tbody>${txs.map(row).join('')}</tbody></table>` : '<p class="muted">Nothing yet. <a href="/faucet">Get free coins</a> or <a href="/miner">mine some</a>.</p>');
    $('#recent').innerHTML = table(account.txs.slice(0, 5));
    $('#activity').innerHTML = table(account.txs);
  } catch { $('#bal-sub').textContent = 'The node is not answering right now.'; }
}

// send
$('#max').onclick = () => {
  if (!account) return;
  const fee = P.parseAmount($('#fee').value || '0.0001');
  const max = BigInt(account.spendable) - fee;
  $('#amt').value = max > 0n ? P.fmt(max).replace(/,/g, '') : '0';
};
$('#send-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const to = $('#to').value.trim().toLowerCase();
  let amount, fee;
  try { amount = P.parseAmount($('#amt').value); fee = P.parseAmount($('#fee').value || '0.0001'); } catch (err) { return toast(err.message); }
  if (!P.isAddress(to)) return toast(/^0x[0-9a-f]{40}$/.test(to) ? 'That is a Robinhood Chain address. Quartz addresses are 0x and 64 characters.' : 'A Quartz address is 0x and 64 characters');
  if (to === address) return toast("That's your own address");
  if (amount <= 0n) return toast('Send more than zero');
  if (fee < P.MIN_FEE) return toast(`The fee must be at least ${P.fmt(P.MIN_FEE)} QVLT`);
  await refresh();
  if (BigInt(account.spendable) < amount + fee) return toast('Not enough QVLT for that amount and fee');
  const btn = $('#send-go');
  busy(btn, 'Signing with ML-DSA and SLH-DSA…');
  try {
    const signed = await ask({ cmd: 'sign', chain: { name: chainInfo.name, genesis: chainInfo.genesis }, to, amount: amount.toString(), fee: fee.toString(), nonce: account.next_nonce, withKeys: !account.has_keys });
    const r = await api('/api/tx', { method: 'POST', body: { raw: signed.raw } });
    $('#send-form').hidden = true;
    $('#sent').hidden = false;
    $('#sent-what').textContent = `${P.fmt(amount)} QVLT to ${short(to, 6)}`;
    $('#sent-link').href = link.tx(r.id);
    $('#sent-state').textContent = 'Waiting for the next block. Seven confirmations make it final.';
    $('#to').value = $('#amt').value = '';
    refresh();
  } catch (err) { toast(err.message); }
  idle(btn);
});
$('#send-more').onclick = () => { $('#sent').hidden = true; $('#send-form').hidden = false; };

// receive
$('#recv-copy').onclick = () => copy(address, 'Address copied');
$('#copy-addr').onclick = () => copy(address, 'Address copied');

// settings
$('#reveal-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const words = await open($('#rp').value);
    $('#rp').value = '';
    const ol = $('#reveal-words');
    ol.innerHTML = words.split(' ').map((w) => `<li><span>${esc(w)}</span></li>`).join('');
    ol.hidden = false;
    setTimeout(() => { ol.hidden = true; ol.innerHTML = ''; }, 60_000);
  } catch (err) { toast(err.message); }
});
$('#del').onclick = async () => {
  if ($('#del-confirm').value !== 'DELETE') return toast('Type DELETE to confirm');
  localStorage.removeItem(KEY);
  stored = null;
  await ask({ cmd: 'lock' });
  address = null;
  clearInterval(refreshTimer);
  toast('Wallet removed from this device');
  show('v-start');
};

// ---------- start ----------
if (stored) { $('#locked-addr').textContent = stored.address; show('v-locked'); }
else show('v-start');
