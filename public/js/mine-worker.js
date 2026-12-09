// One mining thread: tries nonces start, start+stride, … on a header until told otherwise.
import { scrypt } from '@noble/hashes/scrypt.js';

const HEADER = 153, OPTS = { N: 1024, r: 1, p: 1, dkLen: 32 };
let job = null;

function unhex(h) { const b = new Uint8Array(h.length / 2); for (let i = 0; i < b.length; i++) b[i] = parseInt(h.substr(i * 2, 2), 16); return b; }
// true if hash (big-endian) <= target
function below(hash, target) {
  for (let i = 0; i < 32; i++) { if (hash[i] < target[i]) return true; if (hash[i] > target[i]) return false; }
  return true;
}

self.onmessage = ({ data }) => {
  if (data.stop) { job = null; return; }
  const header = unhex(data.header);
  const target = unhex(data.target.replace(/^0x/, '').padStart(64, '0'));
  job = { id: data.id, header, target, view: new DataView(header.buffer), n: BigInt(data.start), stride: BigInt(data.stride) };
  run(job);
};

function run(j) {
  let tries = 0;
  const until = performance.now() + 500;
  while (performance.now() < until) {
    if (job !== j) return;
    j.view.setBigUint64(HEADER - 8, j.n);
    const h = scrypt(j.header, j.header, OPTS);
    tries++;
    if (below(h, j.target)) {
      self.postMessage({ id: j.id, tries, found: j.n.toString() });
      job = null;
      return;
    }
    j.n += j.stride;
  }
  self.postMessage({ id: j.id, tries });
  setTimeout(() => run(j), 0);
}
