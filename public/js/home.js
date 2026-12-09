import { sha256 } from '@noble/hashes/sha2.js';
import { api, $, $$, esc, num, short, ago, coins, rate, link, copy, SITE, siteReady } from './core.js';

// ---------- token and contract address ----------
$$('[data-token]').forEach((el) => (el.textContent = SITE.token));
$$('[data-token-chain]').forEach((el) => (el.textContent = SITE.tokenChain));
siteReady.then(() => {
  if (!SITE.tokenAddress) return;
  $('#ca-addr').textContent = SITE.tokenAddress;
  $('#ca-addr').classList.add('live');
  $$('[data-ca-text]').forEach((el) => { el.textContent = SITE.tokenAddress; el.classList.add('live'); });
  const btn = $('#ca-copy');
  btn.disabled = false;
  btn.onclick = () => copy(SITE.tokenAddress, 'Contract address copied');
  const ex = $('#ca-exp');
  if (ex) { ex.href = SITE.tokenExplorer + '/token/' + SITE.tokenAddress; ex.hidden = false; }
  // roadmap: the token stage turns live once a contract address is posted in the admin panel
  const tag = $('#stage-token-tag');
  if (tag) {
    tag.textContent = 'Live';
    tag.classList.replace('v-late', 'v-early');
    $('#stage-token-text').innerHTML = `Live on ${esc(SITE.tokenChain)}. Contract <a class="mono" href="#token">${esc(short(SITE.tokenAddress, 6))}</a>: the only address to trust.`;
  }
});

// ---------- live network ----------
let lastTip = null;
async function refresh() {
  try {
    const s = await api('/api/status');
    const set = (k, v) => $$(`[data-k="${k}"]`).forEach((el) => (el.textContent = v));
    set('height', num(s.height));
    set('hashrate', rate(s.hashrate));
    set('payments_24h', num(s.payments_24h));
    set('mempool', num(s.mempool));
    set('holders', num(s.holders));
    set('supply', coins(s.supply, 0));
    if (s.tip === lastTip) return;
    lastTip = s.tip;
    const { blocks } = await api('/api/blocks?limit=8');
    const b = blocks[0];
    $('#pass-h').textContent = `#${num(b.height)}`;
    $('#pass-hash').textContent = short(b.hash, 10);
    $('#pass-tx').textContent = `${b.payments} payment${b.payments === 1 ? '' : 's'}`;
    $('#pass-at').textContent = ago(b.time);
    $('#pass-link').href = link.block(b.height);
    $('#strip').innerHTML = blocks.map((x, i) => `
      <a class="blk${i === 0 ? ' new' : ''}" href="${link.block(x.height)}">
        <span class="cap">Block</span><b>#${num(x.height)}</b>
        <span class="mono small">${short(x.hash, 5)}</span>
        <span class="small faint">${x.payments} pay · ${ago(x.time)}</span>
      </a>`).join('<span class="link" aria-hidden="true"></span>');
  } catch {
    $('#strip').innerHTML = '<p class="muted">The node is not answering right now.</p>';
  }
}
refresh();
setInterval(refresh, 10_000);

// ---------- proof-of-work practice chain ----------
const ZEROS = '000';
const enc = new TextEncoder();
const hx = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const hashOf = (b) => hx(sha256(enc.encode(`${b.n}|${b.prev}|${b.data}|${b.nonce}`)));
const PAY = ['Ada pays Ben 5 QVLT', 'Ben pays Cy 2 QVLT', 'Cy pays Dee 1.5 QVLT', 'Dee pays Eve 0.7 QVLT', 'Eve pays Ada 3 QVLT', 'Ada pays Cy 0.2 QVLT'];
let blocks = [], tries = 0, busy = false;

function mineBlock(n, prev, data) {
  return new Promise((resolve) => {
    const b = { n, prev, data, nonce: 0, hash: '' };
    const step = () => {
      for (let i = 0; i < 400; i++) {
        b.hash = hashOf(b);
        tries++;
        if (b.hash.startsWith(ZEROS)) { $('#pow-tries').textContent = `${num(tries)} tries`; return resolve(b); }
        b.nonce++;
      }
      $('#pow-tries').textContent = `${num(tries)} tries`;
      setTimeout(step, 0);
    };
    step();
  });
}
function draw() {
  let broken = false;
  $('#pow-chain').innerHTML = blocks.map((b, i) => {
    const real = hashOf(b);
    const ok = real.startsWith(ZEROS) && (i === 0 || b.prev === blocks[i - 1].hash) && real === b.hash;
    if (!ok) broken = true;
    const bad = broken;
    return `<div class="pblk${bad ? ' bad' : ''}">
      <div class="row"><b>#${b.n}</b><span class="tag ${bad ? 'v-rejected' : 'v-early'}">${bad ? 'broken' : 'valid'}</span></div>
      <p class="small">${esc(b.data)}</p>
      <dl><dt>nonce</dt><dd class="mono">${num(b.nonce)}</dd><dt>prev</dt><dd class="mono">${b.prev.slice(0, 10)}…</dd><dt>hash</dt><dd class="mono ${bad ? 'red' : 'ok'}">${real.slice(0, 10)}…</dd></dl>
    </div>`;
  }).join('');
}
async function add() {
  if (busy) return;
  busy = true;
  $('#pow-mine').disabled = true;
  const prev = blocks.length ? blocks[blocks.length - 1].hash : '0'.repeat(64);
  const b = await mineBlock(blocks.length, prev, PAY[blocks.length % PAY.length]);
  blocks.push(b);
  if (blocks.length > 5) blocks.shift();
  draw();
  busy = false;
  $('#pow-mine').disabled = false;
}
async function reset() {
  blocks = []; tries = 0;
  await add(); await add(); await add();
}
$('#pow-mine').onclick = add;
$('#pow-reset').onclick = () => { if (!busy) reset(); };
$('#pow-tamper').onclick = () => {
  if (blocks.length < 2) return;
  const b = blocks[Math.max(0, blocks.length - 3)];
  b.data = b.data.replace(/[\d.]+ QVLT/, '500 QVLT');
  draw();
};
reset();
