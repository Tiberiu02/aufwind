/// <reference lib="webworker" />
/**
 * Paints the close-up surfaces of the ground: turf, meadow, forest floor, stones, rock, snow, sand
 * and asphalt. Every layer tiles, and comes with height, relief and cavities, so the sun can light
 * it. Colours are stored relative to their average: the terrain multiplies them with the real
 * colour of the place.
 */
import { clamp, hash2, lerp, rng, smoothstep } from '../core/math';

export const LAYERS = ['turf', 'meadow', 'litter', 'stones', 'rock', 'snow', 'sand', 'asphalt'] as const;
/** One more than the surfaces: hummocks, laid under all of them. */
export const DEPTH = LAYERS.length + 1;
export interface MaterialReply {
  size: number;
  /** Relief x, relief z, light and dark relative to the average (square root / 2), openness; layer after layer. */
  data: Uint8Array;
}

type G = OffscreenCanvasRenderingContext2D;
const ctx = self as unknown as DedicatedWorkerGlobalScope;

ctx.onmessage = (e: MessageEvent<{ size?: number; noise?: number; waves?: number }>) => {
  if (e.data.waves) { const d = waves(e.data.waves); ctx.postMessage(d, [d.buffer]); return; }
  if (e.data.noise) { const d = billows(e.data.noise); ctx.postMessage(d, [d.buffer]); return; }
  const S = e.data.size!, n = S * S * 4;
  const data = new Uint8Array(n * DEPTH);
  LAYERS.forEach((name, i) => {
    const { c, h, bump } = make(name, S);
    bake(c, h, bump, S, data.subarray(i * n, (i + 1) * n));
  });
  hummocks(S, data.subarray(LAYERS.length * n));
  ctx.postMessage({ size: S, data } satisfies MaterialReply, [data.buffer]);
};

/** Tileable waves running along x: slope along and across, the squares of both, height. Mean slope 1. */
function waves(N: number): Uint8Array {
  const R = rng(4711), n = N * N, u = new Float32Array(n), v = new Float32Array(n), h = new Float32Array(n), W = 90, T = 2 * Math.PI;
  for (let k = 0; k < W; k++) {
    const f = 3 * 2 ** ((3.1 * (k + R())) / W), a = (R() + R() + R() - 1.5) * 1.35, kx = Math.round(f * Math.cos(a)), ky = Math.round(f * Math.sin(a)), l = Math.hypot(kx, ky);
    if (l < 2) continue;
    const p0 = R() * T, dc = Math.cos((T * kx) / N), ds = Math.sin((T * kx) / N), ax = kx / l, ay = ky / l, am = 6 / l;
    for (let y = 0; y < N; y++) {
      let c = Math.cos(p0 + (T * ky * y) / N), s = Math.sin(p0 + (T * ky * y) / N);
      for (let x = 0, o = y * N; x < N; x++, o++) {
        u[o] -= s * ax; v[o] -= s * ay; h[o] += c * am;
        const t = c * dc - s * ds; s = s * dc + c * ds; c = t;
      }
    }
  }
  let q = 0, w = 0;
  for (let o = 0; o < n; o++) { q += u[o] * u[o] + v[o] * v[o]; w += h[o] * h[o]; }
  q = 1 / Math.sqrt(q / n); w = 1 / Math.sqrt(w / n);
  const out = new Uint8Array(n * 4);
  for (let o = 0; o < n; o++) {
    // crests are sharper than troughs
    const c = h[o] * w, k = q * (1 + 0.22 * clamp(c, -1.5, 2.5)), a = u[o] * k, b = v[o] * k;
    out[o * 4] = clamp(a / 8 + 0.50196, 0, 1) * 255; out[o * 4 + 1] = clamp(b / 8 + 0.50196, 0, 1) * 255;
    out[o * 4 + 2] = clamp((a * a + b * b) / 16, 0, 1) * 255; out[o * 4 + 3] = clamp(c / 6 + 0.5, 0, 1) * 255;
  }
  return out;
}

