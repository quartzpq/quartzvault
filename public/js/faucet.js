import { api, $, $$, num, short, ago, coins, link, myAddress, toast } from './core.js';

const me = myAddress();
if (me) $('#fa').value = me;
const set = (k, v) => $$(`[data-k="${k}"]`).forEach((el) => (el.textContent = v));
let tipTime = 0;

async function stats() {
  const [f, s] = await Promise.all([api('/api/faucet'), api('/api/status')]);
  tipTime = s.tip_time;
  set('balance', coins(f.balance, 0));
  set('gifts', num(f.gifts_24h));
  set('addr', f.address ? short(f.address, innerWidth < 560 ? 4 : 6) : 'off');
  if (f.address) $('#faddr').href = link.addr(f.address);
  if (!f.enabled) { $('#fbtn').disabled = true; $('#fbtn').textContent = 'The faucet is off on this node'; }
  $('#gifts').innerHTML = f.recent.length ? `<table class="t"><tbody>${f.recent.map((g) => `
    <tr><td><a class="mono" href="${link.addr(g.address)}">${short(g.address, 6)}</a></td><td class="mono r">${coins(g.amount)} QVLT</td><td><a class="small" href="${link.tx(g.id)}">payment</a></td><td class="faint small">${ago(g.at)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No gifts yet today.</p>';
}
setInterval(() => {
  if (!tipTime) return;
  const left = Math.max(0, 30 - Math.floor((Date.now() - tipTime) / 1000));
  set('next', left ? `~${left} s` : 'soon');
}, 1000);
stats().catch(() => set('balance', 'offline'));
setInterval(() => stats().catch(() => {}), 15_000);

$('#ff').addEventListener('submit', async (e) => {
  e.preventDefault();
  const address = $('#fa').value.trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(address)) return toast('A Quartz address is 0x and 64 characters');
  const btn = $('#fbtn');
  btn.disabled = true;
  btn.textContent = 'Signing with ML-DSA and SLH-DSA…';
  try {
    const r = await api('/api/faucet', { method: 'POST', body: { address } });
    $('#ff').hidden = true;
    $('#fdone').hidden = false;
    $('#fwhat').textContent = `${coins(r.amount)} QVLT to ${short(address, 6)}`;
    $('#ftx').href = link.tx(r.id);
    const poll = setInterval(async () => {
      const t = await api(`/api/tx/${r.id}`).catch(() => null);
      if (!t || t.status === 'pending') return;
      $('#fstate').textContent = t.final ? 'Final. The coins are yours to send.' : `In block #${num(t.height)} · ${t.confirmations} of 7 confirmations`;
      if (t.final) clearInterval(poll);
    }, 5000);
    stats();
  } catch (err) {
    toast(err.message);
    btn.disabled = false;
    btn.textContent = 'Send me 2 QVLT';
  }
});
