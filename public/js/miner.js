import { api, $, num, short, ago, rate, link, myAddress, toast } from './core.js';

const MAXT = Math.max(1, (navigator.hardwareConcurrency || 2));
let threads = Math.max(1, Math.min(4, MAXT - 1));
let workers = [], job = null, mining = false, started = 0, tries = 0, windowTries = 0, windowAt = 0, found = 0, hashrate = 0, netRate = 0;
const mined = JSON.parse(localStorage.getItem('qvlt_mined') || '[]');

const addrIn = $('#ma');
addrIn.value = localStorage.getItem('qvlt_miner_addr') || myAddress() || '';
$('#tcount').textContent = threads;
$('#tminus').onclick = () => setThreads(threads - 1);
$('#tplus').onclick = () => setThreads(threads + 1);
function setThreads(n) {
  threads = Math.max(1, Math.min(MAXT, n));
  $('#tcount').textContent = threads;
  if (mining) { stopWorkers(); startWorkers(); dispatch(); }
}

function startWorkers() {
  workers = Array.from({ length: threads }, () => {
    const w = new Worker('/js/mine-worker.js', { type: 'module' });
    w.onmessage = onResult;
    return w;
  });
}
function stopWorkers() { workers.forEach((w) => w.terminate()); workers = []; }
function dispatch() {
  if (!job) return;
  const base = Math.floor(Math.random() * 2 ** 40);
  workers.forEach((w, i) => w.postMessage({ id: job.job, header: job.header, target: job.target, start: base + i, stride: workers.length }));
}

async function getWork() {
  try {
    const w = await api(`/api/work?address=${addrIn.value.trim().toLowerCase()}`);
    if (job && job.job === w.job) return;
    job = w;
    $('#mheight').textContent = '#' + num(w.height);
    $('#mdiff').textContent = num(w.difficulty);
    dispatch();
  } catch (e) { $('#mstate').textContent = 'Node unreachable'; }
}

async function onResult({ data }) {
  tries += data.tries; windowTries += data.tries;
  if (!data.found || !job || data.id !== job.job) return;
  const sent = job;
  job = null;
  workers.forEach((w) => w.postMessage({ stop: true }));
  try {
    const r = await api('/api/submit', { method: 'POST', body: { job: sent.job, nonce: data.found } });
    if (r.accepted) {
      found++;
      mined.unshift({ height: r.height, hash: r.hash, at: Date.now(), reward: sent.reward });
      localStorage.setItem('qvlt_mined', JSON.stringify(mined.slice(0, 50)));
      toast(`You found block #${num(r.height)}!`);
      drawList();
    } else toast(`Block not accepted: ${r.reason}`);
  } catch (e) { toast(e.message); }
  getWork();
}

function drawList() {
  if (!mined.length) return;
  $('#mlist').innerHTML = `<table class="t"><tbody>${mined.slice(0, 12).map((b) => `
    <tr><td><a href="${link.block(b.height)}"><b>#${num(b.height)}</b></a></td><td class="mono small">${short(b.hash, 6)}</td><td class="mono r">+${(Number(b.reward) / 1e8).toLocaleString('en-US')} QVLT</td><td class="faint small">${ago(b.at)}</td></tr>`).join('')}</tbody></table>`;
}
drawList();

let poll, clock;
async function start() {
  const a = addrIn.value.trim().toLowerCase();
  if (!/^0x[0-9a-f]{64}$/.test(a)) return toast('Mine to a Quartz address: 0x and 64 characters');
  localStorage.setItem('qvlt_miner_addr', a);
  mining = true; started = Date.now(); windowAt = Date.now(); windowTries = 0;
  $('#mbtn').textContent = 'Stop mining';
  $('#mstate').textContent = 'Mining';
  $('#mstate').className = 'tag v-early';
  addrIn.disabled = true;
  startWorkers();
  await getWork();
  poll = setInterval(getWork, 8000);
  clock = setInterval(tick, 1000);
}
function stop() {
  mining = false;
  stopWorkers(); job = null;
  clearInterval(poll); clearInterval(clock);
  $('#mbtn').textContent = 'Start mining';
  $('#mstate').textContent = 'Not mining';
  $('#mstate').className = 'tag';
  $('#mrate').textContent = '0 H/s';
  addrIn.disabled = false;
}
async function tick() {
  const s = Math.floor((Date.now() - started) / 1000);
  $('#mclock').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  const dt = (Date.now() - windowAt) / 1000;
  if (dt >= 3) { hashrate = windowTries / dt; windowTries = 0; windowAt = Date.now(); }
  $('#mrate').textContent = rate(hashrate);
  $('#mtries').textContent = num(tries);
  $('#mfound').textContent = num(found);
  if (job && hashrate) {
    const secs = job.difficulty / hashrate;
    $('#meta').textContent = secs < 90 ? `${Math.round(secs)} s` : secs < 5400 ? `${Math.round(secs / 60)} min` : `${(secs / 3600).toFixed(1)} h`;
  }
  if (s % 10 === 0) { const st = await api('/api/status').catch(() => null); if (st) netRate = st.hashrate; }
  if (netRate && hashrate) $('#mshare').textContent = `${Math.min(100, (100 * hashrate) / Math.max(netRate, hashrate)).toFixed(1)}%`;
}
$('#mbtn').onclick = () => (mining ? stop() : start());
document.addEventListener('visibilitychange', () => { if (document.hidden && mining && !$('#bg').checked) stop(); });
