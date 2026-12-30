/**
 * Physically based sky, computed on the CPU into a small lookup table (after Hillaire 2020,
 * "A Scalable and Production Ready Sky and Atmosphere Rendering Technique"): Rayleigh, Mie and
 * ozone, with multiple scattering. Every material reads the same table, so sky, haze, water
 * reflections and cloud light always agree. Lengths are in kilometres here.
 *
 * Light is followed at three wavelengths, 615, 540 and 450 nm, and only then turned into the red,
 * green and blue of a screen. Taking the one for the other makes noon skies turquoise and evenings
 * mauve. The matrix was fitted to the same sky computed at 23 wavelengths and seen through the
 * eye's response curves (error under 1 %); sunlight outside the air is (1, 1, 1).
 */
const RG = 6371, RT = 6471;
const HR = 8, HM = 1.2;
const BR = [8.673e-3, 14.590e-3, 30.254e-3];
const BMS = 3.996e-3, BMA = 0.444e-3;
/** Fine haze scatters blue a little more than red. */
const MC = [0.894, 1.019, 1.222];
const BO = [2.162e-3, 1.661e-3, 0.124e-3];
const toScreen = (o: { [k: number]: number }, i: number, a: number, b: number, c: number) => {
  o[i] = Math.max(0, 1.3434 * a - 0.3861 * b + 0.0234 * c);
  o[i + 1] = Math.max(0, -0.0256 * a + 1.0665 * b - 0.0478 * c);
  o[i + 2] = Math.max(0, -0.0179 * a - 0.0711 * b + 1.0895 * c);
};
const MIE_G = 0.78;
const ALBEDO = 0.22;

export const SKY_W = 128, SKY_H = 80;

export interface SkyRequest {
  /** Sine of the sun's elevation. */
  sunY: number;
  /** Observer altitude, m. */
  altitude: number;
  /** Aerosol multiplier: 1 = pristine, 10 = summer haze. */
  haze: number;
}

export interface SkyResult {
  /** SKY_W x SKY_H RGBA radiance, sun illuminance = 1. u: azimuth from the sun 0..pi, v: elevation. */
  lut: Float32Array;
  /** Transmittance of sunlight to the observer. */
  sun: [number, number, number];
  /** Irradiance from the sky on a level surface. */
  ambient: [number, number, number];
  req: SkyRequest;
}

const mieScaleAt = (h: number, haze: number) => haze * Math.exp(-h / HM);

/** Extinction at altitude h into `o`; returns nothing. */
function extinction(h: number, haze: number, o: number[]) {
  const r = Math.exp(-h / HR), m = mieScaleAt(h, haze), oz = Math.max(0, 1 - Math.abs(h - 25) / 15);
  const me = (BMS + BMA) * m;
  for (let c = 0; c < 3; c++) o[c] = BR[c] * r + MC[c] * me + BO[c] * oz;
}

const distTop = (r: number, mu: number) => -r * mu + Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + RT * RT));
const hitsGround = (r: number, mu: number) => mu < 0 && r * r * (mu * mu - 1) + RG * RG >= 0;

const TW = 64, TH = 32;
class Transmittance {
  readonly t = new Float32Array(TW * TH * 3);
  constructor(haze: number) {
    const e = [0, 0, 0];
    for (let j = 0; j < TH; j++) {
      const h = (j / (TH - 1)) ** 2 * (RT - RG), r = RG + h + 1e-3;
      for (let i = 0; i < TW; i++) {
        const mu = Transmittance.muOf(i / (TW - 1), r);
        const D = distTop(r, mu), n = 40;
        let a = 0, b = 0, c = 0, prev = 0;
        for (let k = 0; k < n; k++) {
          const s1 = ((k + 1) / n) ** 1.7 * D, s = (prev + s1) / 2, ds = s1 - prev;
          prev = s1;
          const rs = Math.sqrt(r * r + s * s + 2 * r * mu * s);
          extinction(Math.max(0, rs - RG), haze, e);
          a += e[0] * ds; b += e[1] * ds; c += e[2] * ds;
        }
        const o = (j * TW + i) * 3;
        this.t[o] = Math.exp(-a); this.t[o + 1] = Math.exp(-b); this.t[o + 2] = Math.exp(-c);
      }
    }
  }
  // mu from just below the geometric horizon to the zenith, dense near the horizon
  static muOf(u: number, r: number) {
    const m0 = -Math.sqrt(Math.max(0, 1 - (RG / r) ** 2));
    return m0 + (1 - m0) * u * u;
  }
  get(h: number, mu: number, o: number[]) {
    const r = RG + h;
    const m0 = -Math.sqrt(Math.max(0, 1 - (RG / r) ** 2));
    if (mu < m0 - 0.012) { o[0] = o[1] = o[2] = 0; return; }
    const fade = mu < m0 ? 1 - (m0 - mu) / 0.012 : 1; // the sun is a disc, not a point
    const u = Math.sqrt(Math.max(0, (mu - m0) / (1 - m0))) * (TW - 1);
    const v = Math.sqrt(Math.max(0, h) / (RT - RG)) * (TH - 1);
    const i = Math.min(TW - 2, u | 0), j = Math.min(TH - 2, v | 0), fu = u - i, fv = v - j;
    const t = this.t, a = (j * TW + i) * 3, b = a + TW * 3;
    for (let c = 0; c < 3; c++) {
      o[c] = fade * ((t[a + c] * (1 - fu) + t[a + 3 + c] * fu) * (1 - fv) + (t[b + c] * (1 - fu) + t[b + 3 + c] * fu) * fv);
    }
  }
}

