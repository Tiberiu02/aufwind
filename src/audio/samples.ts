/** Short pieces of sound computed once and played many times: noise, cloth, steps, claps and bells. Plain arrays, no browser needed. */
import { TAU, rng, lerp } from '../core/math';

type Rnd = () => number;
export type Surface = 'grass' | 'snow' | 'sand' | 'rock';

const rms = (d: Float32Array) => { let e = 0; for (const v of d) e += v * v; return Math.sqrt(e / d.length); };
/** No offset, and a given loudness; peaks stay below one. */
function level(d: Float32Array, want: number) {
  let m = 0, top = 0;
  for (const v of d) m += v;
  m /= d.length;
  for (let i = 0; i < d.length; i++) d[i] -= m;
  const k = want / (rms(d) || 1);
  for (let i = 0; i < d.length; i++) top = Math.max(top, Math.abs((d[i] *= k)));
  if (top > 0.99) for (let i = 0; i < d.length; i++) d[i] *= 0.99 / top;
  return d;
}

/** Turns `d`, which is `fade` samples too long, into a loop without a seam; the power stays the same across it. */
function seam(d: Float32Array, fade: number) {
  const n = d.length - fade, out = d.slice(0, n);
  for (let i = 0; i < fade; i++) { const t = (i / fade) * (Math.PI / 2); out[i] = d[i] * Math.sin(t) + d[n + i] * Math.cos(t); }
  return out;
}

/** Equal power per octave, like wind and water; a loop. */
export function pink(rate: number, seconds: number, R: Rnd = Math.random) {
  const d = new Float32Array(Math.round((seconds + 0.25) * rate));
  let a = 0, b = 0, c = 0;
  for (let i = -4000; i < d.length; i++) {
    const w = R() * 2 - 1;
    a = 0.99765 * a + 0.099046 * w; b = 0.963 * b + 0.2965164 * w; c = 0.57 * c + 1.0526913 * w;
    if (i >= 0) d[i] = a + b + c + 0.1848 * w;
  }
  return level(seam(d, Math.round(0.25 * rate)), 0.22);
}

/** A tiny ringing click: what crackling cloth, snow and gravel are made of. */
function tick(d: Float32Array, rate: number, at: number, f: number, decay: number, g: number) {
  const o = Math.round(at * rate), n = Math.min(d.length - o, Math.round(decay * 6 * rate)), k = Math.exp(-1 / (decay * rate)), c = Math.cos((TAU * f) / rate), s = Math.sin((TAU * f) / rate);
  let x = g, y = 0;
  for (let i = 0; i < n; i++) { d[o + i] += y; const t = (x * c - y * s) * k; y = (x * s + y * c) * k; x = t; }
}

/** Filtered noise with a soft start, `rise` and `decay` in seconds; `lo` and `hi` bound the band. */
function puff(d: Float32Array, rate: number, R: Rnd, at: number, rise: number, decay: number, lo: number, hi: number, g: number) {
  const o = Math.round(at * rate), up = Math.max(1, Math.round(rise * rate)), n = Math.min(d.length - o, up + Math.round(decay * 6 * rate)), end = 0.004 * rate, kh = 1 - Math.exp((-TAU * hi) / rate), kl = 1 - Math.exp((-TAU * lo) / rate), kd = Math.exp(-1 / (decay * rate));
  let a = 0, a2 = 0, b = 0, e = 0;
  for (let i = 0; i < n; i++) {
    if (i <= up) { const u = i / up; e = g * u * (2 - u); } else e *= kd;
    a += kh * (R() * 2 - 1 - a); a2 += kh * (a - a2); b += kl * (a2 - b);
    d[o + i] += (a2 - b) * (n - i < end ? (e * (n - i)) / end : e);
  }
}

/** Nylon cloth and lines rubbing and crackling; a loop. */
export function cloth(rate: number, seconds = 4.7) {
  const R = rng(77), fade = 0.3, d = new Float32Array(Math.round((seconds + fade) * rate));
  let swell = 0.5, want = 0.5;
  for (let t = 0; t < seconds + fade - 0.05; ) {
    if (R() < 0.03) want = 0.25 + 0.75 * R();
    swell += (want - swell) * 0.06;
    tick(d, rate, t, 900 * 2 ** (R() * 2.7), 0.0005 + 0.0014 * R(), swell * (0.2 + 0.8 * R() ** 3));
    if (R() < 0.02) puff(d, rate, R, t, 0.03 + 0.04 * R(), 0.06, 400, 1900, 3.2 * swell * R());
    t += -Math.log(1 - R()) / (260 + 520 * swell);
  }
  return level(seam(d, Math.round(fade * rate)), 0.13);
}

/** A loose piece of wing beating in the wind, about eleven times a second and never quite in time; a loop. */
export function flaps(rate: number, seconds = 5.1) {
  const R = rng(5), fade = 0.12, d = new Float32Array(Math.round((seconds + fade) * rate));
  let g = 0.7;
  for (let t = 0.01; t < seconds + fade - 0.1; t += 0.09 * (0.62 + 0.76 * R())) {
    g = lerp(g, 0.35 + 0.65 * R(), 0.6);
    puff(d, rate, R, t, 0.004, 0.02 + 0.014 * R(), 160, 900 + 900 * g, 3 * g);
    for (let k = 0; k < 4; k++) tick(d, rate, t + 0.012 * R(), 1100 * 2 ** (R() * 1.8), 0.0012 + 0.002 * R(), 0.28 * g * R());
  }
  return level(seam(d, Math.round(fade * rate)), 0.16);
}