/** Tileable 3D noise for clouds: round billows at three sizes, finer ones, and a soft field. */
function billows(N: number): Uint8Array {
  const out = new Uint8Array(N * N * N * 4), sets = [4, 8, 16].map((c, s) => {
    const p = new Float32Array(c * c * c * 3);
    for (let k = 0; k < p.length; k++) p[k] = hash2(k, s, 401);
    return { c, p };
  });
  const cells = ({ c, p }: { c: number; p: Float32Array }, x: number, y: number, z: number) => {
    x *= c; y *= c; z *= c;
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z);
    let d = 9;
    for (let k = -1; k <= 1; k++) for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const o = (((Z + k + c) % c) * c * c + ((Y + j + c) % c) * c + ((X + i + c) % c)) * 3;
      const a = X + i + p[o] - x, b = Y + j + p[o + 1] - y, e = Z + k + p[o + 2] - z, q = a * a + b * b + e * e;
      if (q < d) d = q;
    }
    return 1 - Math.min(1, Math.sqrt(d) * 0.98);
  };
  const lattice = (x: number, y: number, z: number, c: number, s: number) => {
    x *= c; y *= c; z *= c;
    const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z), f = (t: number) => t * t * (3 - 2 * t), u = f(x - X), v = f(y - Y), w = f(z - Z);
    const h = (i: number, j: number, k: number) => hash2(((X + i) % c) + ((Y + j) % c) * c, (Z + k) % c, s);
    return lerp(lerp(lerp(h(0, 0, 0), h(1, 0, 0), u), lerp(h(0, 1, 0), h(1, 1, 0), u), v), lerp(lerp(h(0, 0, 1), h(1, 0, 1), u), lerp(h(0, 1, 1), h(1, 1, 1), u), v), w);
  };
  for (let z = 0; z < N; z++) for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const u = x / N, v = y / N, w = z / N, a = cells(sets[0], u, v, w), b = cells(sets[1], u, v, w), c = cells(sets[2], u, v, w), o = ((z * N + y) * N + x) * 4;
    out[o] = 255 * clamp(a * 0.62 + b * 0.27 + c * 0.11, 0, 1);
    out[o + 1] = 255 * clamp(b * 0.66 + c * 0.34, 0, 1);
    out[o + 2] = 255 * (lattice(u, v, w, 4, 11) * 0.5 + lattice(u, v, w, 8, 12) * 0.3 + lattice(u, v, w, 16, 13) * 0.2);
    out[o + 3] = 255 * c;
  }
  return out;
}

const hsl = (h: number, s: number, l: number) => `hsl(${h.toFixed(0)} ${s.toFixed(0)}% ${l.toFixed(1)}%)`;
const grey = (v: number) => { const k = Math.round(clamp(v, 0, 1) * 255); return `rgb(${k},${k},${k})`; };