const phaseR = (c: number) => (3 / (16 * Math.PI)) * (1 + c * c);
const phaseM = (c: number) => {
  const g = MIE_G, g2 = g * g;
  return ((3 / (8 * Math.PI)) * ((1 - g2) * (1 + c * c))) / ((2 + g2) * (1 + g2 - 2 * g * c) ** 1.5);
};

const MW = 16, MH = 10;
/** Isotropic multiple-scattering contribution per unit sun illuminance. */
function multiScatter(T: Transmittance, haze: number) {
  const out = new Float32Array(MW * MH * 3);
  const e = [0, 0, 0], ts = [0, 0, 0];
  const dirs = 6;
  for (let j = 0; j < MH; j++) for (let i = 0; i < MW; i++) {
    const h = 0.05 + (j / (MH - 1)) ** 2 * 60, r = RG + h, muS = (i / (MW - 1)) * 2 - 1;
    const sinS = Math.sqrt(1 - muS * muS);
    const L = [0, 0, 0], F = [0, 0, 0];
    for (let a = 0; a < dirs; a++) for (let b = 0; b < dirs; b++) {
      const mu = 1 - (2 * (a + 0.5)) / dirs, ph = (2 * Math.PI * (b + 0.5)) / dirs, st = Math.sqrt(1 - mu * mu);
      const ground = hitsGround(r, mu);
      const D = ground ? -r * mu - Math.sqrt(Math.max(0, r * r * (mu * mu - 1) + RG * RG)) : distTop(r, mu);
      const n = 14, tr = [1, 1, 1];
      let prev = 0;
      for (let k = 0; k < n; k++) {
        const s1 = ((k + 1) / n) ** 1.6 * D, s = (prev + s1) / 2, ds = s1 - prev;
        prev = s1;
        const rs = Math.sqrt(r * r + s * s + 2 * r * mu * s), hs = Math.max(0, rs - RG);
        const muSs = (r * muS + s * (mu * muS + st * sinS * Math.cos(ph))) / rs;
        extinction(hs, haze, e);
        T.get(hs, muSs, ts);
        const dr = Math.exp(-hs / HR), dm = BMS * mieScaleAt(hs, haze);
        for (let c = 0; c < 3; c++) {
          const sc = BR[c] * dr + MC[c] * dm, ex = Math.max(1e-9, e[c]), st1 = Math.exp(-ex * ds), int = (1 - st1) / ex;
          L[c] += tr[c] * sc * ts[c] * int * (1 / (4 * Math.PI));
          F[c] += tr[c] * sc * int;
          tr[c] *= st1;
        }
      }
      if (ground) {
        const rs = RG, muSs = (r * muS + D * (mu * muS + st * sinS * Math.cos(ph))) / rs;
        T.get(0, muSs, ts);
        for (let c = 0; c < 3; c++) L[c] += (tr[c] * ts[c] * Math.max(0, muSs) * ALBEDO) / Math.PI;
      }
    }
    const nd = dirs * dirs, o = (j * MW + i) * 3;
    for (let c = 0; c < 3; c++) out[o + c] = L[c] / nd / (1 - Math.min(0.96, F[c] / nd));
  }
  return (h: number, mu: number, o: number[]) => {
    const u = ((mu + 1) / 2) * (MW - 1), v = Math.sqrt(Math.min(1, Math.max(0, h) / 60)) * (MH - 1);
    const i = Math.min(MW - 2, u | 0), j = Math.min(MH - 2, v | 0), fu = u - i, fv = v - j;
    const a = (j * MW + i) * 3, b = a + MW * 3;
    for (let c = 0; c < 3; c++) o[c] = (out[a + c] * (1 - fu) + out[a + 3 + c] * fu) * (1 - fv) + (out[b + c] * (1 - fu) + out[b + 3 + c] * fu) * fv;
  };
}

/** Elevation angle for a row of the table; rows crowd towards the horizon. */
export const skyElevation = (v: number) => {
  const c = v * 2 - 1;
  return Math.sign(c) * c * c * (Math.PI / 2);
};

