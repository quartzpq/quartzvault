// Quartz node: one process that keeps the chain, serves the website and the API, hands work
// to miners, runs the faucet and talks to other nodes over plain HTTP.
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync } from 'node:fs';
import { join, extname, normalize, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes, createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';
import { generateMnemonic, validateMnemonic, mnemonicToSeedSync } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { Chain } from './chain.js';
import { createAdmin } from './admin.js';
import * as P from '../public/js/protocol.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const CFG = {
  port: Number(env.PORT || 8787),
  host: env.HOST || '127.0.0.1',
  data: resolve(ROOT, env.DATA_DIR || 'data'),
  chainFile: resolve(ROOT, env.CHAIN_FILE || 'chain.json'),
  publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
  seeds: (env.SEEDS || '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  faucetAmount: P.parseAmount(env.FAUCET_AMOUNT || '2'),
  trustProxy: env.TRUST_PROXY === '1',
};
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// ---------- chain spec and faucet key ----------
const faucetKeyFile = join(CFG.data, 'faucet.key');
function setup() {
  if (existsSync(CFG.chainFile)) return JSON.parse(readFileSync(CFG.chainFile, 'utf8'));
  // first run on this machine: start a fresh development chain with a funded faucet
  const mnemonic = generateMnemonic(wordlist, 256);
  const { address } = P.keysFromSeed(mnemonicToSeedSync(mnemonic));
  const spec = { name: 'qvlt-testnet-1', time: Date.now(), alloc: [{ address, amount: (1_000_000n * P.UNIT).toString(), note: 'faucet' }], seeds: [] };
  writeFileSync(CFG.chainFile, JSON.stringify(spec, null, 2) + '\n');
  mkdirSync(CFG.data, { recursive: true });
  writeFileSync(faucetKeyFile, mnemonic + '\n', { mode: 0o600 });
  log(`created ${CFG.chainFile} with a faucet holding 1,000,000 QVLT (key in ${faucetKeyFile})`);
  return spec;
}

const spec = setup();
const chain = new Chain({ spec, dataDir: CFG.data, log });
chain.load();
// pending payments survive a restart
const mempoolFile = join(CFG.data, 'mempool.json');
if (existsSync(mempoolFile)) {
  let n = 0;
  try { for (const raw of JSON.parse(readFileSync(mempoolFile, 'utf8'))) if (chain.addTx(P.unhex(raw)).ok) n++; } catch {}
  if (n) log(`restored ${n} pending payment(s)`);
}
let saveTimer = null;
chain.onChange(() => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeFileSync(mempoolFile, JSON.stringify([...chain.mempool.values()].map((t) => P.hex(t.raw)))), 500);
});
const SEEDS = [...new Set([...CFG.seeds, ...(spec.seeds || [])])].filter((u) => u !== CFG.publicUrl);
log(`${spec.name} genesis ${chain.genesis.slice(0, 16)}… height ${chain.height}`);

