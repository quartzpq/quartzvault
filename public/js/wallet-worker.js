// Holds the two secret keys while the wallet is unlocked. The page only ever sees the address
// and the signed payment; the keys never leave this worker and are never sent to the node.
import { mnemonicToSeedSync } from '@scure/bip39';
import * as P from './protocol.js';

let keys = null;
self.onmessage = ({ data }) => {
  const { id, cmd } = data;
  try {
    if (cmd === 'unlock') {
      keys = P.keysFromSeed(mnemonicToSeedSync(data.mnemonic));
      return self.postMessage({ id, address: keys.address });
    }
    if (cmd === 'lock') { keys = null; return self.postMessage({ id, ok: true }); }
    if (cmd === 'sign') {
      if (!keys) throw new Error('The wallet is locked');
      const raw = P.signTx(data.chain, keys, { to: data.to, amount: BigInt(data.amount), fee: BigInt(data.fee), nonce: BigInt(data.nonce), withKeys: data.withKeys });
      return self.postMessage({ id, raw: P.hex(raw), txid: P.decodeTx(raw).id });
    }
    throw new Error('unknown command');
  } catch (e) { self.postMessage({ id, error: e.message }); }
};