/** Draws the same shape into the colour and the height picture, repeated across the edges. */
class Painter {
  readonly c: G;
  readonly h: G;
  constructor(readonly S: number, base: string, level: number) {
    this.c = new OffscreenCanvas(S, S).getContext('2d', { willReadFrequently: true })!;
    this.h = new OffscreenCanvas(S, S).getContext('2d', { willReadFrequently: true })!;
    this.c.fillStyle = base; this.c.fillRect(0, 0, S, S);
    this.h.fillStyle = grey(level); this.h.fillRect(0, 0, S, S);
    this.c.lineCap = this.h.lineCap = this.c.lineJoin = this.h.lineJoin = 'round';
  }
  at(x: number, y: number, r: number, f: (g: G, x: number, y: number, height: boolean) => void) {
    const { S } = this;
    for (const dx of [0, x < r ? S : 0, x > S - r ? -S : 0]) for (const dy of [0, y < r ? S : 0, y > S - r ? -S : 0]) {
      if ((dx === 0 && dy === 0) || dx || dy) { f(this.c, x + dx, y + dy, false); f(this.h, x + dx, y + dy, true); }
      if (!dy && (y < r || y > S - r)) continue;
    }
  }
  /** A blade: curved, tapering, darker at the foot. */
  blade(x: number, y: number, a: number, len: number, wid: number, col: string, z: number, bend: number) {
    const x1 = x + Math.cos(a) * len * 0.55, y1 = y + Math.sin(a) * len * 0.55, x2 = x + Math.cos(a + bend) * len, y2 = y + Math.sin(a + bend) * len;
    this.at(x, y, len + 2, (g, px, py, height) => {
      const ox = px - x, oy = py - y;
      g.strokeStyle = height ? grey(z) : col;
      g.lineWidth = wid;
      g.beginPath();
      g.moveTo(px, py);
      g.quadraticCurveTo(x1 + ox, y1 + oy, x2 + ox, y2 + oy);
      g.stroke();
    });
  }
  /** A stone: an irregular polygon, domed in the height picture. */
  stone(x: number, y: number, r: number, R: () => number, col: [number, number, number], z: number) {
    const n = 6 + ((R() * 4) | 0), pts: [number, number][] = [], sq = 0.65 + 0.35 * R(), rot = R() * 6.283;
    for (let k = 0; k < n; k++) { const a = (k / n) * 6.283 + (R() - 0.5) * 0.5, q = r * (0.78 + 0.3 * R()), u = Math.cos(a) * q, v = Math.sin(a) * q * sq; pts.push([u * Math.cos(rot) - v * Math.sin(rot), u * Math.sin(rot) + v * Math.cos(rot)]); }
    this.at(x, y, r * 1.3, (g, px, py, height) => {
      g.beginPath();
      pts.forEach(([u, v], k) => (k ? g.lineTo(px + u, py + v) : g.moveTo(px + u, py + v)));
      g.closePath();
      if (height) {
        const q = g.createRadialGradient(px - r * 0.15, py - r * 0.15, r * 0.1, px, py, r * 1.08);
        q.addColorStop(0, grey(z)); q.addColorStop(0.62, grey(z * 0.93)); q.addColorStop(1, grey(z * 0.55));
        g.fillStyle = q;
      } else {
        // worn round on top, dull at the foot where it sits in the earth
        const q = g.createRadialGradient(px - r * 0.2, py - r * 0.2, r * 0.05, px, py, r * 1.05), [a, b, l] = col;
        q.addColorStop(0, hsl(a, b, l * 1.08)); q.addColorStop(0.6, hsl(a, b, l)); q.addColorStop(1, hsl(a, b, l * 0.72));
        g.fillStyle = q;
      }
      g.fill();
      if (r < 5 || height) return;
      // broken faces: a lighter and a darker plane
      g.save(); g.clip();
      for (let k = 0; k < 3; k++) {
        const a = rot + k * 2.1, d = r * (0.25 + 0.2 * k);
        g.fillStyle = k & 1 ? 'rgba(0,0,0,.13)' : 'rgba(255,250,240,.10)';
        g.beginPath(); g.moveTo(px + Math.cos(a) * d, py + Math.sin(a) * d); g.lineTo(px + Math.cos(a + 0.9) * r * 1.6, py + Math.sin(a + 0.9) * r * 1.6); g.lineTo(px + Math.cos(a - 0.8) * r * 1.6, py + Math.sin(a - 0.8) * r * 1.6); g.closePath(); g.fill();
      }
      g.restore();
    });
  }
}

/** Tileable value noise. */
function noise(x: number, y: number, per: number, s: number) {
  const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const h = (a: number, b: number) => hash2(((a % per) + per) % per, ((b % per) + per) % per, s);
  return lerp(lerp(h(xi, yi), h(xi + 1, yi), u), lerp(h(xi, yi + 1), h(xi + 1, yi + 1), u), v);
}
function fbm(x: number, y: number, per: number, oct: number, s: number, ridge = false) {
  let a = 0, w = 0.5, t = 0;
  for (let i = 0; i < oct; i++) {
    let n = noise(x * per, y * per, per, s + i);
    if (ridge) n = 1 - Math.abs(n * 2 - 1);
    a += n * w; t += w; w *= 0.52; per *= 2;
  }
  return a / t;
}

