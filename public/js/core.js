import './motion.js';
// Shared by every page: nav, footer, API helper, formatting, toast and copy.

export const SITE = {
  name: 'Quartz',
  token: 'QVLT',          // the token on Robinhood Chain
  coin: 'QVLT',             // the coin on Quartz's own chain
  tokenAddress: '',        // set in the admin panel (/admin); loaded from /api/site
  tokenChain: 'Robinhood Chain',
  tokenExplorer: 'https://robinhoodchain.blockscout.com',
  x: '',                   // set in the admin panel
  github: '',              // set in the admin panel
};

// Links the admin can change live. Buttons for a link that is not set yet stay hidden.
export const siteReady = fetch('/api/site', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((s) => {
  for (const k of ['tokenAddress', 'x', 'github']) if (typeof s[k] === 'string') SITE[k] = s[k];
  applySiteLinks();
  return SITE;
});
function applySiteLinks() {
  document.querySelectorAll('[data-site-link]').forEach((a) => {
    const url = SITE[a.dataset.siteLink];
    a.hidden = !url;
    if (url) a.href = url;
  });
}

const NAV = [
  ['/explorer', 'Explorer'],
  ['/wallet', 'Wallet'],
  ['/miner', 'Miner'],
  ['/faucet', 'Faucet'],
  ['/proof', 'Break it'],
  ['/docs', 'Docs'],
];

const here = location.pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
const cur = (href) => (href === here ? ' aria-current="page"' : '');
const X_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.37 5.78L17.75 3Zm-1.08 16.17h1.7L7.4 4.74H5.58l11.1 14.43Z"/></svg>';
const GH_ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2a10 10 0 0 0-3.16 19.49c.5.09.68-.22.68-.48v-1.7c-2.78.6-3.37-1.34-3.37-1.34-.46-1.16-1.11-1.47-1.11-1.47-.91-.62.07-.6.07-.6 1 .07 1.53 1.03 1.53 1.03.9 1.52 2.34 1.08 2.91.83.09-.65.35-1.09.63-1.34-2.22-.25-4.55-1.11-4.55-4.94 0-1.09.39-1.98 1.03-2.68-.1-.25-.45-1.27.1-2.64 0 0 .84-.27 2.75 1.02a9.58 9.58 0 0 1 5 0c1.91-1.29 2.75-1.02 2.75-1.02.55 1.37.2 2.39.1 2.64.64.7 1.03 1.59 1.03 2.68 0 3.84-2.34 4.69-4.57 4.93.36.31.68.92.68 1.85v2.74c0 .27.18.58.69.48A10 10 0 0 0 12 2Z"/></svg>';

function header() {
  const el = document.createElement('header');
  el.className = 'nav';
  el.innerHTML = `
  <div class="nav-in wrap">
    <a class="brand" href="/" aria-label="${SITE.name} home"><img class="logo" src="/img/logo-64.png" alt="">${SITE.name}<small>testnet</small></a>
    <nav class="pill-nav" aria-label="Main">${NAV.map(([h, t]) => `<a href="${h}"${cur(h)}>${t}</a>`).join('')}</nav>
    <div class="nav-r">
      <a class="soc" data-site-link="x" href="https://x.com" hidden target="_blank" rel="noopener" aria-label="${SITE.name} on X">${X_ICON}</a>
      <a class="soc" data-site-link="github" href="https://github.com" hidden target="_blank" rel="noopener" aria-label="${SITE.name} on GitHub">${GH_ICON}</a>
      <a class="btn btn-ghost" href="/miner">Mine</a>
      <a class="btn btn-primary" href="/wallet" id="nav-wallet">Open wallet</a>
      <button class="menu-btn" aria-label="Open menu" aria-expanded="false"><span></span><span></span><span></span></button>
    </div>
  </div>
  <nav class="mobile-menu" aria-label="Mobile">${NAV.map(([h, t]) => `<a href="${h}"${cur(h)}>${t}</a>`).join('')}<a data-site-link="x" href="https://x.com" hidden target="_blank" rel="noopener">X ↗</a><a data-site-link="github" href="https://github.com" hidden target="_blank" rel="noopener">GitHub ↗</a></nav>`;
  const btn = el.querySelector('.menu-btn');
  const menu = el.querySelector('.mobile-menu');
  btn.addEventListener('click', () => btn.setAttribute('aria-expanded', String(menu.classList.toggle('open'))));
  return el;
}

function footer() {
  const el = document.createElement('footer');
  el.className = 'foot';
  el.innerHTML = `
  <div class="foot-in wrap">
    <div>
      <a class="brand" href="/"><img class="logo" src="/img/logo-64.png" alt="">${SITE.name}</a>
      <p class="mt-16">A proof-of-work chain where every payment carries two post-quantum signatures. Testnet coins have no value.</p>
      <p class="small"><span class="dot" id="foot-dot"></span> <a href="/explorer" id="foot-status">Connecting to the node…</a></p>
    </div>
    <div><h2>Testnet</h2><nav><a href="/explorer">Explorer</a><a href="/wallet">Wallet</a><a href="/miner">Miner</a><a href="/faucet">Faucet</a><a href="/proof">Break it</a></nav></div>
    <div><h2>Learn</h2><nav><a href="/#anatomy">Anatomy of a payment</a><a href="/#work">Proof of work</a><a href="/#roadmap">Roadmap</a><a href="/#token">$${SITE.token}</a><a href="/docs">Docs &amp; API</a></nav></div>
    <div><h2>Elsewhere</h2><nav><a data-site-link="x" href="https://x.com" hidden rel="noopener" target="_blank">X</a><a data-site-link="github" href="https://github.com" hidden rel="noopener" target="_blank">GitHub</a><a href="https://csrc.nist.gov/projects/post-quantum-cryptography" rel="noopener" target="_blank">NIST PQC</a><a href="/api">Node API</a></nav></div>
  </div>
  <div class="foot-base wrap">
    <span>ML-DSA-65 (FIPS 204) · SLH-DSA-SHA2-128s (FIPS 205) · scrypt proof of work</span>
    <span>© ${new Date().getFullYear()} ${SITE.name}</span>
  </div>`;
  return el;
}

// ---------- API ----------
export async function api(path, opts = {}) {
  const init = { ...opts, headers: { ...(opts.body ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) } };
  if (opts.body && typeof opts.body !== 'string') init.body = JSON.stringify(opts.body);
  const res = await fetch(path, init);
  let data = null;
  try { data = await res.json(); } catch { /* empty */ }
  if (!res.ok) { const e = new Error(data?.error || `HTTP ${res.status}`); e.status = res.status; throw e; }
  return data;
}

// ---------- formatting ----------
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export const num = (n) => (n === null || n === undefined ? '–' : Number(n).toLocaleString('en-US'));
export const short = (a, n = 6) => (a ? `${a.slice(0, (a.startsWith('0x') ? 2 : 0) + n)}…${a.slice(-n)}` : '');
export function coins(units, digits = 4) {
  const n = BigInt(units || 0), u = 100000000n, neg = n < 0n, a = neg ? -n : n;
  const frac = (a % u).toString().padStart(8, '0').slice(0, digits).replace(/0+$/, '');
  return (neg ? '−' : '') + (a / u).toLocaleString('en-US') + (frac ? '.' + frac : '');
}
export function ago(ms) {
  if (!ms) return '–';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 5) return 'just now';
  if (s < 60) return `${Math.floor(s)} s ago`;
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
export const utc = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 19) + ' UTC' : '–');
export function rate(hs) {
  if (!hs) return '0 H/s';
  const u = ['H/s', 'kH/s', 'MH/s', 'GH/s'];
  let i = 0;
  while (hs >= 1000 && i < u.length - 1) { hs /= 1000; i++; }
  return `${hs.toFixed(hs < 10 && i ? 1 : 0)} ${u[i]}`;
}
export const link = {
  block: (h) => `/explorer?block=${h}`,
  tx: (id) => `/explorer?tx=${id}`,
  addr: (a) => `/explorer?address=${a}`,
};

