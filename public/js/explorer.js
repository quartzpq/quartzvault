import { api, $, esc, num, short, ago, utc, coins, rate, link, SITE } from './core.js';

const view = $('#view');
const params = new URLSearchParams(location.search);
const kv = (rows) => `<dl class="kv">${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
const addr = (a) => `<a class="mono" href="${link.addr(a)}">${short(a, 8)}</a>`;
const cp = (v, what) => `<button class="mini" data-copy="${esc(v)}" data-what="${what} copied" aria-label="Copy">⧉</button>`;
const status = (t) => t.status === 'pending'
  ? '<span class="tag v-pending">pending</span>'
  : t.final ? '<span class="tag v-early">final</span>' : `<span class="tag v-late">${t.confirmations} / 7</span>`;
const txRows = (txs, me) => txs.length ? `<table class="t"><thead><tr><th>Payment</th><th>From</th><th>To</th><th class="r">Amount</th><th>Status</th><th>When</th></tr></thead><tbody>${txs.map((t) => `
  <tr><td><a class="mono" href="${link.tx(t.id)}">${short(t.id, 6)}</a></td>
  <td>${t.from === me ? '<span class="faint">this address</span>' : addr(t.from)}</td>
  <td>${t.to === me ? '<span class="faint">this address</span>' : addr(t.to)}</td>
  <td class="r mono">${me ? (t.to === me ? '+' : '−') : ''}${coins(t.amount)} ${SITE.coin}</td>
  <td>${status(t)}</td><td class="faint small">${ago(t.time)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No payments yet.</p>';

async function home() {
  const [s, { blocks }, { txs }] = await Promise.all([api('/api/status'), api('/api/blocks?limit=15'), api('/api/txs?limit=15')]);
  view.innerHTML = `
  <dl class="stats">
    <div class="stat"><dt>Height</dt><dd>${num(s.height)}</dd><span>Last block ${ago(s.tip_time)}</span></div>
    <div class="stat"><dt>Hashrate</dt><dd>${rate(s.hashrate)}</dd><span>Difficulty ${num(s.difficulty)}</span></div>
    <div class="stat"><dt>Payments, 24 h</dt><dd>${num(s.payments_24h)}</dd><span>${num(s.mempool)} waiting</span></div>
    <div class="stat"><dt>Holders</dt><dd>${num(s.holders)}</dd><span>${coins(s.supply, 0)} ${SITE.coin} out</span></div>
  </dl>
  <div class="grid g2 mt-24">
    <div class="card"><h2>Latest blocks</h2><table class="t"><thead><tr><th>Height</th><th>Hash</th><th>Pay</th><th>Miner</th><th>When</th></tr></thead><tbody>${blocks.map((b) => `
      <tr><td><a href="${link.block(b.height)}"><b>#${num(b.height)}</b></a></td><td class="mono small">${short(b.hash, 5)}</td><td>${b.payments}</td><td>${b.height ? addr(b.miner) : '<span class="faint">genesis</span>'}</td><td class="faint small">${ago(b.time)}</td></tr>`).join('')}</tbody></table></div>
    <div class="card"><h2>Latest payments</h2>${txs.length ? `<table class="t"><thead><tr><th>Payment</th><th class="r">Amount</th><th>Status</th><th>When</th></tr></thead><tbody>${txs.map((t) => `
      <tr><td><a class="mono" href="${link.tx(t.id)}">${short(t.id, 6)}</a></td><td class="r mono">${coins(t.amount)}</td><td>${status(t)}</td><td class="faint small">${ago(t.time)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No payments yet. <a href="/faucet">Ask the faucet</a> for the first one.</p>'}</div>
  </div>`;
}

async function block(id) {
  const b = await api(`/api/block/${encodeURIComponent(id)}`);
  view.innerHTML = `
  <div class="card card-glow">
    <div class="row"><h2 class="h3">Block #${num(b.height)}</h2><span class="tag ${b.confirmations >= 7 ? 'v-early' : 'v-late'}">${num(b.confirmations)} confirmation${b.confirmations === 1 ? '' : 's'}</span></div>
    ${kv([
      ['Hash', `<span class="mono break">${b.hash}</span> ${cp(b.hash, 'Hash')}`],
      ['Parent', b.height ? `<a class="mono break" href="${link.block(b.height - 1)}">${b.prev}</a>` : '–'],
      ['Next', b.next ? `<a class="mono break" href="${link.block(b.height + 1)}">${b.next}</a>` : '<span class="faint">not mined yet</span>'],
      ['Time', `${utc(b.time)} · ${ago(b.time)}`],
      ['Miner', b.height ? `${addr(b.miner)} earned ${coins(b.reward)} ${SITE.coin}` : 'genesis'],
      ['Difficulty', `${num(b.difficulty)} tries expected`],
      ['Nonce', `<span class="mono">${b.nonce}</span>`],
      ['Payment root', `<span class="mono break small">${b.tx_root}</span>`],
      ['Size', `${num(b.size)} bytes`],
    ])}
  </div>
  <div class="card mt-16"><h2>${b.txs.length} payment${b.txs.length === 1 ? '' : 's'}</h2>${txRows(b.txs.map((t) => ({ ...t, status: 'confirmed', confirmations: b.confirmations, final: b.confirmations >= 7, time: b.time })))}</div>`;
}

async function tx(id) {
  const t = await api(`/api/tx/${id}`);
  view.innerHTML = `
  <div class="card card-glow">
    <div class="row"><h2 class="h3">Payment</h2>${status(t)}</div>
    <p class="big-amt">${coins(t.amount, 8)} <small>${SITE.coin}</small></p>
    ${kv([
      ['Id', `<span class="mono break">${t.id}</span> ${cp(t.id, 'Payment id')}`],
      ['From', `<a class="mono break" href="${link.addr(t.from)}">${t.from}</a>`],
      ['To', `<a class="mono break" href="${link.addr(t.to)}">${t.to}</a>`],
      ['Fee', `${coins(t.fee, 8)} ${SITE.coin}`],
      ['Nonce', t.nonce],
      ['Block', t.height !== undefined ? `<a href="${link.block(t.height)}">#${num(t.height)}</a> · ${utc(t.time)}` : '<span class="faint">waiting for the next block</span>'],
      ['Size', `${num(t.size)} bytes${t.carries_keys ? ' · carries both public keys' : ''}`],
      ['Signatures', '<span class="tag v-early">ML-DSA-65 ✓</span> <span class="tag v-early">SLH-DSA ✓</span> <span class="faint small">checked by the node</span>'],
    ])}
    <p class="mt-16"><a class="btn btn-ghost" href="/proof?tx=${t.id}">Try to break this payment →</a></p>
  </div>`;
}

async function address(a) {
  const d = await api(`/api/address/${a}`);
  const mine = d.address === (JSON.parse(localStorage.getItem('qvlt_wallet') || 'null')?.address);
  view.innerHTML = `
  <div class="card card-glow">
    <div class="row"><h2 class="h3">Address${d.is_faucet ? ' · faucet' : ''}${mine ? ' · your wallet' : ''}</h2>${d.has_keys ? '<span class="tag v-early">keys on chain</span>' : '<span class="tag">no payment sent yet</span>'}</div>
    <p class="mono break mt-8">${d.address} ${cp(d.address, 'Address')}</p>
    <p class="big-amt">${coins(d.balance, 8)} <small>${SITE.coin}</small></p>
    ${kv([
      ['Pending in', `${coins(d.incoming_pending, 8)} ${SITE.coin}`],
      ['Payments', num(d.payments)],
      ['Blocks mined', num(d.blocks_mined)],
      ['Next nonce', d.next_nonce],
    ])}
  </div>
  <div class="card mt-16"><h2>Activity</h2>${txRows(d.txs, d.address)}</div>`;
}

async function route() {
  const b = params.get('block'), t = params.get('tx'), a = params.get('address');
  try {
    if (b) await block(b);
    else if (t) await tx(t);
    else if (a) await address(a.toLowerCase());
    else if (params.get('q')) { const r = await api(`/api/search?q=${encodeURIComponent(params.get('q').trim())}`); location.replace(r.type === 'block' ? link.block(r.id) : r.type === 'tx' ? link.tx(r.id) : link.addr(r.id)); }
    else await home();
  } catch (e) {
    view.innerHTML = `<div class="card"><h2>Not found</h2><p class="muted">${esc(e.message)}</p><p class="mt-16"><a class="btn btn-ghost" href="/explorer">Back to the explorer</a></p></div>`;
  }
}
$('#find').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = $('#q').value.trim();
  if (!q) return;
  try {
    const r = await api(`/api/search?q=${encodeURIComponent(q)}`);
    location.href = r.type === 'block' ? link.block(r.id) : r.type === 'tx' ? link.tx(r.id) : link.addr(r.id);
  } catch (err) { view.innerHTML = `<div class="card"><p class="muted">${esc(err.message)}</p></div>`; }
});
if (params.toString()) $('#q').value = [...params.values()][0];
route();
if (!params.toString()) setInterval(home, 15_000);
