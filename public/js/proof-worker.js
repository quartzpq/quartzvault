// Signs a throwaway sample payment for the Break it page when the chain has none yet.
// Fresh random keys, made and used only inside this worker; nothing is sent anywhere.
import * as P from './protocol.js';

self.onmessage = ({ data }) => {
  try {
    const keys = P.keysFromSeed(crypto.getRandomValues(new Uint8Array(64)));
    const to = '0x' + P.hex(crypto.getRandomValues(new Uint8Array(32)));
    const raw = P.signTx(data.chain, keys, { to, amount: 2n * P.UNIT, fee: P.MIN_FEE, nonce: 0n, withKeys: true });
    self.postMessage({ raw: P.hex(raw), id: P.decodeTx(raw).id });
  } catch (e) { self.postMessage({ error: e.message }); }
};
