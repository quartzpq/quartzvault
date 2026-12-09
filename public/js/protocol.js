// Quartz chain protocol. One file, used by the node (Node.js) and by every page (browser),
// so a payment is encoded, signed and checked by exactly the same code everywhere.

import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { scrypt } from '@noble/hashes/scrypt.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';

// ---------- constants ----------
export const UNIT = 100_000_000n;            // 1 QVLT = 10^8 base units
export const REWARD = 10n * UNIT;            // paid to the miner of each block, plus fees
export const MIN_FEE = 1_000n;               // 0.00001 QVLT
export const BLOCK_TIME_MS = 30_000;         // target time between blocks
export const RETARGET_WINDOW = 20;           // blocks used to steer difficulty
export const FINAL = 7;                      // confirmations that make a payment final
export const MAX_BLOCK_TXS = 150;
export const MAX_FUTURE_MS = 2 * 60_000;     // a block may be at most 2 minutes ahead of the clock
export const SCRYPT = { N: 1024, r: 1, p: 1, dkLen: 32 };
export const ML_PK = 1952, SLH_PK = 32, ML_SIG = 3309, SLH_SIG = 7856;
export const TX_BODY = 89;                   // version + from + to + amount + fee + nonce
export const HEADER = 153;                   // see encodeHeader
const TWO256 = 1n << 256n;
export const POW_LIMIT = TWO256 / 2_000n - 1n; // the easiest target any block may use
export const INITIAL_TARGET = TWO256 / 60_000n; // about 20 s for one 3,000 H/s miner

// ---------- bytes ----------
const enc = new TextEncoder();
export const utf8 = (s) => enc.encode(s);
export function hex(b) { let s = ''; for (const x of b) s += x.toString(16).padStart(2, '0'); return s; }
export function unhex(h) {
  h = String(h).replace(/^0x/i, '');
  if (h.length % 2 || /[^0-9a-f]/i.test(h)) throw new Error('bad hex');
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(i * 2, i * 2 + 2), 16);
  return out;
}
export function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
export function u64(n) { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(n)); return b; }
export const readU64 = (b, o) => new DataView(b.buffer, b.byteOffset).getBigUint64(o);
export const toBig = (b) => (b.length ? BigInt('0x' + hex(b)) : 0n);
export function fromBig(n, len = 32) { return unhex(n.toString(16).padStart(len * 2, '0')); }
export const equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
export const H = (...p) => sha256(concat(...p));
export const ZERO32 = new Uint8Array(32);

// ---------- amounts ----------
export function fmt(units, digits = 8) {
  const n = BigInt(units), neg = n < 0n, a = neg ? -n : n;
  const whole = a / UNIT, frac = (a % UNIT).toString().padStart(8, '0').slice(0, digits).replace(/0+$/, '');
  return (neg ? '-' : '') + whole.toLocaleString('en-US') + (frac ? '.' + frac : '');
}
export function parseAmount(s) {
  const m = String(s).trim().match(/^(\d+)(?:\.(\d{1,8}))?$/);
  if (!m) throw new Error('Amount must be a number with at most 8 decimals');
  return BigInt(m[1]) * UNIT + BigInt((m[2] || '').padEnd(8, '0'));
}

// ---------- keys and addresses ----------
// A wallet is 24 words. Both keys are derived from their seed with separate labels.
export function keysFromSeed(seed64) {
  const ml = ml_dsa65.keygen(H(utf8('qvlt/ml-dsa-65'), seed64));
  const slh = slh_dsa_sha2_128s.keygen(sha512(concat(utf8('qvlt/slh-dsa-sha2-128s'), seed64)).slice(0, 48));
  return { ml, slh, address: addressOf(ml.publicKey, slh.publicKey) };
}
export const addressOf = (mlPk, slhPk) => '0x' + hex(H(utf8('QVLT-ADDR1'), mlPk, slhPk));
export const isAddress = (a) => typeof a === 'string' && /^0x[0-9a-f]{64}$/.test(a);

