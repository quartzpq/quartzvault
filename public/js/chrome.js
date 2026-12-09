// Tiny canvas renderer for glossy black "chrome" objects with lavender reflections.
// No WebGL, no libraries: a quad mesh, painter's sort, a fake studio environment.
//
// <canvas data-chrome="ribbon" data-seed="1"></canvas>   twisted knot ribbon
// <canvas data-chrome="glyph"></canvas>                   extruded pixel vault door (the logo)

const TAU = Math.PI * 2;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------- vector helpers ----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

// ---------- meshes ----------
// Flattened tube following a (p,q) torus knot, its cross-section twisting along the way.
function ribbonMesh({ p = 2, q = 3, seg = 260, ring = 22, a = 0.34, b = 0.075, twist = 3, R = 1, r = 0.42 }) {
  const curve = (t) => {
    const rr = R + r * Math.cos(q * t);
    return [rr * Math.cos(p * t), rr * Math.sin(p * t), r * Math.sin(q * t) * 1.15];
  };
  const verts = [], norms = [];
  for (let i = 0; i < seg; i++) {
    const t = (i / seg) * TAU;
    const c = curve(t);
    const T = norm(sub(curve(t + 0.001), c));
    let N = norm(cross(T, [0, 0, 1]));
    let B = cross(T, N);
    const tw = twist * t * 0.5 + Math.sin(t * 2) * 0.6;
    const ct = Math.cos(tw), st = Math.sin(tw);
    const N2 = [N[0] * ct + B[0] * st, N[1] * ct + B[1] * st, N[2] * ct + B[2] * st];
    const B2 = cross(T, N2);
    const row = [], nrow = [];
    for (let j = 0; j < ring; j++) {
      const s = (j / ring) * TAU;
      const x = Math.cos(s) * a, y = Math.sin(s) * b;
      row.push([c[0] + N2[0] * x + B2[0] * y, c[1] + N2[1] * x + B2[1] * y, c[2] + N2[2] * x + B2[2] * y]);
      const nx = Math.cos(s) / a, ny = Math.sin(s) / b;
      nrow.push(norm([N2[0] * nx + B2[0] * ny, N2[1] * nx + B2[1] * ny, N2[2] * nx + B2[2] * ny]));
    }
    verts.push(row); norms.push(nrow);
  }
  const quads = [];
  for (let i = 0; i < seg; i++) {
    for (let j = 0; j < ring; j++) {
      const A = verts[i][j], Bv = verts[(i + 1) % seg][j], C = verts[(i + 1) % seg][(j + 1) % ring], D = verts[i][(j + 1) % ring];
      const i2 = (i + 1) % seg, j2 = (j + 1) % ring;
      const nn = [norms[i][j], norms[i2][j], norms[i2][j2], norms[i][j2]];
      quads.push([A, Bv, C, D, norm(nn.reduce((m, v) => [m[0] + v[0], m[1] + v[1], m[2] + v[2]], [0, 0, 0]))]);
    }
  }
  return { quads, closed: true, smooth: true, scale: 0.62 };
}

// Pixel vault door (wheel, qubit in the middle, Q tail), extruded into cubes. Only faces with no neighbour are kept.
const EYE = [
  '....#####....',
  '..##.....##..',
  '.#....#....#.',
  '.#....#....#.',
  '#....###....#',
  '#...#...#...#',
  '#.###.#.###.#',
  '#...#...#...#',
  '#....###....#',
  '.#....#....#.',
  '.#....#....#.',
  '..##.....###.',
  '....#####..##',
];
function glyphMesh() {
  const h = EYE.length, w = EYE[0].length;
  const on = (x, y) => y >= 0 && y < h && x >= 0 && x < w && EYE[y][x] === '#';
  const s = 1 / 7, d = 0.24;
  const quads = [];
  const P = (x, y, z) => [(x - w / 2) * s, (h / 2 - y) * s, z];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!on(x, y)) continue;
    const z0 = -d, z1 = d;
    quads.push([P(x, y, z1), P(x + 1, y, z1), P(x + 1, y + 1, z1), P(x, y + 1, z1)]); // front
    quads.push([P(x, y + 1, z0), P(x + 1, y + 1, z0), P(x + 1, y, z0), P(x, y, z0)]); // back
    if (!on(x, y - 1)) quads.push([P(x, y, z0), P(x + 1, y, z0), P(x + 1, y, z1), P(x, y, z1)]);
    if (!on(x, y + 1)) quads.push([P(x, y + 1, z1), P(x + 1, y + 1, z1), P(x + 1, y + 1, z0), P(x, y + 1, z0)]);
    if (!on(x - 1, y)) quads.push([P(x, y + 1, z0), P(x, y + 1, z1), P(x, y, z1), P(x, y, z0)]);
    if (!on(x + 1, y)) quads.push([P(x + 1, y, z0), P(x + 1, y, z1), P(x + 1, y + 1, z1), P(x + 1, y + 1, z0)]);
  }
  return { quads, closed: true, scale: 0.4 };
}