// ---------- faucet ----------
const faucet = { enabled: false, address: null, worker: null, waiting: new Map(), seq: 0, gifts: [], queue: Promise.resolve() };
const giftsFile = join(CFG.data, 'faucet.json');
(function startFaucet() {
  let mnemonic = env.FAUCET_MNEMONIC || (existsSync(faucetKeyFile) ? readFileSync(faucetKeyFile, 'utf8').trim() : '');
  if (!mnemonic) return log('faucet off (no FAUCET_MNEMONIC or data/faucet.key)');
  if (!validateMnemonic(mnemonic, wordlist)) return log('faucet off: the faucet words are not a valid mnemonic');
  faucet.worker = new Worker(new URL('./signer.js', import.meta.url), { workerData: { mnemonic } });
  faucet.worker.on('message', (m) => {
    if (m.ready) { faucet.address = m.address; faucet.enabled = true; return log(`faucet ready at ${m.address.slice(0, 14)}…`); }
    const w = faucet.waiting.get(m.id);
    faucet.waiting.delete(m.id);
    if (w) m.error ? w.reject(new Error(m.error)) : w.resolve(m.raw);
  });
  faucet.worker.on('error', (e) => { faucet.enabled = false; log('faucet worker failed:', e.message); });
  if (existsSync(giftsFile)) faucet.gifts = JSON.parse(readFileSync(giftsFile, 'utf8'));
})();
function signWithFaucet(req) {
  return new Promise((resolve, reject) => {
    const id = ++faucet.seq;
    faucet.waiting.set(id, { resolve, reject });
    faucet.worker.postMessage({ id, chain: chain.info, ...req });
  });
}
async function gift(address, ip) {
  if (!faucet.enabled) throw new HttpError(503, 'The faucet is not running on this node');
  if (!P.isAddress(address)) throw new HttpError(400, 'That is not a Quartz address (0x and 64 characters)');
  if (address === faucet.address) throw new HttpError(400, 'That is the faucet itself');
  const day = Date.now() - 86_400_000;
  const recent = faucet.gifts.filter((g) => g.at > day);
  if (recent.some((g) => g.address === address)) throw new HttpError(429, 'This address already got coins today. Come back tomorrow.');
  if (recent.filter((g) => g.ip === ip).length >= 3) throw new HttpError(429, 'Too many requests from your network today');
  const job = faucet.queue.then(async () => {
    const acct = chain.account(faucet.address);
    const pending = chain.pendingFrom(faucet.address);
    const nonce = acct.nonce + BigInt(pending.length);
    const withKeys = !acct.mlPk && !pending.length;
    const fee = P.MIN_FEE * 10n;
    if (acct.balance - pending.reduce((n, t) => n + t.amount + t.fee, 0n) < CFG.faucetAmount + fee) throw new HttpError(503, 'The faucet is empty');
    const raw = await signWithFaucet({ to: address, amount: CFG.faucetAmount.toString(), fee: fee.toString(), nonce: nonce.toString(), withKeys });
    const r = chain.addTx(P.unhex(raw));
    if (!r.ok) throw new HttpError(500, 'The faucet payment was refused: ' + r.error);
    broadcastTx(raw);
    faucet.gifts.push({ address, ip, at: Date.now(), id: r.id, amount: CFG.faucetAmount.toString() });
    faucet.gifts = faucet.gifts.filter((g) => g.at > day);
    writeFileSync(giftsFile, JSON.stringify(faucet.gifts));
    return r.id;
  });
  faucet.queue = job.catch(() => {});
  return job;
}

// ---------- mining work ----------
const jobs = new Map(); // id -> { prefix, txs, target, height, prev, at }
function work(miner) {
  if (!P.isAddress(miner)) throw new HttpError(400, 'Mine to a Quartz address (0x and 64 characters)');
  const tip = chain.tip;
  for (const [id, j] of jobs) {
    if (j.prev !== tip.hash || Date.now() - j.at > 120_000) jobs.delete(id);
    else if (j.miner === miner && Date.now() - j.at < 15_000 && j.mempool === chain.mempool.size) return j.public;
  }
  const txs = chain.template();
  const time = Math.max(Date.now(), P.medianTimePast(chain.ancestors(tip.hash, 11)) + 1);
  const target = chain.nextTargetAfter(tip.hash);
  const header = P.encodeHeader({ height: tip.h.height + 1, prev: tip.hash, time, target, txRoot: P.merkleRoot(txs.map((t) => t.id)), miner, nonce: 0 });
  const id = randomBytes(8).toString('hex');
  const pub = { job: id, header: P.hex(header), target: '0x' + target.toString(16), height: tip.h.height + 1, prev: tip.hash, payments: txs.length,
    difficulty: P.difficultyOf(target), reward: (P.REWARD + txs.reduce((n, t) => n + t.fee, 0n)).toString() };
  jobs.set(id, { header, txs, prev: tip.hash, miner, at: Date.now(), mempool: chain.mempool.size, public: pub });
  if (jobs.size > 500) jobs.delete(jobs.keys().next().value);
  return pub;
}
function submit({ job, nonce }) {
  const j = jobs.get(String(job));
  if (!j) return { accepted: false, reason: 'unknown or expired job, ask for new work' };
  if (j.prev !== chain.tip.hash) return { accepted: false, reason: 'stale: someone found this block first' };
  let n;
  try { n = BigInt(nonce); } catch { throw new HttpError(400, 'nonce must be an integer'); }
  const header = j.header.slice();
  header.set(P.u64(n), P.HEADER - 8);
  const r = chain.addBlock(header, j.txs.map((t) => t.raw));
  if (r.status !== 'added') return { accepted: false, reason: r.reason || r.status };
  jobs.delete(String(job));
  log(`block ${chain.height} mined by ${j.miner.slice(0, 12)}… (${j.txs.length} payments)`);
  broadcastBlock(header, j.txs.map((t) => t.raw));
  return { accepted: true, hash: r.hash, height: P.decodeHeader(header).height };
}

