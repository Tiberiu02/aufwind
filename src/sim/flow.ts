/**
 * Wind over real terrain.
 *
 * For a uniform wind U, linear potential-flow theory gives the disturbance caused by terrain
 * h(x, z) in closed form for every wave number k:  w = i (k.U) h e^(-|k| y),
 * u = k (k.U) / |k| h e^(-|k| y). Broad mountains disturb the air far up, small bumps only
 * close to the ground, windward slopes rise, lee slopes sink and crests speed up, which is
 * ridge lift as pilots know it. The fields are linear in U, so two solves (one per axis) cover
 * every wind direction and strength.
 */

/** Heights above ground of the solved layers, m. */
export const LEVELS = [0, 25, 60, 120, 220, 400, 700, 1150, 1800, 2800];
export const FIELDS = 5; // w for unit east wind, w for unit south wind, uu, uv, vv

/** In-place radix-2 complex FFT of length n (power of two). */
class FFT {
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rev: Uint32Array;
  constructor(readonly n: number) {
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    const bits = Math.log2(n);
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
  }
  /** sign = -1 forward, +1 inverse (unscaled). */
  run(re: Float64Array, im: Float64Array, sign: number) {
    const { n, rev, cos, sin } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const h = len >> 1, step = n / len;
      for (let i = 0; i < n; i += len) for (let k = 0, m = 0; k < h; k++, m += step) {
        const c = cos[m], s = sign * sin[m], a = i + k, b = a + h;
        const xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
      }
    }
  }
}

function fft2(f: FFT, re: Float64Array, im: Float64Array, sign: number) {
  const n = f.n, a = new Float64Array(n), b = new Float64Array(n);
  for (let j = 0; j < n; j++) {
    a.set(re.subarray(j * n, j * n + n)); b.set(im.subarray(j * n, j * n + n));
    f.run(a, b, sign);
    re.set(a, j * n); im.set(b, j * n);
  }
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) { a[j] = re[j * n + i]; b[j] = im[j * n + i]; }
    f.run(a, b, sign);
    for (let j = 0; j < n; j++) { re[j * n + i] = a[j]; im[j * n + i] = b[j]; }
  }
}

/** Solve the disturbance fields for an n x n height grid with the given cell size. */
export function solveFlow(h: Float32Array, n: number, cell: number): Float32Array {
  const f = new FFT(n), N = n * n;
  const re = new Float64Array(N), im = new Float64Array(N);
  let mean = 0;
  for (let i = 0; i < N; i++) mean += h[i];
  mean /= N;
  // Fade to the mean at the rim: the transform assumes the terrain repeats.
  const rim = Math.max(4, n >> 3);
  const win = (i: number) => {
    const d = Math.min(i, n - 1 - i) / rim;
    return d >= 1 ? 1 : d * d * (3 - 2 * d);
  };
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) re[j * n + i] = (h[j * n + i] - mean) * win(i) * win(j);
  fft2(f, re, im, -1);

  const out = new Float32Array(LEVELS.length * FIELDS * N);
  const dk = (2 * Math.PI) / (n * cell);
  const ar = new Float64Array(N), ai = new Float64Array(N);
  const smooth = cell * 0.55; // very short waves are noise for this theory
  // Two real fields fit in one complex transform.
  const pairs: [number, number][] = [[0, 1], [2, 3], [4, -1]];
  for (let l = 0; l < LEVELS.length; l++) {
    const y = LEVELS[l];
    for (const [p, q] of pairs) {
      for (let j = 0; j < n; j++) {
        const kz = (j < n / 2 ? j : j - n) * dk;
        for (let i = 0; i < n; i++) {
          const kx = (i < n / 2 ? i : i - n) * dk;
          const o = j * n + i, k = Math.hypot(kx, kz);
          if (k === 0 || i === n / 2 || j === n / 2) { ar[o] = ai[o] = 0; continue; }
          const g = Math.exp(-k * y - (k * smooth) ** 2) / N;
          const hr = re[o] * g, hi = im[o] * g;
          // field value in spectral space for index c
          const spec = (c: number): [number, number] => {
            if (c === 0) return [-kx * hi, kx * hr]; // i kx h
            if (c === 1) return [-kz * hi, kz * hr];
            const m = c === 2 ? (kx * kx) / k : c === 3 ? (kx * kz) / k : (kz * kz) / k;
            return [m * hr, m * hi];
          };
          const [r1, i1] = spec(p);
          if (q >= 0) {
            const [r2, i2] = spec(q);
            ar[o] = r1 - i2; ai[o] = i1 + r2;
          } else { ar[o] = r1; ai[o] = i1; }
        }
      }
      fft2(f, ar, ai, 1);
      const a = (l * FIELDS + p) * N;
      for (let o = 0; o < N; o++) out[a + o] = ar[o];
      if (q >= 0) {
        const b = (l * FIELDS + q) * N;
        for (let o = 0; o < N; o++) out[b + o] = ai[o];
      }
    }
  }
  return out;
}