// ---------- toast & copy ----------
let toastEl;
export function toast(msg) {
  if (!toastEl) { toastEl = document.createElement('div'); toastEl.className = 'toast'; toastEl.setAttribute('role', 'status'); document.body.append(toastEl); }
  toastEl.textContent = msg;
  toastEl.classList.add('on');
  clearTimeout(toastEl._t);
  toastEl._t = setTimeout(() => toastEl.classList.remove('on'), 2200);
}
export async function copy(text, label = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(label); } catch { toast('Copy failed'); }
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy]');
  if (b) copy(b.dataset.copy, b.dataset.what || 'Copied');
});

// the address of the wallet in this browser, if any (public, not secret)
export const myAddress = () => { try { return JSON.parse(localStorage.getItem('qvlt_wallet') || 'null')?.address || null; } catch { return null; } };

// ---------- boot ----------
function boot() {
  document.body.prepend(header());
  const amb = document.createElement('div');
  amb.className = 'ambient';
  document.body.prepend(amb);
  document.body.append(footer());
  applySiteLinks();
  if (myAddress()) $('#nav-wallet').textContent = 'My wallet';
  const tick = () => api('/api/status').then((s) => {
    $('#foot-dot')?.classList.add('ok');
    $('#foot-status').textContent = `${s.network} · block ${num(s.height)} · ${ago(s.tip_time)}`;
  }).catch(() => { $('#foot-dot')?.classList.add('bad'); $('#foot-status').textContent = 'Node unreachable'; });
  tick();
  setInterval(tick, 30000);
}
boot();