export function computeSky(req: SkyRequest): SkyResult {
  const { sunY, haze } = req;
  const h0 = Math.max(0.05, req.altitude / 1000), r0 = RG + h0;
  const T = new Transmittance(haze);
  const ms = multiScatter(T, haze);
  const sunC = Math.sqrt(Math.max(0, 1 - sunY * sunY));
  const lut = new Float32Array(SKY_W * SKY_H * 4);
  // cameras paint the glow of a low sun golden where it measures a pale green
  const low = Math.max(0, 1 - Math.max(0, sunY) / 0.22), warm = [1 + 0.09 * low, 1 - 0.035 * low, 1 - 0.05 * low];
  const e = [0, 0, 0], ts = [0, 0, 0], m = [0, 0, 0];
  const ambient: [number, number, number] = [0, 0, 0];

  for (let j = 0; j < SKY_H; j++) {
    const el = skyElevation((j + 0.5) / SKY_H), mu = Math.sin(el), st = Math.cos(el);
    const ground = hitsGround(r0, mu);
    const D = ground ? -r0 * mu - Math.sqrt(Math.max(0, r0 * r0 * (mu * mu - 1) + RG * RG)) : distTop(r0, mu);
    for (let i = 0; i < SKY_W; i++) {
      const x = (i + 0.5) / SKY_W, az = x * x * Math.PI, ca = Math.cos(az);
      const cosT = mu * sunY + st * sunC * ca;
      const pr = phaseR(cosT), pm = phaseM(cosT);
      const n = 30;
      let t0 = 1, t1 = 1, t2 = 1, L0 = 0, L1 = 0, L2 = 0, prev = 0;
      for (let k = 0; k < n; k++) {
        const s1 = ((k + 1) / n) ** 2 * D, s = prev + (s1 - prev) * 0.45, ds = s1 - prev;
        prev = s1;
        const rs = Math.sqrt(r0 * r0 + s * s + 2 * r0 * mu * s), hs = Math.max(0, rs - RG);
        const muS = (r0 * sunY + s * cosT) / rs;
        extinction(hs, haze, e);
        T.get(hs, muS, ts);
        ms(hs, muS, m);
        const dr = Math.exp(-hs / HR), dm = BMS * mieScaleAt(hs, haze);
        const S0 = (BR[0] * dr * pr + MC[0] * dm * pm) * ts[0] + (BR[0] * dr + MC[0] * dm) * m[0];
        const S1 = (BR[1] * dr * pr + MC[1] * dm * pm) * ts[1] + (BR[1] * dr + MC[1] * dm) * m[1];
        const S2 = (BR[2] * dr * pr + MC[2] * dm * pm) * ts[2] + (BR[2] * dr + MC[2] * dm) * m[2];
        const a0 = Math.exp(-e[0] * ds), a1 = Math.exp(-e[1] * ds), a2 = Math.exp(-e[2] * ds);
        L0 += (t0 * S0 * (1 - a0)) / Math.max(1e-9, e[0]);
        L1 += (t1 * S1 * (1 - a1)) / Math.max(1e-9, e[1]);
        L2 += (t2 * S2 * (1 - a2)) / Math.max(1e-9, e[2]);
        t0 *= a0; t1 *= a1; t2 *= a2;
      }
      const o = (j * SKY_W + i) * 4;
      toScreen(lut, o, L0, L1, L2);
      for (let c = 0; c < 3; c++) lut[o + c] *= warm[c];
      lut[o + 3] = 1;
      const dAz = ((2 * x) / SKY_W) * Math.PI * 2; // both halves
      if (el > 0) {
        const el0 = skyElevation(j / SKY_H), el1 = skyElevation((j + 1) / SKY_H);
        const wgt = mu * st * (el1 - el0) * dAz;
        for (let c = 0; c < 3; c++) ambient[c] += lut[o + c] * wgt;
      }
    }
  }
  T.get(h0, sunY, ts);
  const sun: [number, number, number] = [0, 0, 0];
  toScreen(sun, 0, ts[0], ts[1], ts[2]);
  return { lut, sun, ambient, req };
}

/** Direction to the sun (x east, y up, z south) for a place, day of year and local solar time in hours. */
export function sunDirection(lat: number, dayOfYear: number, solarTime: number): [number, number, number] {
  const phi = (lat * Math.PI) / 180;
  const decl = 0.40928 * Math.sin((2 * Math.PI * (dayOfYear - 80.5)) / 365.25);
  const H = ((solarTime - 12) / 12) * Math.PI;
  const y = Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(H);
  const x = -Math.cos(decl) * Math.sin(H);
  const north = Math.cos(phi) * Math.sin(decl) - Math.sin(phi) * Math.cos(decl) * Math.cos(H);
  const l = Math.hypot(x, y, north);
  return [x / l, y / l, -north / l];
}
