/**
 * Paints the foliage that the tree models carry: a spruce frond with its needles, larch tufts,
 * pine brushes, twigs full of leaves, a palm frond. Everything is drawn once, by a worker
 * (see leafpics.ts).
 */
import { rng } from '../../core/math';

type G = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Rand = () => number;

export const LEAF_SIZE = 512;
export interface Level { data: Uint8Array; width: number; height: number }

const col = (h: number, s: number, l: number) => `hsl(${h.toFixed(0)} ${s.toFixed(0)}% ${l.toFixed(1)}%)`;

function line(g: G, x0: number, y0: number, x1: number, y1: number) {
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.stroke();
}

/** A flat spray of needled twigs, stem on the left, tip on the right. */
function frond(g: G, x: number, y: number, w: number, h: number, R: Rand, o: { hue: number; sat: number; light: number; needle: number; gap: number; angle: number; layers: number }) {
  const mid = y + h / 2, wide = (t: number) => (0.10 + 0.9 * Math.pow(Math.max(0, 1 - t), 0.62) * Math.min(1, t / 0.16 + 0.25)) * h * 0.47;
  g.lineCap = 'round';
  for (let layer = 0; layer < o.layers; layer++) {
    const q = layer / Math.max(1, o.layers - 1); // dark twigs below, light ones on top
    for (let t = 0.02 + 0.01 * R(); t < 0.97; t += o.gap * (0.7 + 0.6 * R())) for (const side of [-1, 1]) {
      const len = wide(t) * (0.62 + 0.42 * R()) * (1 - 0.12 * q), a = side * (o.angle + (R() - 0.5) * 0.35) * (1 - 0.35 * t);
      let px = x + t * w, py = mid + (R() - 0.5) * 3, dir = a;
      const steps = Math.max(3, Math.round(len / 2.1));
      g.strokeStyle = col(28, 28, 13 + 8 * q);
      g.lineWidth = 1.3;
      const x0 = px, y0 = py;
      const pts: [number, number, number][] = [];
      for (let k = 0; k < steps; k++) {
        dir += -a * 0.013 + (R() - 0.5) * 0.05;
        px += Math.cos(dir) * (len / steps); py += Math.sin(dir) * (len / steps);
        if (px > x + w - 2) break;
        pts.push([px, py, dir]);
      }
      if (pts.length) line(g, x0, y0, pts[pts.length - 1][0], pts[pts.length - 1][1]);
      pts.forEach(([nx, ny, nd], k) => {
        const tip = k / pts.length;
        for (const s of [-1, 1]) {
          const na = nd + s * (0.75 + 0.35 * R()), nl = o.needle * (0.75 + 0.5 * R()) * (1 - 0.3 * tip);
          g.strokeStyle = col(o.hue + (R() - 0.5) * 16 - 10 * tip * q, o.sat + 10 * R(), o.light * (0.42 + 0.5 * q + 0.34 * tip * q) * (0.85 + 0.3 * R()));
          g.lineWidth = 1.1 + 0.5 * R();
          line(g, nx, ny, nx + Math.cos(na) * nl, ny + Math.sin(na) * nl);
        }
      });
    }
  }
  g.strokeStyle = col(26, 30, 20);
  g.lineWidth = 3;
  line(g, x, mid, x + w * 0.8, mid);
}

/** One leaf: a pointed oval with a lighter rib. */
function leaf(g: G, x: number, y: number, a: number, len: number, wid: number, h: number, s: number, l: number) {
  const c = Math.cos(a), sn = Math.sin(a), p = (u: number, v: number): [number, number] => [x + (u * c - v * sn), y + (u * sn + v * c)];
  g.beginPath();
  g.moveTo(...p(0, 0));
  g.quadraticCurveTo(...p(len * 0.45, wid), ...p(len, 0));
  g.quadraticCurveTo(...p(len * 0.45, -wid), ...p(0, 0));
  g.fillStyle = col(h, s, l);
  g.fill();
  g.beginPath();
  g.moveTo(...p(0, 0));
  g.quadraticCurveTo(...p(len * 0.45, wid), ...p(len, 0));
  g.fillStyle = col(h, s, l * 0.82);
  g.fill();
  g.strokeStyle = col(h - 8, s * 0.8, Math.min(70, l * 1.35));
  g.lineWidth = Math.max(0.7, wid * 0.12);
  line(g, ...p(0, 0), ...p(len * 0.9, 0));
}