// ---------- peers ----------
const peers = new Map(SEEDS.map((u) => [u, { url: u, ok: false, height: null, seen: 0 }]));
const post = (url, path, body) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
function broadcastBlock(header, raws) {
  for (const p of peers.values()) post(p.url, '/api/p2p/block', { header: P.hex(header), txs: raws.map((r) => P.hex(r)) }).catch(() => {});
}
function broadcastTx(rawHex) { for (const p of peers.values()) post(p.url, '/api/p2p/tx', { raw: rawHex }).catch(() => {}); }
async function syncWith(p) {
  const get = (path) => fetch(p.url + path, { signal: AbortSignal.timeout(20_000) }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const tip = await get('/api/tip');
  if (tip.genesis !== chain.genesis) { p.ok = false; p.error = 'different network'; return; }
  p.ok = true; p.height = tip.height; p.seen = Date.now(); p.error = null;
  if (BigInt(tip.work) <= chain.tip.work) return;
  let from = Math.max(1, chain.height - 10), rounds = 0;
  while (rounds++ < 200) {
    const { blocks } = await get(`/api/raw/blocks?from=${from}&limit=50`);
    if (!blocks.length) return;
    let connected = true;
    for (const b of blocks) {
      const r = chain.addBlock(P.unhex(b.header), b.txs.map((t) => P.unhex(t)));
      if (r.status === 'orphan') { connected = false; break; }
      if (r.status === 'invalid') { p.error = r.reason; return; }
    }
    if (!connected) { from = Math.max(1, from - 200); continue; }
    if (BigInt(tip.work) <= chain.tip.work) return;
    from = blocks[blocks.length - 1].height + 1;
  }
}
async function syncAll() {
  for (const p of peers.values()) await syncWith(p).catch((e) => { p.ok = false; p.error = String(e.message || e); });
}
// Always run: peers can also arrive later through /api/p2p/hello, and a node started without
// SEEDS must still pull blocks from them. Re-announce now and then so a restarted peer relearns us.
const hello = () => { if (CFG.publicUrl) for (const p of peers.values()) post(p.url, '/api/p2p/hello', { url: CFG.publicUrl }).catch(() => {}); };
setTimeout(async () => {
  hello();
  await syncAll();
  setInterval(syncAll, 15_000);
  setInterval(hello, 10 * 60_000);
}, 500);

// ---------- stats ----------
function status() {
  const tip = chain.tip, recent = chain.ancestors(tip.hash, P.RETARGET_WINDOW + 1).filter((h) => h.height > 0);
  let hashrate = 0;
  if (recent.length > 1) {
    const span = (recent[recent.length - 1].time - recent[0].time) / 1000;
    const work = recent.slice(1).reduce((n, h) => n + P.workOf(h.target), 0n);
    hashrate = span > 0 ? Number(work) / span : 0;
  }
  const day = Date.now() - 86_400_000;
  let tx24 = 0, blocks24 = 0;
  for (let i = chain.height; i > 0; i--) { const b = chain.at(i); if (b.h.time < day) break; tx24 += b.txs.length; blocks24++; }
  let holders = 0, supply = 0n;
  for (const a of chain.accounts.values()) { if (a.balance > 0n) holders++; supply += a.balance; }
  const next = chain.nextTargetAfter(tip.hash);
  return {
    network: spec.name, genesis: chain.genesis, height: chain.height, tip: tip.hash, tip_time: tip.h.time,
    difficulty: P.difficultyOf(next), hashrate: Math.round(hashrate), payments_24h: tx24, blocks_24h: blocks24,
    holders, supply: supply.toString(), mempool: chain.mempool.size, peers: [...peers.values()].filter((p) => p.ok).length,
    block_time_s: P.BLOCK_TIME_MS / 1000, reward: P.REWARD.toString(), final: P.FINAL,
  };
}
const blockSummary = (b) => ({ height: b.h.height, hash: b.hash, time: b.h.time, miner: b.h.miner, payments: b.txs.length, size: b.size,
  difficulty: P.difficultyOf(b.h.target), reward: (P.REWARD + b.txs.reduce((n, t) => n + t.fee, 0n)).toString() });
function txView(t, loc) {
  const out = P.txJson(t);
  if (loc) {
    const b = chain.blocks.get(loc.block);
    out.status = 'confirmed'; out.block = b.hash; out.height = b.h.height; out.time = b.h.time;
    out.confirmations = chain.height - b.h.height + 1; out.final = out.confirmations >= P.FINAL;
  } else { out.status = 'pending'; out.confirmations = 0; out.time = t.seen; }
  return out;
}
function findTx(id) {
  const loc = chain.txIndex.get(id);
  if (loc) return { t: chain.blocks.get(loc.block).txs[loc.i], loc };
  const t = chain.mempool.get(id);
  return t ? { t, loc: null } : null;
}
function blockBy(id) {
  if (/^\d+$/.test(id)) return chain.at(Number(id));
  const b = chain.blocks.get(String(id).replace(/^0x/, ''));
  return b && chain.isBest(b.hash) ? b : null;
}

// ---------- HTTP ----------
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const buckets = new Map();
function limit(ip, kind, perMin) {
  const k = kind + ip, now = Date.now();
  const b = buckets.get(k) || { n: 0, reset: now + 60_000 };
  if (now > b.reset) { b.n = 0; b.reset = now + 60_000; }
  if (++b.n > perMin) throw new HttpError(429, 'Slow down: too many requests');
  buckets.set(k, b);
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (now > b.reset) buckets.delete(k); }, 60_000);
const jsonText = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x), 2);
function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'no-store', ...headers });
  res.end(jsonText(body));
}
async function readJson(req, max) {
  let size = 0; const parts = [];
  for await (const c of req) { size += c.length; if (size > max) throw new HttpError(413, 'Body too large'); parts.push(c); }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); } catch { throw new HttpError(400, 'Body must be JSON'); }
}
const clientIp = (req) => (CFG.trustProxy && req.headers['x-forwarded-for']?.split(',')[0].trim()) || req.socket.remoteAddress || '?';
const admin = createAdmin({ dataDir: CFG.data, env, log, HttpError, send, readJson, clientIp });