/** One foot on the ground. */
export function step(rate: number, on: Surface, seed: number) {
  const R = rng(seed * 31 + 7), d = new Float32Array(Math.round(0.26 * rate));
  puff(d, rate, R, 0, 0.004, on === 'rock' ? 0.016 : 0.03, 70, on === 'rock' ? 900 : 420, on === 'snow' ? 1.6 : 2.6);
  if (on === 'grass') { puff(d, rate, R, 0.004, 0.02 + 0.01 * R(), 0.028, 1100, 3600, 0.34); for (let k = 0; k < 7; k++) tick(d, rate, 0.01 + 0.07 * R(), 1800 * 2 ** (R() * 1.4), 0.001, 0.05 * R()); }
  else if (on === 'sand') puff(d, rate, R, 0.004, 0.022, 0.04, 400, 1900, 0.6);
  else if (on === 'rock') for (let k = 0; k < 22; k++) tick(d, rate, 0.002 + 0.11 * R() ** 1.6, 1500 * 2 ** (R() * 1.8), 0.0008 + 0.0014 * R(), 0.2 * R() ** 2);
  else for (let k = 0; k < 130; k++) tick(d, rate, 0.004 + 0.13 * R(), 700 * 2 ** (R() * 2.2), 0.0008 + 0.0015 * R(), 0.13 * R() ** 2);
  return level(d, on === 'grass' || on === 'sand' ? 0.1 : 0.066); // the ear is keener on crunching
}

/** People clapping, each with other hands and at another pace, until they tire. Two channels. */
export function applause(rate: number, people: number, seed: number) {
  const R = rng(seed), n = Math.round(6 * rate), L = new Float32Array(n), Q = new Float32Array(n), one = new Float32Array(Math.round(0.06 * rate));
  for (let p = 0; p < people; p++) {
    const pace = 0.19 + 0.07 * R(), f = 950 + 800 * R(), count = 13 + Math.floor(R() * 9), pan = people > 1 ? (p + 0.5) / people + (R() - 0.5) * 0.2 : 0.5, far = 0.55 + 0.45 * R();
    one.fill(0);
    for (const [t, g] of [[0, 0.5], [0.004 + 0.004 * R(), 0.7], [0.01 + 0.004 * R(), 1]]) puff(one, rate, R, t, 0.0007, 0.0065 + 0.004 * R(), f * 0.6, f * 1.7, g);
    let t = 0.25 + R() * 0.5;
    for (let i = 0; i < count; i++, t += pace * (0.92 + 0.16 * R())) {
      const o = Math.round(t * rate), g = far * (0.7 + 0.3 * R()) * Math.min(1, (count - i) / 6), l = g * Math.cos((pan * Math.PI) / 2), r = g * Math.sin((pan * Math.PI) / 2);
      for (let k = 0; k < one.length && o + k < n; k++) { L[o + k] += one[k] * l; Q[o + k] += one[k] * r; }
    }
  }
  return [L, Q];
}

/** Voices of a bell as ratio to its note, loudness and seconds until it is thirty decibels down. */
export type Voices = readonly (readonly [number, number, number])[];
/** Hum, prime, minor third, fifth, octave and what lies above: a cast church bell. */
export const CHURCH: Voices = [[0.5, 0.45, 3.2], [1, 0.7, 2.0], [1.003, 0.25, 1.9], [1.19, 0.6, 1.4], [1.5, 0.22, 0.9], [2, 0.8, 0.9], [2.67, 0.3, 0.45], [4.1, 0.18, 0.22]];
/** Small and cast, or hammered from sheet metal: the two bells cows wear. */
export const COWBELL: Voices = [[1, 1, 0.42], [1.48, 0.6, 0.3], [2.13, 0.45, 0.2], [2.71, 0.3, 0.14], [3.94, 0.2, 0.08]];
export const TRYCHEL: Voices = [[1, 1, 0.13], [1.34, 0.8, 0.1], [2.41, 0.5, 0.07], [3.2, 0.45, 0.05], [5.1, 0.3, 0.03]];

/** One stroke on a bell with the note `f`. */
export function bell(rate: number, f: number, voices: Voices) {
  const long = Math.max(...voices.map((v) => v[2])) * 2.2, d = new Float32Array(Math.round(long * rate));
  voices.forEach(([r, g, s]) => tick(d, rate, 0, f * r, s / 3.45, g));
  const soft = 0.0015 * rate, end = 0.1 * long * rate;
  let top = 0;
  for (let i = 0; i < d.length; i++) { d[i] *= Math.min(1, i / soft, (d.length - 1 - i) / end); top = Math.max(top, Math.abs(d[i])); }
  for (let i = 0; i < d.length; i++) d[i] *= 0.9 / top;
  return d;
}
