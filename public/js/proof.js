import * as P from './protocol.js';
import { api, $, num, short, link, toast } from './core.js';

let original = null, raw = null, keys = null, network = null, flips = [], skip = 0, sample = false;
const cvs = $('#bytes'), ctx = cvs.getContext('2d');
const COLORS = { body: '#ffffff', keys: '#5a5a5a', ml: '#b4b4b4', slh: '#7c7c7c', flip: '#ff5d73' };
let layout = { cols: 0, size: 0 };

function region(i, withKeys) {
  if (i <= P.TX_BODY) return 'body';
  let o = P.TX_BODY + 1;
  if (withKeys) { if (i < o + P.ML_PK + P.SLH_PK) return 'keys'; o += P.ML_PK + P.SLH_PK; }
  return i < o + P.ML_SIG ? 'ml' : 'slh';
}

function draw() {
  if (!raw) return;
  const w = cvs.clientWidth, dpr = Math.min(2, devicePixelRatio || 1);
  const size = w < 600 ? 4 : 6, gap = 1, cols = Math.floor(w / (size + gap));
  const rows = Math.ceil(raw.length / cols);
  cvs.style.height = rows * (size + gap) + 'px';
  cvs.width = w * dpr; cvs.height = rows * (size + gap) * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  layout = { cols, size, gap };
  const withKeys = original[P.TX_BODY] === 1, flipped = new Set(flips.map((f) => f.i));
  for (let i = 0; i < raw.length; i++) {
    ctx.fillStyle = flipped.has(i) ? COLORS.flip : COLORS[region(i, withKeys)];
    ctx.globalAlpha = flipped.has(i) ? 1 : 0.35 + (raw[i] / 255) * 0.65;
    ctx.fillRect((i % cols) * (size + gap), Math.floor(i / cols) * (size + gap), size, size);
  }
  ctx.globalAlpha = 1;
}

function check() {
  const set = (id, ok, why) => {
    const el = $(id);
    el.classList.toggle('ok', ok); el.classList.toggle('bad', !ok);
    el.querySelector('.v-state').innerHTML = ok ? '✓ Signature holds' : `✕ Refused${why ? ` · <span class="small">${why}</span>` : ''}`;
  };
  let t;
  try { t = P.decodeTx(raw); } catch {
    set('#v-ml', false, 'malformed'); set('#v-slh', false, 'malformed');
    return msg(false, 'The payment no longer even reads as a payment.');
  }
  const mlPk = t.mlPk || keys.ml, slhPk = t.slhPk || keys.slh;
  const addrOk = !t.mlPk || P.addressOf(t.mlPk, t.slhPk) === t.from;
  const r = P.verifySigs(network, t, mlPk, slhPk);
  set('#v-ml', r.ml && addrOk, !addrOk ? 'keys no longer match the address' : '');
  set('#v-slh', r.slh && addrOk, !addrOk ? 'keys no longer match the address' : '');
  if (!flips.length) return msg(true, sample
    ? `The chain has no payments yet, so your browser just signed a sample payment of ${P.fmt(t.amount)} QVLT with fresh keys. Both locks hold. Click any square to flip a bit.`
    : `A real payment of ${P.fmt(t.amount)} QVLT. Both locks hold. Click any square to flip a bit.`);
  const f = flips[flips.length - 1];
  const where = { body: 'the payment itself', keys: 'a public key', ml: 'the ML-DSA signature', slh: 'the SLH-DSA signature' }[region(f.i, original[P.TX_BODY] === 1)];
  const both = r.ml && r.slh && addrOk;
  msg(both, both ? 'Both still hold (that bit was flipped back).' : `You flipped bit ${f.bit} of byte ${num(f.i)}, in ${where}. ${r.ml !== r.slh && addrOk ? 'One lock still holds, and one of two is never enough: no node will accept this payment.' : 'No node will accept this payment.'}`);
}
function msg(ok, text) { const m = $('#pmsg'); m.textContent = text; m.className = ok ? 'muted' : 'red'; }

function flip(i, bit = Math.floor(Math.random() * 8)) {
  raw[i] ^= 1 << bit;
  flips.push({ i, bit });
  draw(); check();
}

// fallback for a brand-new chain: a throwaway payment signed in a worker (SLH-DSA signing takes a moment)
function signSample(chain) {
  return new Promise((resolve, reject) => {
    const w = new Worker('/js/proof-worker.js', { type: 'module' });
    w.onmessage = ({ data }) => { w.terminate(); data.error ? reject(new Error(data.error)) : resolve({ id: data.id, raw: data.raw, height: null }); };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'Could not sign a sample payment')); };
    w.postMessage({ chain: { name: chain.name, genesis: chain.genesis } });
  });
}

async function load(id) {
  $('#pmsg').textContent = 'Taking a payment from the chain…';
  try {
    let d;
    network = await api('/api/chain');
    sample = false;
    if (id) { const t = await api(`/api/tx/${id}?raw=1`); d = { id: t.id, raw: t.raw, height: t.height }; }
    else {
      try { d = await api(`/api/sample?n=${skip++}`); }
      catch (e) {
        if (e.status && e.status !== 404) throw e;
        $('#pmsg').textContent = 'No payments on the chain yet. Signing a sample payment on your device…';
        d = await signSample(network); sample = true;
      }
    }
    original = P.unhex(d.raw);
    raw = original.slice();
    flips = [];
    const t = P.decodeTx(original);
    keys = null;
    if (!t.mlPk) { const k = await api(`/api/keys/${t.from}`); keys = { ml: P.unhex(k.ml_dsa_65), slh: P.unhex(k.slh_dsa) }; }
    $('#plink').hidden = sample;
    if (!sample) {
      $('#plink').textContent = `payment ${short(d.id, 6)}${d.height ? ` · block #${num(d.height)}` : ''} ↗`;
      $('#plink').href = link.tx(d.id);
    }
    draw(); check();
  } catch (e) {
    $('#pmsg').textContent = e.message;
  }
}

cvs.addEventListener('click', (e) => {
  if (!raw) return;
  const r = cvs.getBoundingClientRect(), s = layout.size + layout.gap;
  const i = Math.floor((e.clientY - r.top) / s) * layout.cols + Math.floor((e.clientX - r.left) / s);
  if (i >= 0 && i < raw.length) flip(i);
});
// the headline demo: change the payment itself (amount, recipient, nonce...) and both signatures fail.
// Clicking the grid can still flip any byte, including inside one signature.
$('#pflip').onclick = () => raw && flip(1 + Math.floor(Math.random() * (P.TX_BODY - 1)));
$('#pundo').onclick = () => { if (!flips.length) return toast('Nothing to put back'); const f = flips.pop(); raw[f.i] ^= 1 << f.bit; draw(); check(); };
$('#pnext').onclick = () => load();
addEventListener('resize', draw);
load(new URLSearchParams(location.search).get('tx'));
