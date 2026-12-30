/** A flight put into a link, so that a friend can fly against it: the course, the weather, the wing and the way it took. */
import { clamp } from '../core/math';
import type { Conditions } from '../sim/weather';
import { WINGS } from '../sim/wings';
import { RATE, SIZE, pack, unpack } from './ghost';

export type Course = 'race' | 'rings';
export interface Duel {
  course: Course;
  /** Seconds from take-off to the end of the course, and rings hit. */
  time: number;
  hits: number;
  wing: string;
  cond: Conditions;
  /** Way of the glider, as a ghost flies it. */
  path: string;
}

/** Metres per step, and a letter for the layout of the data. */
const STEP = 0.5, VERSION = 1, HEAD = 18;

const toText = (b: Uint8Array) => { let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const toBytes = (t: string) => { const s = atob(t.replace(/-/g, '+').replace(/_/g, '/')), b = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i); return b; };

/** Once a second one byte per axis is enough: a paraglider never gets further than 60 m in that time. */
export function encodeDuel(d: Duel): string {
  const v = unpack(d.path), n = Math.min(3600, Math.floor((v.length / SIZE - 1) / RATE)), out = new Uint8Array(HEAD + 6 + n * 3), w = new DataView(out.buffer), c = d.cond, u8 = (o: number, x: number) => w.setUint8(o, clamp(Math.round(x), 0, 255));
  u8(0, VERSION); u8(1, d.course === 'race' ? 0 : 1); u8(2, Math.max(0, WINGS.findIndex((x) => x.id === d.wing))); u8(3, d.hits);
  w.setUint16(4, clamp(Math.round(d.time * 10), 0, 65535)); w.setUint16(6, clamp(Math.round(c.dayOfYear), 1, 366));
  u8(8, c.time * 10); u8(9, c.windDir / 2); u8(10, c.windSpeed * 4); u8(11, c.thermals * 100); u8(12, c.base / 25); u8(13, (c.fog ?? 0) / 25); u8(14, c.clouds ? 1 : 0); u8(15, c.turbulence * 50); w.setUint16(16, n);
  const at = [0, 0, 0];
  for (let k = 0; k < 3; k++) { at[k] = Math.round(v[k] / 2 / STEP); w.setInt16(HEAD + k * 2, at[k]); }
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) {
    // what one step loses the next one makes up for
    const q = clamp(Math.round(v[(i + 1) * RATE * SIZE + k] / 2 / STEP) - at[k], -127, 127);
    at[k] += q;
    w.setInt8(HEAD + 6 + i * 3 + k, q);
  }
  return toText(out);
}

export function decodeDuel(text: string): Duel | null {
  try {
    const b = toBytes(text), w = new DataView(b.buffer), n = w.getUint16(16);
    if (b[0] !== VERSION || b.length !== HEAD + 6 + n * 3 || n < 3 || !WINGS[b[2]]) return null;
    const p: number[][] = [[0, 1, 2].map((k) => w.getInt16(HEAD + k * 2) * STEP)];
    for (let i = 0; i < n; i++) p.push([0, 1, 2].map((k) => p[i][k] + w.getInt8(HEAD + 6 + i * 3 + k) * STEP));
    const cond: Conditions = { dayOfYear: clamp(w.getUint16(6), 1, 366), time: b[8] / 10, windDir: b[9] * 2, windSpeed: b[10] / 4, thermals: b[11] / 100, base: b[12] * 25, clouds: b[14] === 1, turbulence: b[15] / 50 };
    if (b[13]) cond.fog = b[13] * 25;
    return { course: b[1] ? 'rings' : 'race', hits: b[3], time: w.getUint16(4) / 10, wing: WINGS[b[2]].id, cond, path: fly(p) };
  } catch { return null; }
}

/** The way between the points, with the bank a glider needs for its turns. */
function fly(p: number[][]): string {
  const n = p.length, out = new Int16Array(((n - 1) * RATE + 1) * SIZE), P = (i: number) => p[clamp(i, 0, n - 1)];
  // steps of half a metre make the way a little rough
  const soft = p.map((_, i) => [0, 1, 2].map((k) => (P(i - 1)[k] + 2 * P(i)[k] + P(i + 1)[k]) / 4)), S = (i: number) => soft[clamp(i, 0, n - 1)];
  let bank = 0;
  for (let f = 0; f <= (n - 1) * RATE; f++) {
    const i = Math.min(n - 2, Math.floor(f / RATE)), t = f / RATE - i, a = S(i - 1), b = S(i), c = S(i + 1), d = S(i + 2);
    const at = (k: number) => b[k] + 0.5 * t * (c[k] - a[k] + t * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + t * (3 * (b[k] - c[k]) + d[k] - a[k])));
    const v = (k: number) => 0.5 * (c[k] - a[k] + 2 * t * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) + 3 * t * t * (3 * (b[k] - c[k]) + d[k] - a[k]));
    const acc = (k: number) => 2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + 3 * t * (3 * (b[k] - c[k]) + d[k] - a[k]);
    const vx = v(0), vz = v(2), s = Math.max(2, Math.hypot(vx, vz)), h = Math.atan2(vx, -vz);
    // to the right positive, as seen by the pilot
    bank += (clamp(Math.atan2((acc(2) * vx - acc(0) * vz) / s, 9.81), -1.1, 1.1) - bank) * 0.5;
    const o = f * SIZE, ch = Math.cos(-h / 2), sh = Math.sin(-h / 2), cb = Math.cos(-bank / 2), sb = Math.sin(-bank / 2);
    out[o] = Math.round(at(0) * 2); out[o + 1] = Math.round(at(1) * 2); out[o + 2] = Math.round(at(2) * 2);
    // heading about the vertical, then bank about the direction of flight
    const q = [sh * sb, sh * cb, ch * sb, ch * cb];
    for (let k = 0; k < 4; k++) out[o + 3 + k] = Math.round(q[k] * 32767);
  }
  return pack(out);
}