/** A round clump of leafy twigs seen from outside the crown. */
function clump(g: G, cx: number, cy: number, r: number, R: Rand, o: { hue: number; sat: number; light: number; len: number; wid: number; count: number }) {
  g.lineCap = 'round';
  for (let k = 0; k < 9; k++) {
    const a = R() * 6.283, d = r * (0.5 + 0.35 * R());
    g.strokeStyle = col(28, 25, 16);
    g.lineWidth = 2.2;
    line(g, cx, cy, cx + Math.cos(a) * d, cy + Math.sin(a) * d);
  }
  // Leaves sit along twigs that reach outwards; dark ones behind, light ones in front.
  const per = 24, twigs = Math.round(o.count / per);
  for (let k = 0; k < twigs; k++) {
    const q = k / twigs, a0 = R() * 6.283, from = r * (0.02 + 0.5 * R()), reach = r * (0.70 + 0.28 * R()) - from;
    let x = cx + Math.cos(a0) * from, y = cy + Math.sin(a0) * from, a = a0 + (R() - 0.5) * 1.5;
    const step = reach / per, tone = 0.84 + 0.32 * R(), hue = (R() - 0.5) * 12;
    for (let i = 0; i < per; i++) {
      a += (R() - 0.5) * 0.28;
      x += Math.cos(a) * step * 1.15; y += Math.sin(a) * step * 1.15;
      const len = o.len * (0.7 + 0.5 * R()) * (1 - 0.25 * (i / per));
      if (Math.hypot(x - cx, y - cy) + len * 1.5 > r) break;
      const off = (R() - 0.5) * o.len * 1.5, ox = -Math.sin(a) * off, oy = Math.cos(a) * off;
      leaf(g, x + ox, y + oy, a + (R() - 0.5) * 3.2, len, o.wid * (0.8 + 0.4 * R()), o.hue + hue + (R() - 0.5) * 12, o.sat + (R() - 0.5) * 14, o.light * (0.36 + 0.70 * q) * tone * (0.88 + 0.24 * R()));
    }
  }
}

/** The same clump in winter: branchlets that fork again and again. */
function twigs(g: G, cx: number, cy: number, r: number, R: Rand, arms: number) {
  g.lineCap = 'round';
  const grow = (x: number, y: number, a: number, len: number, wide: number, depth: number) => {
    const steps = 5;
    for (let k = 0; k < steps; k++) {
      a += (R() - 0.5) * 0.34;
      const nx = x + Math.cos(a) * len / steps, ny = y + Math.sin(a) * len / steps;
      if (Math.hypot(nx - cx, ny - cy) > r) return;
      g.strokeStyle = col(24 + 8 * R(), 12 + 8 * R(), 20 + 16 * R());
      g.lineWidth = wide * (1 - (0.4 * k) / steps);
      line(g, x, y, nx, ny);
      x = nx; y = ny;
      if (depth > 0 && k > 0) for (const s of [-1, 1]) if (R() < 0.6) grow(x, y, a + s * (0.5 + 0.5 * R()), len * (0.42 + 0.25 * R()), wide * 0.6, depth - 1);
    }
  };
  for (let k = 0; k < arms; k++) { const a = (k / arms) * 6.283 + R() * 0.4; grow(cx + Math.cos(a) * r * 0.05, cy + Math.sin(a) * r * 0.05, a, r * (0.75 + 0.3 * R()), 3.6, 2); }
}

/** Long needles in star-shaped brushes. */
function brushes(g: G, cx: number, cy: number, r: number, R: Rand, o: { hue: number; sat: number; light: number; len: number; count: number }) {
  g.lineCap = 'round';
  for (let k = 0; k < o.count; k++) {
    const q = k / o.count, a = R() * 6.283, d = Math.sqrt(R()) * r * 0.74, x = cx + Math.cos(a) * d, y = cy + Math.sin(a) * d;
    g.strokeStyle = col(26, 30, 16 + 8 * q);
    g.lineWidth = 2;
    line(g, x, y, x - Math.cos(a) * 14, y - Math.sin(a) * 14);
    for (let i = 0; i < 26; i++) {
      const na = R() * 6.283, l = o.len * (0.6 + 0.5 * R());
      g.strokeStyle = col(o.hue + (R() - 0.5) * 14, o.sat + 10 * R(), o.light * (0.4 + 0.62 * q) * (0.8 + 0.4 * R()));
      g.lineWidth = 1.2;
      line(g, x, y, x + Math.cos(na) * l, y + Math.sin(na) * l);
    }
  }
}