// ---------- shading ----------
const KEY = norm([-0.5, 0.65, 0.6]);
const FILL = norm([0.8, -0.2, -0.4]);
const V = [0, 0, 1];
const HKEY = norm([KEY[0], KEY[1], KEY[2] + 1]);
const LAV = [236, 236, 236];
const VIO = [140, 140, 140];

function shade(n, flat = 0) {
  const ndv = Math.max(0, dot(n, V));
  const diff = Math.max(0, dot(n, KEY));
  const spec = Math.pow(Math.max(0, dot(n, HKEY)), 90);
  const rim = Math.pow(1 - ndv, 3.2);
  const back = Math.max(0, dot(n, FILL));
  // reflection vector picks up two soft "studio strips"
  const rx = 2 * ndv * n[0], ry = 2 * ndv * n[1] - 0;
  const strip = Math.exp(-((ry - 0.6) ** 2) / 0.006) * 0.8 + Math.exp(-((rx + 0.75) ** 2) / 0.004) * 0.35;
  const out = [4, 4, 4];
  for (let k = 0; k < 3; k++) {
    out[k] += diff * (10 + flat * 46) + flat * Math.max(0, n[1]) * LAV[k] * 0.35 + spec * LAV[k] * 1.25 + strip * LAV[k] * 0.6 + rim * VIO[k] * 0.42 + back * VIO[k] * 0.08;
    out[k] = Math.min(255, out[k] | 0);
  }
  return `rgb(${out[0]},${out[1]},${out[2]})`;
}

// ---------- renderer ----------
function mount(canvas) {
  const kind = canvas.dataset.chrome;
  const seed = Number(canvas.dataset.seed || 1);
  const mesh = kind === 'glyph' ? glyphMesh() : ribbonMesh({ twist: 1 + seed * 0.5, p: seed % 2 ? 2 : 3, q: seed % 2 ? 3 : 2 });
  const ctx = canvas.getContext('2d');
  let w = 0, h = 0, dpr = 1;
  const resize = () => {
    dpr = Math.min(1.5, devicePixelRatio || 1);
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  };
  resize();
  new ResizeObserver(resize).observe(canvas);

  const base = { yaw: Number(canvas.dataset.yaw || 0.5), pitch: Number(canvas.dataset.pitch || -0.55), roll: Number(canvas.dataset.roll || 0.3) };
  const zoom = Number(canvas.dataset.zoom || 1);
  let visible = true;
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(canvas);

  function frame(time) {
    const t = time / 1000;
    const yaw = kind === 'glyph' ? base.yaw + Math.sin(t * 0.6) * 0.45 : base.yaw + t * 0.12 * (seed % 2 ? 1 : -1);
    const pitch = base.pitch + Math.sin(t * 0.4) * 0.12;
    const roll = base.roll;
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll);
    const rot = (v) => {
      let [x, y, z] = v;
      [x, z] = [x * cy + z * sy, -x * sy + z * cy];
      [y, z] = [y * cp - z * sp, y * sp + z * cp];
      [x, y] = [x * cr - y * sr, x * sr + y * cr];
      return [x, y, z];
    };
    const S = Math.min(w, h) * mesh.scale * zoom;
    const camZ = 4;
    const faces = [];
    for (const q of mesh.quads) {
      const r = [rot(q[0]), rot(q[1]), rot(q[2]), rot(q[3])];
      const g = cross(sub(r[1], r[0]), sub(r[3], r[0]));
      if (mesh.closed && g[2] <= 0) continue; // facing away
      let n = mesh.smooth ? rot(q[4]) : norm(g);
      if (mesh.smooth && dot(n, g) < 0) n = [-n[0], -n[1], -n[2]];
      const zc = (r[0][2] + r[1][2] + r[2][2] + r[3][2]) / 4;
      faces.push({ r, n, zc });
    }
    faces.sort((a, b) => a.zc - b.zc);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.lineJoin = 'round';
    ctx.lineWidth = 0.6;
    for (const f of faces) {
      const col = shade(f.n, mesh.smooth ? 0 : 1);
      ctx.fillStyle = col;
      ctx.strokeStyle = col;
      ctx.beginPath();
      f.r.forEach((p, i) => {
        const k = camZ / (camZ - p[2]);
        const X = w / 2 + p[0] * S * k, Y = h / 2 - p[1] * S * k;
        i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  if (reduced) { frame(4000); return; }
  let last = 0;
  const loop = (time) => {
    requestAnimationFrame(loop);
    if (!visible || time - last < 45) return; // ~22 fps, paused off screen
    last = time;
    frame(time);
  };
  requestAnimationFrame(loop);
}

document.querySelectorAll('canvas[data-chrome]').forEach(mount);

// ---------- giant cycling letters behind tiles: <div data-letters="QVLT"></div> ----------
document.querySelectorAll('[data-letters]').forEach((el) => {
  const word = el.dataset.letters;
  let i = 0;
  el.textContent = word[0];
  if (reduced) return;
  setInterval(() => { i = (i + 1) % word.length; el.textContent = word[i]; }, 900);
});