// ---------- payments ----------
// body:  version(1) from(32) to(32) amount(8) fee(8) nonce(8)
// raw:   body | flags(1) | [ml_pk(1952) slh_pk(32) if flags&1] | ml_sig(3309) | slh_sig(7856)
export function encodeBody({ from, to, amount, fee, nonce }) {
  return concat(new Uint8Array([1]), unhex(from), unhex(to), u64(amount), u64(fee), u64(nonce));
}
// Both signatures cover the same bytes: a label, the network's name, its genesis id and the body.
// A payment signed for one network cannot be replayed on another.
export function signingMessage(chain, body) {
  return concat(utf8('QVLT-TX1\n'), utf8(chain.name), new Uint8Array([0]), unhex(chain.genesis), body);
}
export function signTx(chain, keys, { to, amount, fee, nonce, withKeys }) {
  const body = encodeBody({ from: keys.address, to, amount, fee, nonce });
  const msg = signingMessage(chain, body);
  const mlSig = ml_dsa65.sign(msg, keys.ml.secretKey);
  const slhSig = slh_dsa_sha2_128s.sign(msg, keys.slh.secretKey);
  const pk = withKeys ? concat(keys.ml.publicKey, keys.slh.publicKey) : new Uint8Array(0);
  return concat(body, new Uint8Array([withKeys ? 1 : 0]), pk, mlSig, slhSig);
}
export function decodeTx(raw) {
  if (typeof raw === 'string') raw = unhex(raw);
  const withKeys = raw[TX_BODY] === 1;
  const want = TX_BODY + 1 + (withKeys ? ML_PK + SLH_PK : 0) + ML_SIG + SLH_SIG;
  if (raw.length !== want || raw[0] !== 1 || raw[TX_BODY] > 1) throw new Error('malformed payment');
  let o = TX_BODY + 1;
  const take = (n) => raw.subarray(o, (o += n));
  const mlPk = withKeys ? take(ML_PK) : null, slhPk = withKeys ? take(SLH_PK) : null;
  return {
    raw, id: hex(sha256(raw)), size: raw.length,
    body: raw.subarray(0, TX_BODY),
    from: '0x' + hex(raw.subarray(1, 33)), to: '0x' + hex(raw.subarray(33, 65)),
    amount: readU64(raw, 65), fee: readU64(raw, 73), nonce: readU64(raw, 81),
    mlPk, slhPk, mlSig: take(ML_SIG), slhSig: take(SLH_SIG),
  };
}
// Checks both signatures. Returns { ml, slh } so a page can show which lock held.
export function verifySigs(chain, tx, mlPk, slhPk) {
  const msg = signingMessage(chain, tx.body);
  let ml = false, slh = false;
  try { ml = ml_dsa65.verify(tx.mlSig, msg, mlPk); } catch {}
  try { slh = slh_dsa_sha2_128s.verify(tx.slhSig, msg, slhPk); } catch {}
  return { ml, slh };
}
export const txJson = (t) => ({
  id: t.id, from: t.from, to: t.to, amount: t.amount.toString(), fee: t.fee.toString(), nonce: t.nonce.toString(),
  size: t.size, carries_keys: !!t.mlPk,
});

// ---------- blocks ----------
// header: version(1) height(8) prev(32) time(8) target(32) tx_root(32) miner(32) nonce(8) = 153 bytes
export function encodeHeader(h) {
  return concat(new Uint8Array([1]), u64(h.height), unhex(h.prev), u64(h.time), fromBig(BigInt(h.target)),
    unhex(h.txRoot), unhex(h.miner), u64(h.nonce));
}
export function decodeHeader(b) {
  if (typeof b === 'string') b = unhex(b);
  if (b.length !== HEADER || b[0] !== 1) throw new Error('malformed header');
  return {
    height: Number(readU64(b, 1)), prev: hex(b.subarray(9, 41)), time: Number(readU64(b, 41)),
    target: toBig(b.subarray(49, 81)), txRoot: hex(b.subarray(81, 113)), miner: '0x' + hex(b.subarray(113, 145)),
    nonce: readU64(b, 145),
  };
}
export const blockHash = (header) => hex(sha256(sha256(header)));
// Proof of work: scrypt of the header must not exceed the target.
export const powHash = (header) => scrypt(header, header, SCRYPT);
export const meetsTarget = (header, target) => toBig(powHash(header)) <= target;
export const workOf = (target) => TWO256 / (BigInt(target) + 1n);
export const difficultyOf = (target) => Number(workOf(target)); // expected tries per block

// Merkle root over payment ids: leaf sha256(0x00 || id), node sha256(0x01 || l || r), odd carried up.
export function merkleRoot(ids) {
  if (!ids.length) return hex(ZERO32);
  let level = ids.map((id) => H(new Uint8Array([0]), unhex(id)));
  while (level.length > 1) {
    const next = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? H(new Uint8Array([1]), level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return hex(level[0]);
}

// ---------- genesis ----------
export function genesisHeader(spec) {
  const alloc = spec.alloc.map((a) => concat(unhex(a.address), u64(BigInt(a.amount))));
  return encodeHeader({ height: 0, prev: hex(ZERO32), time: spec.time, target: spec.target ? BigInt(spec.target) : INITIAL_TARGET,
    txRoot: hex(H(utf8('QVLT-GENESIS1\n' + spec.name + '\n'), ...alloc)), miner: '0x' + hex(ZERO32), nonce: 0 });
}

// Difficulty: steer the average block time back to BLOCK_TIME_MS. The next target is the average
// target of the last RETARGET_WINDOW blocks scaled by how long they took, and it may move at most
// 1.5x up or down from the parent's target in one block, so a burst of luck can't run away.
// `chain` is an array of decoded headers ending at the parent of the block being made.
export function nextTarget(chain) {
  const last = chain[chain.length - 1];
  const win = chain.filter((h) => h.height > 0).slice(-(RETARGET_WINDOW + 1)); // never measure from genesis
  if (win.length < 3) return BigInt(last.target);
  const blocks = win.length - 1;
  const want = BigInt(blocks * BLOCK_TIME_MS);
  let span = BigInt(Math.max(1, win[win.length - 1].time - win[0].time));
  if (span < want / 2n) span = want / 2n;
  if (span > want * 2n) span = want * 2n;
  const avg = win.slice(1).reduce((n, h) => n + BigInt(h.target), 0n) / BigInt(blocks);
  let t = (avg * span) / want;
  const lt = BigInt(last.target), lo = (lt * 2n) / 3n, hi = (lt * 3n) / 2n;
  if (t < lo) t = lo;
  if (t > hi) t = hi;
  if (t > POW_LIMIT) t = POW_LIMIT;
  if (t < 1n) t = 1n;
  return t;
}
export function medianTimePast(chain, n = 11) {
  const ts = chain.slice(-n).map((h) => h.time).sort((a, b) => a - b);
  return ts[Math.floor(ts.length / 2)];
}
