// The ledger: blocks, fork choice, account state, mempool and the indexes the explorer reads.
import { appendFileSync, existsSync, readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import * as P from '../public/js/protocol.js';

const MEMPOOL_MAX = 2000, PER_SENDER = 25, ORPHANS_MAX = 200;

export class Chain {
  constructor({ spec, dataDir, log = () => {} }) {
    this.spec = spec;
    this.log = log;
    this.dataDir = dataDir;
    mkdirSync(dataDir, { recursive: true });
    this.file = join(dataDir, 'blocks.jsonl');
    const g = P.genesisHeader(spec);
    this.genesis = P.blockHash(g);
    this.info = { name: spec.name, genesis: this.genesis };
    this.blocks = new Map();   // hash -> { hash, header, h, txs: decoded[], work, size }
    this.orphans = new Map();  // prev hash -> [{header, txs}]
    this.verified = new Set(); // payment ids whose two signatures have been checked
    this.mempool = new Map();  // id -> decoded tx (+ seen)
    this.blocks.set(this.genesis, { hash: this.genesis, header: g, h: P.decodeHeader(g), txs: [], work: 0n, size: g.length });
    this.listeners = new Set();
    this.rebuild([this.genesis]);
  }

  // ---------- startup ----------
  load() {
    if (!existsSync(this.file)) return 0;
    let n = 0, bad = 0;
    const lines = readFileSync(this.file, 'utf8').split('\n').filter(Boolean);
    for (const line of lines) {
      try {
        const { h, t } = JSON.parse(line);
        const r = this.addBlock(P.unhex(h), t.map((x) => P.unhex(x)), { trusted: true, persist: false, quiet: true });
        if (r.status === 'added') n++; else if (r.status === 'invalid') bad++;
      } catch { bad++; }
    }
    this.revalidateMempool();
    this.log(`loaded ${n} blocks${bad ? `, skipped ${bad}` : ''}; height ${this.height}`);
    return n;
  }

  // ---------- reads ----------
  get tip() { return this.blocks.get(this.best[this.best.length - 1]); }
  get height() { return this.best.length - 1; }
  at(height) { const h = this.best[height]; return h ? this.blocks.get(h) : null; }
  isBest(hash) { const b = this.blocks.get(hash); return !!b && this.best[b.h.height] === hash; }
  account(addr) { return this.accounts.get(addr) || { balance: 0n, nonce: 0n, mlPk: null, slhPk: null }; }
  ancestors(hash, n) {
    const out = [];
    let b = this.blocks.get(hash);
    while (b && out.length < n) { out.push(b.h); b = b.h.height ? this.blocks.get(b.h.prev) : null; }
    return out.reverse();
  }
  nextTargetAfter(hash) { return P.nextTarget(this.ancestors(hash, P.RETARGET_WINDOW + 2)); }
  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  // ---------- blocks ----------
  addBlock(header, rawTxs, { trusted = false, persist = true, quiet = false } = {}) {
    let h;
    try { h = P.decodeHeader(header); } catch { return { status: 'invalid', reason: 'malformed header' }; }
    const hash = P.blockHash(header);
    if (this.blocks.has(hash)) return { status: 'known', hash };
    const parent = this.blocks.get(h.prev);
    if (!parent) {
      if (this.orphans.size < ORPHANS_MAX) {
        const list = this.orphans.get(h.prev) || [];
        list.push({ header, rawTxs });
        this.orphans.set(h.prev, list);
      }
      return { status: 'orphan', hash, need: h.prev };
    }
    let txs;
    try {
      if (h.height !== parent.h.height + 1) throw new Error('wrong height');
      if (h.target !== this.nextTargetAfter(parent.hash)) throw new Error('wrong difficulty');
      if (h.time <= P.medianTimePast(this.ancestors(parent.hash, 11))) throw new Error('timestamp too early');
      if (!trusted && h.time > Date.now() + P.MAX_FUTURE_MS) throw new Error('timestamp in the future');
      if (!P.isAddress(h.miner)) throw new Error('bad miner address');
      if (rawTxs.length > P.MAX_BLOCK_TXS) throw new Error('too many payments');
      if (!P.meetsTarget(header, h.target)) throw new Error('not enough work');
      txs = rawTxs.map((r) => P.decodeTx(r));
      if (new Set(txs.map((t) => t.id)).size !== txs.length) throw new Error('duplicate payment');
      if (P.merkleRoot(txs.map((t) => t.id)) !== h.txRoot) throw new Error('payment root mismatch');
      // state check against the parent's state
      const base = parent.hash === this.tip.hash ? this.accounts : this.stateAt(parent.hash);
      const view = overlay(base);
      for (const t of txs) this.applyTx(view, t, { trusted });
      reward(view, h.miner, txs);
    } catch (e) {
      if (!quiet) this.log(`rejected block ${h.height} ${hash.slice(0, 12)}: ${e.message}`);
      return { status: 'invalid', reason: e.message };
    }
    const size = header.length + txs.reduce((n, t) => n + t.size, 0);
    const block = { hash, header, h, txs, work: parent.work + P.workOf(h.target), size };
    this.blocks.set(hash, block);
    if (persist) appendFileSync(this.file, JSON.stringify({ h: P.hex(header), t: txs.map((t) => P.hex(t.raw)) }) + '\n');

    let tipChanged = false;
    if (block.work > this.tip.work) {
      if (h.prev === this.tip.hash) this.extend(block);
      else {
        const path = [];
        for (let b = block; b; b = b.h.height ? this.blocks.get(b.h.prev) : null) path.push(b.hash);
        if (!quiet) this.log(`reorg to ${h.height} ${hash.slice(0, 12)}`);
        const keep = new Set(path);
        const undone = this.best.filter((x) => !keep.has(x)).flatMap((x) => this.blocks.get(x).txs);
        this.rebuild(path.reverse());
        // payments from blocks that left the main chain go back to the mempool if still valid
        for (const t of undone) if (!this.txIndex.has(t.id)) { t.seen = Date.now(); this.mempool.set(t.id, t); }
        if (quiet) this.revalidateMempool();
      }
      tipChanged = true;
    }
    if (tipChanged && !quiet) this.revalidateMempool();
    // children that were waiting for this block
    const waiting = this.orphans.get(hash);
    if (waiting) {
      this.orphans.delete(hash);
      for (const o of waiting) this.addBlock(o.header, o.rawTxs, { trusted, persist, quiet });
    }
    if (tipChanged && !quiet) for (const fn of this.listeners) fn('tip', block);
    return { status: 'added', hash, tip: tipChanged };
  }

  applyTx(view, t, { trusted = false } = {}) {
    if (!P.isAddress(t.to)) throw new Error('bad recipient');
    if (t.amount <= 0n) throw new Error('amount must be positive');
    if (t.fee < P.MIN_FEE) throw new Error('fee below minimum');
    const a = view.get(t.from);
    let mlPk = a.mlPk, slhPk = a.slhPk;
    if (t.mlPk) {
      if (P.addressOf(t.mlPk, t.slhPk) !== t.from) throw new Error('keys do not match the sender address');
      if (mlPk && !(P.equal(mlPk, t.mlPk) && P.equal(slhPk, t.slhPk))) throw new Error('keys differ from the account');
      mlPk = t.mlPk; slhPk = t.slhPk;
    }
    if (!mlPk) throw new Error('first payment from an address must carry its public keys');
    if (!trusted && !this.verified.has(t.id)) {
      const ok = P.verifySigs(this.info, t, mlPk, slhPk);
      if (!ok.ml || !ok.slh) throw new Error(`signature check failed (ML-DSA ${ok.ml ? 'ok' : 'bad'}, SLH-DSA ${ok.slh ? 'ok' : 'bad'})`);
      this.verified.add(t.id);
    } else this.verified.add(t.id);
    if (t.nonce !== a.nonce) throw new Error(`wrong nonce: expected ${a.nonce}`);
    if (a.balance < t.amount + t.fee) throw new Error('balance too low');
    view.set(t.from, { balance: a.balance - t.amount - t.fee, nonce: a.nonce + 1n, mlPk, slhPk });
    const r = view.get(t.to);
    view.set(t.to, { ...r, balance: r.balance + t.amount });
  }

  // state after `hash`, replayed from genesis (used for side branches only)
  stateAt(hash) {
    const path = [];
    for (let b = this.blocks.get(hash); b; b = b.h.height ? this.blocks.get(b.h.prev) : null) path.push(b);
    const accounts = genesisState(this.spec);
    const view = overlay(accounts);
    for (const b of path.reverse()) {
      if (!b.h.height) continue;
      for (const t of b.txs) this.applyTx(view, t, { trusted: true });
      reward(view, b.h.miner, b.txs);
    }
    return view.commit();
  }

  extend(block) {
    const view = overlay(this.accounts);
    for (const t of block.txs) this.applyTx(view, t, { trusted: true });
    reward(view, block.h.miner, block.txs);
    view.commitInto(this.accounts);
    this.best.push(block.hash);
    this.index(block);
  }

  rebuild(path) {
    this.best = [];
    this.accounts = genesisState(this.spec);
    this.txIndex = new Map();   // id -> { block, i }
    this.addrTxs = new Map();   // address -> [id]
    this.mined = new Map();     // address -> count
    for (const hash of path) {
      const b = this.blocks.get(hash);
      if (!b.h.height) { this.best.push(hash); continue; }
      this.extend(b);
    }
  }

  index(block) {
    block.txs.forEach((t, i) => {
      this.txIndex.set(t.id, { block: block.hash, i });
      for (const a of new Set([t.from, t.to])) {
        const l = this.addrTxs.get(a) || [];
        l.push(t.id);
        this.addrTxs.set(a, l);
      }
      this.mempool.delete(t.id);
    });
    this.mined.set(block.h.miner, (this.mined.get(block.h.miner) || 0) + 1);
  }

  // ---------- mempool ----------
  pendingFrom(addr) { return [...this.mempool.values()].filter((t) => t.from === addr).sort((a, b) => (a.nonce < b.nonce ? -1 : 1)); }

  addTx(raw) {
    let t;
    try { t = P.decodeTx(raw); } catch (e) { return { ok: false, error: e.message }; }
    if (this.txIndex.has(t.id) || this.mempool.has(t.id)) return { ok: true, id: t.id, known: true };
    if (this.mempool.size >= MEMPOOL_MAX) return { ok: false, error: 'mempool full, try again soon' };
    const pending = this.pendingFrom(t.from);
    if (pending.length >= PER_SENDER) return { ok: false, error: 'too many pending payments from this address' };
    try {
      const view = overlay(this.accounts);
      for (const p of pending) this.applyTx(view, p, { trusted: true });
      this.applyTx(view, t);
    } catch (e) { return { ok: false, error: e.message }; }
    t.seen = Date.now();
    this.mempool.set(t.id, t);
    for (const fn of this.listeners) fn('tx', t);
    return { ok: true, id: t.id };
  }

  revalidateMempool() {
    const all = [...this.mempool.values()].sort((a, b) => (a.from === b.from ? (a.nonce < b.nonce ? -1 : 1) : a.seen - b.seen));
    this.mempool = new Map();
    const view = overlay(this.accounts);
    for (const t of all) {
      if (this.txIndex.has(t.id)) continue;
      try { this.applyTx(view, t, { trusted: true }); this.mempool.set(t.id, t); } catch {}
    }
  }

  // payments for the next block: best fee first, each sender in nonce order
  template() {
    const bySender = new Map();
    for (const t of this.mempool.values()) {
      const l = bySender.get(t.from) || [];
      l.push(t);
      bySender.set(t.from, l);
    }
    for (const l of bySender.values()) l.sort((a, b) => (a.nonce < b.nonce ? -1 : 1));
    const view = overlay(this.accounts);
    const out = [];
    while (out.length < P.MAX_BLOCK_TXS) {
      let pick = null;
      for (const l of bySender.values()) if (l.length && (!pick || l[0].fee > pick[0].fee)) pick = l;
      if (!pick) break;
      const t = pick.shift();
      try { this.applyTx(view, t, { trusted: true }); out.push(t); } catch { pick.length = 0; }
    }
    return out;
  }
}

// ---------- state helpers ----------
function genesisState(spec) {
  const m = new Map();
  for (const a of spec.alloc) {
    const cur = m.get(a.address) || { balance: 0n, nonce: 0n, mlPk: null, slhPk: null };
    m.set(a.address, { ...cur, balance: cur.balance + BigInt(a.amount) });
  }
  return m;
}
function reward(view, miner, txs) {
  const m = view.get(miner);
  view.set(miner, { ...m, balance: m.balance + P.REWARD + txs.reduce((n, t) => n + t.fee, 0n) });
}
// copy-on-write view over an accounts map
function overlay(base) {
  const changes = new Map();
  const empty = { balance: 0n, nonce: 0n, mlPk: null, slhPk: null };
  return {
    get: (a) => changes.get(a) || base.get(a) || empty,
    set: (a, v) => changes.set(a, v),
    commit: () => { const m = new Map(base); for (const [k, v] of changes) m.set(k, v); return m; },
    commitInto: (m) => { for (const [k, v] of changes) m.set(k, v); },
  };
}
