# Quartz

A post-quantum proof-of-work chain. Every payment carries two signatures from different kinds of maths, **ML-DSA-65** (FIPS 204, lattice) and **SLH-DSA-SHA2-128s** (FIPS 205, hash-based), and every node checks both. Mining uses memory-hard **scrypt**.

> **"Quartz" / $QVLT / QVLT are placeholder names.** Change them in `public/js/core.js` (`SITE`), the page titles in `public/*.html`, and the network name in `chain.json`.

One Node.js process is the whole thing: it keeps the chain, serves the website and the API, hands work to miners, runs the faucet and syncs with other nodes over HTTP.

```
node/server.js        HTTP server: site, API, mining jobs, faucet, peers
node/chain.js         blocks, fork choice (most work), accounts, mempool, indexes
node/signer.js        faucet signing in a worker thread (SLH-DSA takes ~2.5 s)
public/js/protocol.js THE protocol: encoding, keys, signatures, PoW, difficulty.
                      Used unchanged by the node, the wallet, the miner and Break it.
public/               home, explorer, wallet, miner, faucet, proof (Break it), docs
tools/miner.js        terminal miner (worker_threads)
deploy/               systemd unit and nginx config for a VPS
test/                 npm test
archive/              the earlier "Vigil signals" project, kept for reference
```

## Run it

```bash
npm install
npm run dev                 # http://127.0.0.1:8787
npm run miner -- --address 0x<your 64-hex address> --threads 4
npm test
```

On first run with no `chain.json`, the node creates a fresh development network: `chain.json` (the genesis: network name, start time, a faucet holding 1,000,000 QVLT) and `data/faucet.key` (the faucet's 24 words; **secret**). Blocks live in `data/blocks.jsonl`, pending payments in `data/mempool.json`.

## Admin panel (token CA, X, GitHub)

Open `/admin` on your node. It edits the $QVLT contract address and the X and GitHub links; changes show on every page at once (stored in `data/site.json`, every save logged to `data/admin-log.jsonl`). Links that are empty stay hidden.

```bash
npm run admin-password -- "your password"   # stores only a scrypt hash in data/admin.json; restart the node after
```

On a VPS run that once on the server (or start the node once with `ADMIN_PASSWORD=...`, which is hashed and can then be removed). Login is limited to 5 wrong tries per IP per 15 minutes; sessions last 12 hours in an HttpOnly cookie. Serve the site over HTTPS (see nginx below) so the password and cookie are never sent in the clear. `data/` is git-ignored: never commit it.

## Launch a public testnet (VPS)

1. A Linux VPS with Node.js 22+. Copy the project to `/opt/quartz`, run `npm ci --omit=dev`, create a `qvlt` user owning `/opt/quartz/data`.
2. Run once locally or on the server to create `chain.json`. **Commit `chain.json`**: every node of the network must use the same file. Keep `data/faucet.key` only on the faucet node (or pass it as `FAUCET_MNEMONIC`).
3. Install `deploy/quartz.service` (set `PUBLIC_URL`) and `deploy/nginx.conf`, get HTTPS with certbot, `systemctl enable --now quartz`.
4. Other people's nodes: same code and `chain.json`, `SEEDS=https://quartzpq.xyz` (the public testnet node). They sync, check every block themselves and push new blocks back.
5. Start at least one miner so blocks keep coming.

| Setting | Meaning |
| --- | --- |
| `PORT`, `HOST` | listen address (default `127.0.0.1:8787`) |
| `PUBLIC_URL` | this node's public URL, announced to peers |
| `SEEDS` | comma-separated peers to sync from |
| `DATA_DIR`, `CHAIN_FILE` | storage folder and genesis file |
| `FAUCET_MNEMONIC`, `FAUCET_AMOUNT` | faucet wallet words and gift size (default 2) |
| `ADMIN_PASSWORD` | optional: sets the admin password on first start if `data/admin.json` does not exist |
| `TRUST_PROXY=1` | read client IPs from `X-Forwarded-For` (behind nginx) |

To retune the network before launch, edit the constants at the top of `public/js/protocol.js` (block time, reward, initial difficulty) and create a new `chain.json`. Changing any rule after launch means a new network.

## Honest limits

This is a testnet. Coins have no value and the chain may be reset. Node-to-node links are plain HTTPS, not yet ML-KEM. The P2P layer is simple HTTP gossip, fine for tens of nodes, not thousands. Nothing has had an outside security review. The $QVLT token and the bridge do not exist yet; the home page only shows a placeholder for the contract address.