/** A feather-shaped palm leaf along x. */
function palmLeaf(g: G, x: number, y: number, w: number, h: number, R: Rand) {
  const mid = y + h / 2;
  g.lineCap = 'round';
  // single leaflets with air between them, some broken by the wind
  for (let t = 0.14; t < 0.985; t += 0.0165) for (const s of [-1, 1]) {
    if (R() < 0.05) continue;
    const len = h * 0.48 * Math.sin(Math.PI * Math.min(1, 0.2 + t * 0.84)) ** 0.7 * (0.82 + 0.18 * R()), a = s * (1.08 - 0.62 * t + 0.16 * (R() - 0.5)), px = x + t * w;
    const x1 = Math.min(x + w - 1, px + Math.cos(a) * len), y1 = mid + Math.sin(a) * len, wide = 2.2 + 1.2 * R(), nx = -Math.sin(a) * wide, ny = Math.cos(a) * wide;
    g.fillStyle = col(88 + 16 * R(), 34 + 12 * R(), 15 + 15 * R());
    g.beginPath(); g.moveTo(px, mid); g.lineTo(px + (x1 - px) * 0.35 + nx, mid + (y1 - mid) * 0.35 + ny); g.lineTo(x1, y1); g.lineTo(px + (x1 - px) * 0.35 - nx, mid + (y1 - mid) * 0.35 - ny); g.closePath(); g.fill();
  }
  g.strokeStyle = col(64, 30, 30);
  g.lineWidth = 3;
  line(g, x, mid, x + w * 0.97, mid);
}

/** A tuft of grass seen from the side, rooted at the bottom edge. */
function tussock(g: G, x0: number, y1: number, w: number, h: number, R: Rand, seeds: number) {
  g.lineCap = 'round';
  const n = 120;
  for (let k = 0; k < n; k++) {
    const q = k / n, x = x0 + w * (0.22 + 0.56 * R()), lean = (x - x0 - w / 2) / w * 1.5 + (R() - 0.5) * 0.7, len = h * (0.35 + 0.58 * R()) * (1 - Math.abs(lean) * 0.25);
    const tx = Math.min(x0 + w - 3, Math.max(x0 + 3, x + Math.sin(lean) * len)), ty = y1 - Math.cos(lean) * len;
    const l = 20 + 34 * q, dry = R() < 0.12;
    g.lineWidth = 2.4 + 1.8 * R();
    const c = g.createLinearGradient(x, y1, tx, ty);
    c.addColorStop(0, col(dry ? 50 : 78, 30, l * 0.42)); c.addColorStop(1, col(dry ? 48 : 80 + 14 * R(), dry ? 34 : 36, l * (0.95 + 0.3 * R())));
    g.strokeStyle = c;
    g.beginPath(); g.moveTo(x, y1); g.quadraticCurveTo(x + Math.sin(lean) * len * 0.25, y1 - len * 0.62, tx, ty); g.stroke();
  }
  for (let k = 0; k < seeds; k++) {
    const x = x0 + w * (0.3 + 0.4 * R()), tx = x + (R() - 0.5) * w * 0.4, ty = y1 - h * (0.75 + 0.2 * R());
    g.strokeStyle = col(48, 30, 42); g.lineWidth = 1.6;
    line(g, x, y1, tx, ty);
    g.fillStyle = col(44, 34, 50);
    g.beginPath(); g.ellipse(tx, ty + 7, 3.2, 10, (tx - x) / h, 0, 7); g.fill();
  }
}

export type Species = 'spruce' | 'larch' | 'pine' | 'beech' | 'maple' | 'tropic' | 'palm' | 'shrub' | 'grass';

/**
 * Pictures are 512 px squares. Conifers hold two fronds one above the other, the others hold
 * four clumps in a 2 x 2 arrangement.
 */
