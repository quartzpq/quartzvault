// Runs in a worker thread: SLH-DSA signing takes seconds and must not stall the node.
import { parentPort, workerData } from 'node:worker_threads';
import { mnemonicToSeedSync } from '@scure/bip39';
import * as P from '../public/js/protocol.js';

const keys = P.keysFromSeed(mnemonicToSeedSync(workerData.mnemonic));
parentPort.postMessage({ ready: true, address: keys.address });
parentPort.on('message', ({ id, chain, to, amount, fee, nonce, withKeys }) => {
  try {
    const raw = P.signTx(chain, keys, { to, amount: BigInt(amount), fee: BigInt(fee), nonce: BigInt(nonce), withKeys });
    parentPort.postMessage({ id, raw: P.hex(raw) });
  } catch (e) { parentPort.postMessage({ id, error: e.message }); }
});