/** Sliding minimum or maximum over a (2r+1)^2 square. */
export function extremum(a: Float32Array, n: number, r: number, max: boolean): Float32Array {
  const s = max ? 1 : -1;
  const pass = (src: Float32Array, dst: Float32Array, stride: number, line: number) => {
    const q = new Int32Array(n);
    for (let l = 0; l < n; l++) {
      const base = l * line;
      let head = 0, tail = 0;
      for (let i = 0; i < n + r; i++) {
        if (i < n) {
          const v = src[base + i * stride] * s;
          while (tail > head && src[base + q[tail - 1] * stride] * s <= v) tail--;
          q[tail++] = i;
        }
        const c = i - r;
        if (c >= 0) {
          while (q[head] < c - r) head++;
          dst[base + c * stride] = src[base + q[head] * stride];
        }
      }
    }
  };
  const t = new Float32Array(n * n), o = new Float32Array(n * n);
  pass(a, t, 1, n);
  pass(t, o, n, 1);
  return o;
}

/** Box blur repeated to approximate a Gaussian of radius r cells. */
export function blur(a: Float32Array, n: number, r: number, times = 3): Float32Array {
  let src = a, dst = new Float32Array(n * n), alt = new Float32Array(n * n);
  const line = (s: Float32Array, d: Float32Array, stride: number, step: number) => {
    for (let l = 0; l < n; l++) {
      const b = l * step;
      let sum = 0;
      const at = (i: number) => s[b + Math.min(n - 1, Math.max(0, i)) * stride];
      for (let i = -r; i <= r; i++) sum += at(i);
      for (let i = 0; i < n; i++) {
        d[b + i * stride] = sum / (2 * r + 1);
        sum += at(i + r + 1) - at(i - r);
      }
    }
  };
  for (let k = 0; k < times; k++) {
    line(src, dst, 1, n);
    line(dst, alt, n, 1);
    src = alt;
    [dst, alt] = [alt === src ? dst : alt, alt === src ? new Float32Array(n * n) : dst];
  }
  return src;
}

export interface TerrainMaps {
  n: number;
  cell: number;
  /** Valley floor and ridge height around every point. */
  floor: Float32Array;
  ridge: Float32Array;
  /** Up-valley direction scaled 0..1 by how channelled the valley is. */
  valleyX: Float32Array;
  valleyZ: Float32Array;
}

/** Where valleys are, how deep, and which way they rise. */
export function analyse(h: Float32Array, n: number, cell: number): TerrainMaps {
  const r = Math.max(2, Math.round(1500 / cell));
  const floor = blur(extremum(h, n, r, false), n, Math.max(1, r >> 1));
  const ridge = blur(extremum(h, n, r, true), n, Math.max(1, r >> 1));
  const valleyX = new Float32Array(n * n), valleyZ = new Float32Array(n * n);
  const wide = blur(floor, n, r, 2);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const o = j * n + i;
    const a = wide[j * n + Math.max(0, i - 2)], b = wide[j * n + Math.min(n - 1, i + 2)];
    const c = wide[Math.max(0, j - 2) * n + i], d = wide[Math.min(n - 1, j + 2) * n + i];
    const gx = (b - a) / (4 * cell), gz = (d - c) / (4 * cell), g = Math.hypot(gx, gz);
    const depth = Math.min(1, Math.max(0, (ridge[o] - floor[o] - 250) / 900));
    const s = (depth * Math.min(1, g / 0.012)) / Math.max(1e-6, g);
    valleyX[o] = gx * s;
    valleyZ[o] = gz * s;
  }
  return { n, cell, floor, ridge, valleyX, valleyZ };
}

/**
 * Fraction of the sun's disc visible from every grid point, by marching each point towards the
 * sun over the terrain. Gives long evening shadows across valleys.
 */
export function sunVisibility(h: Float32Array, n: number, cell: number, sun: [number, number, number]): Uint8Array {
  const out = new Uint8Array(n * n);
  const hl = Math.hypot(sun[0], sun[2]);
  if (sun[1] <= -0.02) return out;
  if (hl < 1e-4) return out.fill(255);
  const dx = sun[0] / hl, dz = sun[2] / hl, slope = sun[1] / hl;
  let top = -Infinity;
  for (let i = 0; i < h.length; i++) if (h[i] > top) top = h[i];
  const soft = 0.012; // tangent of the penumbra, a little wider than the real sun
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const h0 = h[j * n + i] + 3;
    let vis = 1;
    for (let d = 1.2, step = 1; ; d += step, step = Math.min(6, step * 1.06)) {
      const y = h0 + d * cell * slope;
      if (y > top) break;
      const x = i + dx * d, z = j + dz * d;
      if (x < 0 || z < 0 || x >= n - 1 || z >= n - 1) break;
      const xi = x | 0, zi = z | 0, fx = x - xi, fz = z - zi, o = zi * n + xi;
      const g = (h[o] * (1 - fx) + h[o + 1] * fx) * (1 - fz) + (h[o + n] * (1 - fx) + h[o + n + 1] * fx) * fz;
      const v = (y - g) / (d * cell * soft) * 0.5 + 0.5;
      if (v < vis) { vis = v; if (vis <= 0) { vis = 0; break; } }
    }
    out[j * n + i] = vis * 255;
  }
  return out;
}