/** Tileable cells, `nx` by `ny`: height of the tilted face at a point, its tone, and the distance to the next edge. */
function blocks(nx: number, ny: number, s: number) {
  const n = nx * ny, cx = new Float32Array(n), cy = new Float32Array(n), ch = new Float32Array(n), tx = new Float32Array(n), ty = new Float32Array(n), tone = new Float32Array(n), out = { h: 0, tone: 0, gap: 0 };
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, o = (j & 1) * 0.5;
    cx[k] = 0.5 + o * 0.6 + (hash2(i, j, s) - 0.5) * 0.7; cy[k] = 0.5 + (hash2(i, j, s + 1) - 0.5) * 0.7;
    ch[k] = hash2(i, j, s + 2); tx[k] = (hash2(i, j, s + 3) - 0.5) * 0.9; ty[k] = (hash2(i, j, s + 4) - 0.35) * 0.9; tone[k] = hash2(i, j, s + 5);
  }
  return (u: number, v: number) => {
    const x = u * nx, y = v * ny, xi = Math.floor(x), yi = Math.floor(y);
    let f1 = 9, f2 = 9, id = 0, dx1 = 0, dy1 = 0;
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const k = (((yi + j) % ny) + ny) % ny * nx + (((xi + i) % nx) + nx) % nx, dx = x - xi - i - cx[k], dy = y - yi - j - cy[k], d = Math.sqrt(dx * dx + dy * dy);
      if (d < f1) { f2 = f1; f1 = d; id = k; dx1 = dx; dy1 = dy; } else if (d < f2) f2 = d;
    }
    out.h = clamp(ch[id] * 0.75 + 0.12 + dx1 * tx[id] + dy1 * ty[id], 0, 1);
    out.tone = tone[id];
    out.gap = f2 - f1;
    return { h: out.h, tone: out.tone, gap: out.gap };
  };
}

/** Colour by noise fields; used for rock, snow, sand and asphalt. */
function field(S: number, f: (u: number, v: number) => [number, number, number, number]) {
  const c = new Float32Array(S * S * 3), h = new Float32Array(S * S);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const o = y * S + x, q = f(x / S, y / S);
    c[o * 3] = q[0]; c[o * 3 + 1] = q[1]; c[o * 3 + 2] = q[2]; h[o] = q[3];
  }
  return { c, h };
}

function read(p: Painter) {
  const S = p.S, a = p.c.getImageData(0, 0, S, S).data, b = p.h.getImageData(0, 0, S, S).data, c = new Float32Array(S * S * 3), h = new Float32Array(S * S);
  for (let o = 0; o < h.length; o++) {
    for (let k = 0; k < 3; k++) c[o * 3 + k] = Math.pow(a[o * 4 + k] / 255, 2.2);
    h[o] = b[o * 4] / 255;
  }
  return { c, h };
}

