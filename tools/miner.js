#!/usr/bin/env node
// Terminal miner: asks a node for work, runs scrypt on every core you give it, sends back blocks.
//   npm run miner -- --address 0x<64 hex> [--node http://127.0.0.1:8787] [--threads 4]
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { availableParallelism } from 'node:os';
import * as P from '../public/js/protocol.js';

if (!isMainThread) {
  // worker: try nonces start, start+stride, ... on the given header
  let job = null;
  parentPort.on('message', (m) => { job = m; });
  const loop = () => {
    if (!job) return setTimeout(loop, 50);
    const { header, target, start, stride, id } = job;
    const h = P.unhex(header), t = BigInt(target), view = new DataView(h.buffer);
    let n = BigInt(start), tries = 0;
    const until = Date.now() + 1000;
    while (Date.now() < until && job && job.id === id) {
      view.setBigUint64(P.HEADER - 8, n);
      if (P.toBig(P.powHash(h)) <= t) { parentPort.postMessage({ found: n.toString(), id, tries: tries + 1 }); job = null; break; }
      n += BigInt(stride); tries++;
    }
    if (job && job.id === id) job.start = n.toString();
    parentPort.postMessage({ tries, id });
    setImmediate(loop);
  };
  loop();
} else {
  const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
  const address = (arg('address', process.env.MINER_ADDRESS) || '').toLowerCase();
  const node = (arg('node', process.env.NODE_URL || 'http://127.0.0.1:8787')).replace(/\/$/, '');
  const threads = Math.max(1, Number(arg('threads', Math.max(1, availableParallelism() - 1))));
  if (!P.isAddress(address)) { console.error('usage: npm run miner -- --address 0x<64 hex> [--node URL] [--threads N]'); process.exit(2); }
  console.log(`mining to ${address.slice(0, 14)}… on ${node} with ${threads} thread(s)`);
  const workers = Array.from({ length: threads }, () => new Worker(new URL(import.meta.url)));
  let job = null, tries = 0, found = 0, last = Date.now();
  const fetchWork = async () => {
    try {
      const w = await fetch(`${node}/api/work?address=${address}`).then((r) => r.json());
      if (w.error) throw new Error(w.error);
      if (job?.job === w.job) return;
      job = w;
      const base = Math.floor(Math.random() * 2 ** 40);
      workers.forEach((wk, i) => wk.postMessage({ id: w.job, header: w.header, target: w.target, start: base + i, stride: threads }));
    } catch (e) { console.error('node unreachable:', e.message); }
  };
  workers.forEach((wk) => wk.on('message', async (m) => {
    tries += m.tries || 0;
    if (m.found && job && m.id === job.job) {
      const r = await fetch(`${node}/api/submit`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ job: job.job, nonce: m.found }) }).then((x) => x.json()).catch((e) => ({ accepted: false, reason: e.message }));
      if (r.accepted) console.log(`★ block ${r.height} found  ${r.hash.slice(0, 16)}…  (+10 QVLT)`), found++;
      else console.log(`  block not accepted: ${r.reason}`);
      job = null;
      fetchWork();
    }
  }));
  await fetchWork();
  setInterval(fetchWork, 5000);
  setInterval(() => {
    const s = (Date.now() - last) / 1000;
    console.log(`  ${Math.round(tries / s)} H/s  height ${job ? job.height : '?'}  blocks found ${found}`);
    tries = 0; last = Date.now();
  }, 15000);
}