function paint(sp: Species, g: G, bare: boolean) {
  const S = LEAF_SIZE, R = rng(sp.length * 977 + sp.charCodeAt(0) * 31);
  g.clearRect(0, 0, S, S);
  const four = (f: (cx: number, cy: number, r: number) => void) => { for (let k = 0; k < 4; k++) f(((k & 1) + 0.5) * S / 2, ((k >> 1) + 0.5) * S / 2, S / 4 - 4); };
  if (bare && sp === 'larch') for (let k = 0; k < 2; k++) frond(g, 2, k * S / 2 + 3, S - 6, S / 2 - 6, R, { hue: 28, sat: 16, light: 24, needle: 1.6, gap: 0.05, angle: 0.98, layers: 2 });
  else if (bare) four((x, y, r) => twigs(g, x, y, r, R, x < y ? 5 : x > y ? 6 : 9));
  else if (sp === 'spruce') for (let k = 0; k < 2; k++) frond(g, 2, k * S / 2 + 3, S - 6, S / 2 - 6, R, { hue: 104, sat: 26, light: 30, needle: 8, gap: 0.021, angle: 0.92, layers: 4 });
  else if (sp === 'larch') for (let k = 0; k < 2; k++) frond(g, 2, k * S / 2 + 3, S - 6, S / 2 - 6, R, { hue: 88, sat: 36, light: 42, needle: 6.5, gap: 0.036, angle: 0.98, layers: 3 });
  else if (sp === 'pine') four((x, y, r) => brushes(g, x, y, r, R, { hue: 96, sat: 26, light: 32, len: 34, count: 46 }));
  else if (sp === 'beech') four((x, y, r) => clump(g, x, y, r, R, { hue: 92, sat: 40, light: 36, len: 17, wid: 5.4, count: 1500 }));
  else if (sp === 'maple') four((x, y, r) => clump(g, x, y, r, R, { hue: 84, sat: 42, light: 41, len: 20, wid: 7.4, count: 1150 }));
  else if (sp === 'tropic') four((x, y, r) => clump(g, x, y, r, R, { hue: 104, sat: 42, light: 33, len: 27, wid: 7.4, count: 820 }));
  else if (sp === 'shrub') four((x, y, r) => clump(g, x, y, r, R, { hue: 80, sat: 30, light: 36, len: 14, wid: 4.2, count: 1400 }));
  else if (sp === 'grass') for (let k = 0; k < 4; k++) tussock(g, (k & 1) * S / 2 + 2, ((k >> 1) + 1) * S / 2 - 1, S / 2 - 4, S / 2 - 8, R, k * 2);
  else for (let k = 0; k < 2; k++) palmLeaf(g, 2, k * S / 2 + 3, S - 6, S / 2 - 6, R);
}

/**
 * Mip levels that keep trees from thinning out with distance: colours are averaged by opacity,
 * holes borrow their colour from the leaves around them, and each level keeps the share of
 * covered pixels of the original.
 */
export function leafLevels(sp: Species, bare = false): Level[] {
  const S = LEAF_SIZE, cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(S, S) : Object.assign(document.createElement('canvas'), { width: S, height: S });
  const g = cv.getContext('2d', { willReadFrequently: true }) as G;
  paint(sp, g, bare);
  const base = new Uint8Array(g.getImageData(0, 0, S, S).data.buffer.slice(0));
  const levels: Level[] = [{ data: base, width: S, height: S }];
  let covered = 0;
  for (let i = 3; i < base.length; i += 4) if (base[i] > 127) covered++;
  covered /= S * S;
  for (let n = S >> 1; n >= 1; n >>= 1) {
    const src = levels[levels.length - 1].data, m = n * 2, d = new Uint8Array(n * n * 4);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      let r = 0, gr = 0, b = 0, a = 0;
      for (let k = 0; k < 4; k++) {
        const o = ((y * 2 + (k >> 1)) * m + x * 2 + (k & 1)) * 4, w = src[o + 3] + 0.01;
        r += src[o] * w; gr += src[o + 1] * w; b += src[o + 2] * w; a += w;
      }
      const o = (y * n + x) * 4;
      d[o] = r / a; d[o + 1] = gr / a; d[o + 2] = b / a; d[o + 3] = Math.min(255, a / 4);
    }
    levels.push({ data: d, width: n, height: n });
  }
  // holes take the colour of the next smaller level
  for (let l = levels.length - 2; l >= 0; l--) {
    const { data: d, width: n } = levels[l], up = levels[l + 1];
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
      const o = (y * n + x) * 4;
      if (d[o + 3] > 8) continue;
      const q = ((y >> 1) * up.width + (x >> 1)) * 4;
      d[o] = up.data[q]; d[o + 1] = up.data[q + 1]; d[o + 2] = up.data[q + 2];
    }
  }
  for (let l = 1; l < levels.length; l++) {
    const { data: d } = levels[l], hist = new Uint32Array(256), n = d.length / 4;
    for (let i = 3; i < d.length; i += 4) hist[d[i]]++;
    let need = covered * n, t = 255;
    while (t > 1 && need > 0) need -= hist[t--];
    const k = 128 / Math.max(8, t);
    for (let i = 3; i < d.length; i += 4) d[i] = Math.min(255, d[i] * k);
  }
  return levels;
}