function make(name: (typeof LAYERS)[number], S: number): { c: Float32Array; h: Float32Array; bump: number } {
  const R = rng(name.length * 131 + name.charCodeAt(1)), k = S / 512, area = k * k;
  switch (name) {
    case 'turf': {
      const p = new Painter(S, hsl(74, 30, 17), 0.12), n = 21000 * area;
      for (let i = 0; i < n; i++) {
        const q = i / n, x = R() * S, y = R() * S, dry = R() < 0.09, l = lerp(17, 45, q) * (0.8 + 0.4 * R());
        p.blade(x, y, R() * 6.283, (12 + 22 * R()) * k, (1.2 + 1.1 * R()) * k, dry ? hsl(52 + 8 * R(), 34, l * 1.25) : hsl(76 + 20 * R(), 32 + 14 * R(), l), 0.2 + 0.75 * q, (R() - 0.5) * 1.3);
      }
      return { ...read(p), bump: 2.2 };
    }
    case 'meadow': {
      const p = new Painter(S, hsl(78, 34, 14), 0.08), n = 1150 * area;
      for (let i = 0; i < n; i++) {
        const q = i / n, x = R() * S, y = R() * S, tuft = 13 + 12 * R(), hue = 74 + 26 * R(), l = lerp(16, 42, q);
        const wide = R() < 0.24; // rosettes of broad leaves between the grass
        for (let b = 0; b < tuft; b++) {
          const a = R() * 6.283, len = (wide ? 14 + 12 * R() : 18 + 34 * R()) * k;
          p.blade(x + (R() - 0.5) * 12 * k, y + (R() - 0.5) * 12 * k, a, len, (wide ? 4.5 + 3 * R() : 1.3 + 1.2 * R()) * k, hsl(hue + (R() - 0.5) * 14, wide ? 36 : 30 + 14 * R(), l * (0.7 + 0.6 * R())), 0.15 + 0.7 * q + 0.12 * (b / tuft), (R() - 0.5) * 1.1);
        }
      }
      return { ...read(p), bump: 2.8 };
    }
    case 'litter': {
      const p = new Painter(S, hsl(30, 28, 14), 0.25);
      for (let i = 0; i < 420 * area; i++) { const x = R() * S, y = R() * S, r = (8 + 26 * R()) * k; p.at(x, y, r, (g, px, py, h) => { g.fillStyle = h ? 'rgba(130,130,130,.10)' : `hsla(${78 + 20 * R()},34%,${13 + 9 * R()}%,.28)`; g.beginPath(); g.arc(px, py, r, 0, 7); g.fill(); }); } // moss
      for (let i = 0; i < 12000 * area; i++) { const q = i / (12000 * area); p.blade(R() * S, R() * S, R() * 6.283, (6 + 11 * R()) * k, (1 + 0.6 * R()) * k, hsl(20 + 18 * R(), 34 + 14 * R(), lerp(12, 32, q) * (0.75 + 0.5 * R())), 0.25 + 0.3 * q, (R() - 0.5) * 0.4); }
      for (let i = 0; i < 520 * area; i++) { const x = R() * S, y = R() * S, a = R() * 6.283, l = (9 + 9 * R()) * k, w = l * (0.28 + 0.12 * R()), col = hsl(22 + 20 * R(), 40, 18 + 18 * R()); p.at(x, y, l, (g, px, py, h) => { g.fillStyle = h ? grey(0.6 + 0.25 * R()) : col; g.beginPath(); g.ellipse(px, py, l, w, a, 0, 7); g.fill(); }); }
      for (let i = 0; i < 110 * area; i++) p.blade(R() * S, R() * S, R() * 6.283, (30 + 70 * R()) * k, (2.2 + 2.4 * R()) * k, hsl(26, 22, 16 + 12 * R()), 0.95, (R() - 0.5) * 0.5);
      return { ...read(p), bump: 2.4 };
    }
    case 'stones': {
      // earth and grit, with stones that lie together in drifts and leave other patches almost bare
      const p = new Painter(S, hsl(34, 12, 35), 0.12), drift = (x: number, y: number) => smoothstep(0.36, 0.66, fbm(x / S, y / S, 5, 3, 19));
      for (let i = 0; i < 11000 * area; i++) p.stone(R() * S, R() * S, (0.9 + 1.9 * R()) * k, R, [34, 9, 30 + 26 * R()], 0.16 + 0.12 * R());
      for (const [n, r0, r1, z, dark] of [[2300, 2.4, 5, 0.34, 34], [640, 5, 9, 0.55, 32], [80, 8, 16, 0.85, 29]] as const) for (let i = 0; i < n * area; i++) {
        const x = R() * S, y = R() * S, d = drift(x, y);
        if (R() > 0.12 + 0.88 * d) continue;
        p.stone(x, y, lerp(r0, r1, R() * R()) * k, R, [30 + 16 * R(), 6 + 6 * R(), dark + 20 * R()], z * (0.8 + 0.2 * R()));
      }
      const o = read(p);
      for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const q = 0.82 + 0.36 * fbm(x / S, y / S, 32, 3, 7), i = (y * S + x) * 3; o.c[i] *= q; o.c[i + 1] *= q; o.c[i + 2] *= q; }
      return { ...o, bump: 3.6 };
    }
    case 'rock': {
      // Craggy ribs, beds of uneven thickness that stand out or fall back, broken faces, water stains.
      const big = blocks(4, 7, 101), mid = blocks(11, 17, 202), beds = 9;
      const o = field(S, (u, v) => {
        const q = fbm(u, v, 4, 4, 3) - 0.5, r = fbm(u, v, 7, 4, 13) - 0.5, x = u + 0.16 * q + 0.03 * r, y = v + 0.10 * r + 0.05 * q;
        const A = big(x, y), B = mid(x + 0.02 * r, y), rib = fbm(x, y * 1, 5, 6, 41, true), grain = fbm(u, v, 64, 2, 51);
        const b0 = y * beds + 0.35 * (noise(u * 9, v * 3, 9, 77) - 0.5), bi = Math.floor(b0), bf = b0 - bi, k = ((bi % beds) + beds) % beds;
        const ledge = hash2(k, 7, 5) * smoothstep(0, 0.12, bf) * (1 - 0.35 * bf), joint = smoothstep(0.05, 0, bf) * 0.8;
        const crack = Math.max(joint * smoothstep(0.35, 0.7, noise(u * 6, v * 6, 6, 91)), 0.6 * smoothstep(0.05, 0, A.gap) * smoothstep(0.4, 0.75, A.tone));
        const h = clamp(0.40 * rib + 0.20 * ledge + 0.24 * A.h + 0.12 * B.h + 0.05 * grain - 0.10 * crack, 0, 1);
        const streak = fbm(x, v * 0.25 + 0.5, 12, 3, 61) - 0.5, stain = fbm(u, v, 3, 4, 71) - 0.5;
        const l = (0.80 + 0.30 * (rib - 0.5) + 0.10 * A.tone + 0.07 * B.tone + 0.42 * streak + 0.40 * stain + 0.22 * (grain - 0.5)) * (1 - 0.38 * crack), warm = stain * 1.6 + (A.tone - 0.5) * 0.4;
        return [l * (1 + 0.15 * warm), l, l * (1 - 0.2 * warm), h];
      });
      return { ...o, bump: 15 };
    }
    case 'snow': return { ...field(S, (u, v) => { const r = fbm(u + 0.05 * noise(u * 4, v * 4, 4, 2), v, 6, 4, 81), g = noise(u * 256, v * 256, 256, 5), l = 0.95 + 0.05 * r + 0.04 * (g - 0.5); return [l, l, l * 1.01, r * 0.9 + g * 0.05]; }), bump: 2.2 };
    case 'sand': return { ...field(S, (u, v) => {
      const w = u + 0.05 * Math.sin((v + noise(u * 3, v * 3, 3, 4) * 0.2) * 6.283 * 2), rip = 0.5 + 0.5 * Math.sin(w * 6.283 * 22 + 3 * fbm(u, v, 4, 3, 13)), g = noise(u * 256, v * 256, 256, 6), l = 0.88 + 0.12 * rip + 0.16 * (g - 0.5);
      return [l, l * (0.99 + 0.02 * g), l * 0.99, rip * 0.65 + 0.12 * g];
    }), bump: 1.6 };
    default: return { ...field(S, (u, v) => {
      const g = noise(u * 256, v * 256, 256, 8), g2 = noise(u * 128, v * 128, 128, 9), m = fbm(u, v, 4, 4, 17), crack = Math.pow(1 - Math.min(1, Math.abs(fbm(u, v, 3, 4, 23) - 0.5) * 46), 2) * smoothstep(0.52, 0.66, fbm(u, v, 3, 3, 29)), l = (0.86 + 0.20 * (g - 0.5) + 0.16 * (g2 - 0.5) + 0.16 * (m - 0.5)) * (1 - 0.22 * crack);
      return [l, l, l * 1.01, clamp(0.5 + 0.3 * (g - 0.5) + 0.25 * (g2 - 0.5) - 0.2 * crack, 0, 1)];
    }), bump: 1.3 };
  }
}

