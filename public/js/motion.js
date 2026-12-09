// Scroll motion: reveal on enter (staggered), tile parallax, progress line.
// Content is never hidden unless this script runs, and reduced-motion users get none of it.
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

function start() {
  if (reduced) return;
  const root = document.documentElement;
  root.classList.add('motion');

  // ---------- reveal ----------
  const SEL = '.tile, .meta, .card, .stat, .section-head, .feed-panel, .road > *, .steps > *, table.t, .docs article > h2, .chat, .notice, .foot-in > *';
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      e.target.classList.add('in');
      io.unobserve(e.target);
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
  const seen = new WeakSet();
  const scan = () => {
    const groups = new Map();
    document.querySelectorAll(SEL).forEach((el) => {
      if (seen.has(el)) return;
      seen.add(el);
      // stagger siblings that enter together
      const list = groups.get(el.parentElement) || [];
      list.push(el);
      groups.set(el.parentElement, list);
      el.classList.add('rv');
      io.observe(el);
    });
    groups.forEach((list) => list.forEach((el, i) => el.style.setProperty('--rv-d', `${Math.min(i, 6) * 70}ms`)));
  };
  scan();
  // pages render parts later (feeds, tables): pick those up too
  new MutationObserver(() => requestAnimationFrame(scan)).observe(document.querySelector('main') || document.body, { childList: true, subtree: true });

  // ---------- parallax + progress ----------
  const bar = document.createElement('div');
  bar.className = 'scroll-bar';
  document.body.append(bar);
  const layers = () => document.querySelectorAll('.tile canvas, .tile .giant, .tile .pass, .tile .screen-wrap');
  let ticking = false;
  const update = () => {
    ticking = false;
    const vh = innerHeight;
    const max = root.scrollHeight - vh;
    bar.style.transform = `scaleX(${max > 0 ? scrollY / max : 0})`;
    layers().forEach((el) => {
      const tile = el.closest('.tile');
      const r = tile.getBoundingClientRect();
      if (r.bottom < 0 || r.top > vh) return;
      const k = (r.top + r.height / 2 - vh / 2) / vh; // -1 … 1 around the viewport centre
      const depth = el.classList.contains('giant') ? 60 : el.classList.contains('pass') ? -26 : 34;
      el.style.setProperty('--py', `${(k * depth).toFixed(1)}px`);
    });
  };
  const onScroll = () => { if (!ticking) { ticking = true; requestAnimationFrame(update); } };
  addEventListener('scroll', onScroll, { passive: true });
  addEventListener('resize', onScroll);
  update();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