async function api(req, res, url) {
  const p = url.pathname, m = req.method, q = url.searchParams;
  const ip = clientIp(req), ipHash = createHash('sha256').update('qvlt' + ip).digest('hex').slice(0, 16);
  if (m === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-allow-headers': 'content-type' }); return res.end(); }
  limit(ip, 'r', 600);
  if (p.startsWith('/api/admin/')) return await admin.handle(req, res, p);
  if (p === '/api/site') return send(res, 200, admin.publicSite());
  let seg;
  if (p === '/api' || p === '/api/') return send(res, 200, { endpoints: ['GET /api/site', 'GET /api/chain', 'GET /api/status', 'GET /api/blocks', 'GET /api/block/{height|hash}', 'GET /api/txs', 'GET /api/tx/{id}', 'GET /api/address/{address}', 'GET /api/keys/{address}', 'GET /api/search?q=', 'GET /api/mempool', 'GET /api/sample', 'POST /api/tx {raw}', 'GET /api/work?address=', 'POST /api/submit {job, nonce}', 'GET /api/faucet', 'POST /api/faucet {address}', 'GET /api/peers', 'GET /api/tip', 'GET /api/raw/blocks?from=&limit='] });
  if (p === '/api/chain') return send(res, 200, { ...chain.info, unit: P.UNIT.toString(), decimals: 8, symbol: 'QVLT', reward: P.REWARD.toString(), min_fee: P.MIN_FEE.toString(), block_time_s: P.BLOCK_TIME_MS / 1000, final: P.FINAL, scrypt: P.SCRYPT, signatures: ['ML-DSA-65', 'SLH-DSA-SHA2-128s'] });
  if (p === '/api/status') return send(res, 200, status());
  if (p === '/api/tip') return send(res, 200, { genesis: chain.genesis, height: chain.height, hash: chain.tip.hash, work: chain.tip.work.toString() });
  if (p === '/api/blocks') {
    const lim = Math.min(50, Math.max(1, Number(q.get('limit')) || 20));
    let top = q.has('before') ? Number(q.get('before')) - 1 : chain.height;
    top = Math.min(chain.height, top);
    const out = [];
    for (let i = top; i >= 0 && out.length < lim; i--) out.push(blockSummary(chain.at(i)));
    return send(res, 200, { blocks: out });
  }
  if ((seg = p.match(/^\/api\/block\/([0-9a-fx]+)$/i))) {
    const b = blockBy(seg[1]);
    if (!b) throw new HttpError(404, 'No block with that height or hash on the main chain');
    return send(res, 200, { ...blockSummary(b), prev: b.h.prev, next: chain.best[b.h.height + 1] || null, target: '0x' + b.h.target.toString(16),
      nonce: b.h.nonce.toString(), tx_root: b.h.txRoot, confirmations: chain.height - b.h.height + 1, txs: b.txs.map((t) => P.txJson(t)) });
  }
  if (p === '/api/txs') {
    const lim = Math.min(50, Math.max(1, Number(q.get('limit')) || 20));
    const out = [...chain.mempool.values()].sort((a, b) => b.seen - a.seen).slice(0, lim).map((t) => txView(t, null));
    for (let i = chain.height; i > 0 && out.length < lim; i--) {
      const b = chain.at(i);
      for (let j = b.txs.length - 1; j >= 0 && out.length < lim; j--) out.push(txView(b.txs[j], { block: b.hash, i: j }));
    }
    return send(res, 200, { txs: out });
  }
  if ((seg = p.match(/^\/api\/tx\/(?:0x)?([0-9a-f]{64})$/i))) {
    const f = findTx(seg[1].toLowerCase());
    if (!f) throw new HttpError(404, 'No payment with that id');
    const v = txView(f.t, f.loc);
    if (q.get('raw') === '1') v.raw = P.hex(f.t.raw);
    return send(res, 200, v);
  }
  if ((seg = p.match(/^\/api\/address\/(0x[0-9a-fA-F]{64})$/))) {
    const a = seg[1].toLowerCase(), acct = chain.account(a), pending = [...chain.mempool.values()].filter((t) => t.from === a || t.to === a);
    const out = pending.filter((t) => t.from === a);
    const ids = chain.addrTxs.get(a) || [];
    const lim = Math.min(100, Number(q.get('limit')) || 50);
    const txs = [...pending.sort((x, y) => y.seen - x.seen).map((t) => txView(t, null)), ...ids.slice(-lim).reverse().map((id) => { const f = findTx(id); return txView(f.t, f.loc); })].slice(0, lim);
    return send(res, 200, { address: a, balance: acct.balance.toString(), spendable: (acct.balance - out.reduce((n, t) => n + t.amount + t.fee, 0n)).toString(),
      incoming_pending: pending.filter((t) => t.to === a).reduce((n, t) => n + t.amount, 0n).toString(),
      nonce: acct.nonce.toString(), next_nonce: (acct.nonce + BigInt(out.length)).toString(), has_keys: !!acct.mlPk || out.some((t) => t.mlPk),
      blocks_mined: chain.mined.get(a) || 0, payments: ids.length + pending.length, txs, is_faucet: a === faucet.address });
  }
  if ((seg = p.match(/^\/api\/keys\/(0x[0-9a-fA-F]{64})$/))) {
    const a = chain.account(seg[1].toLowerCase());
    if (!a.mlPk) throw new HttpError(404, 'This address has not sent a payment yet, so its keys are not on the chain');
    return send(res, 200, { address: seg[1].toLowerCase(), ml_dsa_65: P.hex(a.mlPk), slh_dsa: P.hex(a.slhPk) });
  }
  if (p === '/api/search') {
    const s = (q.get('q') || '').trim().toLowerCase();
    if (/^\d+$/.test(s) && Number(s) <= chain.height) return send(res, 200, { type: 'block', id: s });
    if (/^0x[0-9a-f]{64}$/.test(s) && (chain.accounts.has(s) || chain.addrTxs.has(s) || s === faucet.address)) return send(res, 200, { type: 'address', id: s });
    const h = s.replace(/^0x/, '');
    if (/^[0-9a-f]{64}$/.test(h)) {
      if (findTx(h)) return send(res, 200, { type: 'tx', id: h });
      if (chain.blocks.has(h) && chain.isBest(h)) return send(res, 200, { type: 'block', id: h });
      if (s.startsWith('0x')) return send(res, 200, { type: 'address', id: s });
    }
    throw new HttpError(404, 'Nothing found. Try a block height, a block hash, a payment id or an address.');
  }
  if (p === '/api/mempool') return send(res, 200, { count: chain.mempool.size, txs: [...chain.mempool.values()].map((t) => txView(t, null)) });
  if (p === '/api/sample') {
    // a real payment that carries its keys, so a page can check both signatures on its own
    const found = [];
    for (let i = chain.height; i > 0 && found.length < 30; i--) for (const t of chain.at(i).txs) if (t.mlPk) found.push([t, chain.at(i)]);
    for (const t of chain.mempool.values()) if (t.mlPk) found.push([t, null]);
    if (!found.length) throw new HttpError(404, 'No payment on the chain carries its keys yet. Ask the faucet for coins first.');
    const [t, b] = found[Math.floor(Math.random() * found.length)];
    return send(res, 200, { id: t.id, raw: P.hex(t.raw), height: b ? b.h.height : null, network: chain.info });
  }
  if (p === '/api/tx' && m === 'POST') {
    limit(ip, 'w', 30);
    const { raw } = await readJson(req, 40_000);
    let bytes;
    try { bytes = P.unhex(raw || ''); } catch { throw new HttpError(400, 'raw must be hex'); }
    const r = chain.addTx(bytes);
    if (!r.ok) throw new HttpError(400, r.error);
    if (!r.known) broadcastTx(P.hex(bytes));
    return send(res, 202, { id: r.id, status: 'pending' });
  }
  if (p === '/api/work') { limit(ip, 'm', 120); return send(res, 200, work((q.get('address') || '').toLowerCase())); }
  if (p === '/api/submit' && m === 'POST') { limit(ip, 's', 120); return send(res, 200, submit(await readJson(req, 2_000))); }
  if (p === '/api/faucet' && m === 'POST') {
    limit(ip, 'f', 6);
    const { address } = await readJson(req, 2_000);
    const id = await gift(String(address || '').trim().toLowerCase(), ipHash);
    return send(res, 202, { id, amount: CFG.faucetAmount.toString(), status: 'pending' });
  }
  if (p === '/api/faucet') {
    const day = Date.now() - 86_400_000, a = faucet.address ? chain.account(faucet.address) : null;
    return send(res, 200, { enabled: faucet.enabled, address: faucet.address, balance: a ? a.balance.toString() : '0', amount: CFG.faucetAmount.toString(),
      gifts_24h: faucet.gifts.filter((g) => g.at > day).length, recent: faucet.gifts.slice(-10).reverse().map(({ ip, ...g }) => g) });
  }
  if (p === '/api/peers') return send(res, 200, { self: CFG.publicUrl || null, peers: [...peers.values()] });
  if (p === '/api/raw/blocks') {
    const from = Math.max(1, Number(q.get('from')) || 1), lim = Math.min(100, Math.max(1, Number(q.get('limit')) || 50));
    const out = [];
    for (let i = from; i <= chain.height && out.length < lim; i++) { const b = chain.at(i); out.push({ height: i, header: P.hex(b.header), txs: b.txs.map((t) => P.hex(t.raw)) }); }
    return send(res, 200, { blocks: out });
  }
  if (p === '/api/p2p/block' && m === 'POST') {
    limit(ip, 'p', 240);
    const { header, txs } = await readJson(req, 4_000_000);
    const r = chain.addBlock(P.unhex(header), (txs || []).map((t) => P.unhex(t)));
    if (r.status === 'added') broadcastBlock(P.unhex(header), (txs || []).map((t) => P.unhex(t)));
    if (r.status === 'orphan') syncAll();
    return send(res, 200, r);
  }
  if (p === '/api/p2p/tx' && m === 'POST') {
    limit(ip, 'p', 240);
    const { raw } = await readJson(req, 40_000);
    const r = chain.addTx(P.unhex(raw));
    if (r.ok && !r.known) broadcastTx(raw);
    return send(res, 200, r);
  }
  if (p === '/api/p2p/hello' && m === 'POST') {
    limit(ip, 'h', 10);
    const { url: peer } = await readJson(req, 2_000);
    const u = String(peer || '').replace(/\/$/, '');
    if (!/^https?:\/\/[^/\s]+$/.test(u) || u === CFG.publicUrl) throw new HttpError(400, 'bad peer url');
    if (peers.size >= 64 || peers.has(u)) return send(res, 200, { ok: true });
    const t = await fetch(u + '/api/tip', { signal: AbortSignal.timeout(8_000) }).then((r) => r.json()).catch(() => null);
    if (t?.genesis !== chain.genesis) throw new HttpError(400, 'that node is not on this network');
    peers.set(u, { url: u, ok: true, height: t.height, seen: Date.now() });
    log(`new peer ${u}`);
    return send(res, 200, { ok: true });
  }
  throw new HttpError(404, 'Unknown endpoint. See /api');
}

// ---------- static site ----------
const PUB = join(ROOT, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.woff2': 'font/woff2' };
const VENDOR = ['@noble/hashes', '@noble/post-quantum', '@noble/curves', '@scure/bip39', '@scure/base'];
// Bare imports become /vendor/ paths, so modules and module workers load in any browser without a bundler.
const rewrite = (src) => src
  .replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])@scure\/bip39\2/g, '$1$2/vendor/@scure/bip39/index.js$2')
  .replace(/(\bfrom\s*|\bimport\s*\(?\s*)(['"])(@noble|@scure)\//g, '$1$2/vendor/$3/');
const cache = new Map();
function serveFile(res, file, status = 200) {
  const type = TYPES[extname(file)] || 'application/octet-stream';
  let body = cache.get(file);
  if (!body || env.NODE_ENV !== 'production') {
    body = readFileSync(file);
    if (type.startsWith('text/javascript')) body = Buffer.from(rewrite(body.toString('utf8')));
    // link previews (X, Telegram) need absolute image URLs
    if (type.startsWith('text/html') && CFG.publicUrl) body = Buffer.from(body.toString('utf8').replace(/content="\/img\/og\.png"/g, `content="${CFG.publicUrl}/img/og.png"`));
    cache.set(file, body);
  }
  res.writeHead(status, { 'content-type': type, 'cache-control': file.includes('/vendor/') || file.includes('node_modules') ? 'public, max-age=86400' : 'no-cache',
    'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin' });
  res.end(body);
}
function resolveVendor(rest) {
  const pkg = VENDOR.find((v) => rest.startsWith(v + '/'));
  if (!pkg) return null;
  // bip39 keeps its own copy of @noble/hashes; the top-level copy is API-compatible
  const f = normalize(join(ROOT, 'node_modules', rest));
  return f.startsWith(join(ROOT, 'node_modules')) && extname(f) === '.js' && existsSync(f) ? f : null;
}
function staticFile(req, res, url) {
  let p;
  try { p = decodeURIComponent(url.pathname); } catch { throw new HttpError(400, 'Bad URL'); }
  if (p.startsWith('/vendor/')) {
    const f = resolveVendor(p.slice(8));
    return f ? serveFile(res, f) : serveFile(res, join(PUB, '404.html'), 404);
  }
  if (p.endsWith('/')) p += 'index';
  const candidates = [p, p + '.html', p.replace(/\/index$/, '') + '.html'];
  for (const c of candidates) {
    const f = normalize(join(PUB, c));
    if (!f.startsWith(PUB)) break;
    if (existsSync(f) && statSync(f).isFile()) return serveFile(res, f);
  }
  return serveFile(res, join(PUB, '404.html'), 404);
}

const server = createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url.replace(/^\/+/, '/'), 'http://x'); } catch { res.writeHead(400); return res.end('Bad request'); }
  try {
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');
    return staticFile(req, res, url);
  } catch (e) {
    if (!(e instanceof HttpError)) log('error', req.method, url.pathname, e.stack || e);
    if (!res.headersSent) send(res, e.status || 500, { error: e instanceof HttpError ? e.message : 'Internal error' });
  }
});
process.on('uncaughtException', (e) => log('uncaught', e.stack || e));
process.on('unhandledRejection', (e) => log('unhandled', e?.stack || e));
server.listen(CFG.port, CFG.host, () => log(`listening on http://${CFG.host}:${CFG.port}`));