/** Uneven ground between the size of a hand and a few metres: slope x, slope z, height. */
function hummocks(S: number, out: Uint8Array) {
  const h = new Float32Array(S * S);
  let lo = 9, hi = -9, sum = 0;
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const v = (h[y * S + x] = fbm(x / S, y / S, 6, 5, 47)); lo = Math.min(lo, v); hi = Math.max(hi, v); sum += v; }
  const mean = (sum / h.length - lo) / (hi - lo), gamma = Math.log(0.5) / Math.log(mean), step = Math.max(1, Math.round(0.011 * S));
  for (let i = 0; i < h.length; i++) h[i] = Math.pow((h[i] - lo) / (hi - lo), gamma);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const o = y * S + x, v = h[o];
    out[o * 4] = clamp(Math.round((v - h[y * S + ((x + step) % S)] + 0.502) * 255), 0, 255);
    out[o * 4 + 1] = clamp(Math.round((v - h[((y + step) % S) * S + x] + 0.502) * 255), 0, 255);
    out[o * 4 + 2] = Math.round(v * 255);
    out[o * 4 + 3] = 255;
  }
}

/** Light and dark, relief from the slopes of the height, and openness from what stands around. */
function bake(c: Float32Array, h: Float32Array, bump: number, S: number, out: Uint8Array) {
  const N = S * S, lum = (o: number) => c[o * 3] * 0.2126 + c[o * 3 + 1] * 0.7152 + c[o * 3 + 2] * 0.0722, w = (i: number) => ((i % S) + S) % S;
  let mean = 0;
  for (let o = 0; o < N; o++) mean += lum(o) / N;
  const wide = h.slice(), t = new Float32Array(N), r = Math.max(2, Math.round(S / 100));
  for (let pass = 0; pass < 2; pass++) {
    for (let y = 0; y < S; y++) { let s = 0; for (let i = -r; i <= r; i++) s += wide[y * S + w(i)]; for (let x = 0; x < S; x++) { t[y * S + x] = s / (2 * r + 1); s += wide[y * S + w(x + r + 1)] - wide[y * S + w(x - r)]; } }
    for (let x = 0; x < S; x++) { let s = 0; for (let i = -r; i <= r; i++) s += t[w(i) * S + x]; for (let y = 0; y < S; y++) { wide[y * S + x] = s / (2 * r + 1); s += t[w(y + r + 1) * S + x] - t[w(y - r) * S + x]; } }
  }
  const k = bump * (S / 512);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const o = y * S + x, l = h[y * S + w(x - 1)], q = h[y * S + w(x + 1)], u = h[w(y - 1) * S + x], d = h[w(y + 1) * S + x];
    const nx = (l - q) * k, nz = (u - d) * k, m = 1 / Math.sqrt(nx * nx + nz * nz + 1);
    out[o * 4] = Math.round((nx * m * 0.5 + 0.5) * 255);
    out[o * 4 + 1] = Math.round((nz * m * 0.5 + 0.5) * 255);
    // square root keeps precision in the dark; 0.5 squared times four is one
    out[o * 4 + 2] = Math.round(clamp(Math.sqrt(lum(o) / mean) * 0.5, 0, 1) * 255);
    out[o * 4 + 3] = Math.round(clamp(0.78 + (h[o] - wide[o]) * 1.5, 0.2, 1) * 255);
  }
}
