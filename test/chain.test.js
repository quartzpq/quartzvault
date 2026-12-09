import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as P from '../public/js/protocol.js';
import { Chain } from '../node/chain.js';

const seed = (n) => new Uint8Array(64).fill(n);
const A = P.keysFromSeed(seed(1)), B = P.keysFromSeed(seed(2)), M = P.keysFromSeed(seed(3));
const spec = { name: 'qvlt-test', time: 1_700_000_000_000, target: '0x' + P.POW_LIMIT.toString(16), alloc: [{ address: A.address, amount: (100n * P.UNIT).toString() }] };
const tmp = () => mkdtempSync(join(tmpdir(), 'qvlt-'));

function mine(chain, parentHash, txs = [], miner = M.address, dt = 30_000) {
  const parent = chain.blocks.get(parentHash);
  const target = chain.nextTargetAfter(parentHash);
  const header = P.encodeHeader({ height: parent.h.height + 1, prev: parentHash, time: parent.h.time + dt, target, txRoot: P.merkleRoot(txs.map((t) => P.decodeTx(t).id)), miner, nonce: 0 });
  for (let n = 0n; ; n++) {
    header.set(P.u64(n), P.HEADER - 8);
    if (P.meetsTarget(header, target)) break;
  }
  return { header, txs, r: chain.addBlock(header, txs) };
}

test('amounts', () => {
  assert.equal(P.parseAmount('2.5'), 250_000_000n);
  assert.equal(P.fmt(250_000_000n), '2.5');
  assert.equal(P.fmt(123_456_789_012n), '1,234.56789012');
  assert.throws(() => P.parseAmount('1.123456789'));
});

test('header round trip and merkle', () => {
  const h = { height: 7, prev: 'ab'.repeat(32), time: 123, target: 99n, txRoot: 'cd'.repeat(32), miner: '0x' + 'ef'.repeat(32), nonce: 42n };
  const b = P.encodeHeader(h);
  assert.equal(b.length, P.HEADER);
  assert.deepEqual(P.decodeHeader(b), h);
  assert.equal(P.merkleRoot([]), '00'.repeat(32));
  assert.notEqual(P.merkleRoot(['aa'.repeat(32), 'bb'.repeat(32)]), P.merkleRoot(['bb'.repeat(32), 'aa'.repeat(32)]));
});

test('difficulty moves at most 1.5x per block and tracks block time', () => {
  const mk = (dts) => { let t = 0; return [{ height: 0, time: 0, target: 1_000_000n }, ...dts.map((d, i) => ({ height: i + 1, time: (t += d), target: 1_000_000n }))]; };
  assert.equal(P.nextTarget(mk(Array(20).fill(30_000))), 1_000_000n);
  assert.equal(P.nextTarget(mk(Array(20).fill(1_000))), 666_666n);   // too fast -> harder, capped
  assert.equal(P.nextTarget(mk(Array(20).fill(600_000))), 1_500_000n); // too slow -> easier, capped
});

test('payments: sign, size, tamper, wrong network', () => {
  const chain = { name: 'qvlt-test', genesis: '11'.repeat(32) };
  const raw = P.signTx(chain, A, { to: B.address, amount: 5n, fee: P.MIN_FEE, nonce: 0n, withKeys: true });
  assert.equal(raw.length, 13_239);
  const t = P.decodeTx(raw);
  assert.equal(t.from, A.address);
  assert.deepEqual(P.verifySigs(chain, t, t.mlPk, t.slhPk), { ml: true, slh: true });
  const bad = raw.slice(); bad[70] ^= 1; // amount byte
  const tb = P.decodeTx(bad);
  assert.deepEqual(P.verifySigs(chain, tb, tb.mlPk, tb.slhPk), { ml: false, slh: false });
  assert.deepEqual(P.verifySigs({ ...chain, name: 'other' }, t, t.mlPk, t.slhPk), { ml: false, slh: false });
});

test('chain: mining, payments, reorg and reload', () => {
  const dir = tmp();
  const c = new Chain({ spec, dataDir: dir });
  const b1 = mine(c, c.genesis);
  assert.equal(b1.r.status, 'added');
  assert.equal(c.account(M.address).balance, P.REWARD);

  const pay = P.signTx(c.info, A, { to: B.address, amount: 10n * P.UNIT, fee: P.MIN_FEE, nonce: 0n, withKeys: true });
  assert.equal(c.addTx(pay).ok, true);
  assert.equal(c.template().length, 1);
  const b2 = mine(c, b1.r.hash, [pay]);
  assert.equal(b2.r.status, 'added');
  assert.equal(c.mempool.size, 0);
  assert.equal(c.account(B.address).balance, 10n * P.UNIT);
  assert.equal(c.account(A.address).nonce, 1n);
  assert.equal(c.account(M.address).balance, 2n * P.REWARD + P.MIN_FEE);

  // the same payment can't go in twice (nonce already used)
  assert.equal(mine(c, b2.r.hash, [pay]).r.status, 'invalid');
  // a block that claims too little work is refused
  const lazy = P.encodeHeader({ height: 3, prev: b2.r.hash, time: c.tip.h.time + 30_000, target: c.nextTargetAfter(b2.r.hash), txRoot: P.merkleRoot([]), miner: M.address, nonce: 0 });
  if (!P.meetsTarget(lazy, c.nextTargetAfter(b2.r.hash))) assert.equal(c.addBlock(lazy, []).reason, 'not enough work');

  // a longer side branch from block 1 without the payment wins and undoes it
  const s2 = mine(c, b1.r.hash, [], B.address, 31_000);
  assert.equal(c.tip.hash, b2.r.hash);
  const s3 = mine(c, s2.r.hash, [], B.address);
  const s4 = mine(c, s3.r.hash, [], B.address);
  assert.equal(c.tip.hash, s4.r.hash);
  assert.equal(c.account(A.address).balance, 100n * P.UNIT);
  assert.equal(c.account(B.address).balance, 3n * P.REWARD);
  assert.equal(c.mempool.size, 1, 'the undone payment goes back to the mempool');

  // a fresh node reading the same file ends on the same tip with the same balances
  const c2 = new Chain({ spec, dataDir: dir });
  c2.load();
  assert.equal(c2.tip.hash, c.tip.hash);
  assert.equal(c2.account(B.address).balance, c.account(B.address).balance);
});
