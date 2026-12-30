/** What friends tell each other about themselves, and how it is written. Nothing from outside gets further than this unchecked. */
import { clamp } from '../core/math';
import { LIVERIES } from '../game/liveries';
import type { Phase, Session } from '../game/session';
import { STRIPS } from '../sim/glider';
import type { Thermal } from '../sim/weather';
import { WINGS } from '../sim/wings';
import { Kind } from './room';

/** Another number means a game that writes differently: its people are left alone. */
export const VERSION = 1;
const SIZE = 64;
const PHASES: Phase[] = ['ready', 'inflate', 'run', 'fly', 'runout', 'landed', 'crashed', 'water', 'tree', 'line'];
export const LONGEST_NAME = 14;

/** A name fit to be shown: letters, digits and a few signs, in one short line. */
export function cleanName(x: unknown): string {
  if (typeof x !== 'string') return '';
  const t = x.slice(0, 200).normalize('NFC').replace(/[^\p{L}\p{M}\p{N} .,'’!?&+()-]/gu, '').replace(/\p{M}{3,}/gu, '').replace(/\s+/g, ' ').trim();
  return [...t].slice(0, LONGEST_NAME).join('').trim();
}

// ------------------------------------------------------------------------ the glider, many times a second

/** One moment of a glider. Metres, radians, seconds. */
export interface Moment {
  /** Clock of the one who flies, ms. */
  at: number;
  /** Counts the flights: between two of them nothing is joined. */
  flight: number;
  phase: Phase;
  smoke: boolean;
  paused: boolean;
  p: [number, number, number];
  /** Height over the ground where he is, which here may lie a little higher or lower. */
  above: number;
  q: [number, number, number, number];
  v: [number, number, number];
  w: [number, number, number];
  brakeL: number; brakeR: number; shift: number; bar: number; ears: number;
  inflation: number; run: number; vario: number; rough: number;
  pitch: number; heading: number; time: number;
  infl: number[];
}

export function momentOf(s: Session, at: number, flight: number, above: number, smoke: boolean, paused: boolean): Moment {
  const g = s.g;
  return {
    at, flight, phase: s.phase, smoke, paused, p: [g.pos[0], g.pos[1], g.pos[2]], above, q: [g.q[0], g.q[1], g.q[2], g.q[3]], v: [g.vel[0], g.vel[1], g.vel[2]], w: [g.w[0], g.w[1], g.w[2]],
    brakeL: g.brakeL, brakeR: g.brakeR, shift: g.shift, bar: g.bar, ears: g.ears, inflation: s.inflation, run: s.runSpeed, vario: s.vario, rough: s.rough, pitch: s.canopyPitch, heading: s.heading, time: s.flightTime, infl: [...g.infl],
  };
}

export function writeMoment(m: Moment): Uint8Array<ArrayBuffer> {
  const b = new DataView(new ArrayBuffer(SIZE)), u8 = (o: number, x: number) => b.setUint8(o, clamp(Math.round(x), 0, 255)), i8 = (o: number, x: number) => b.setInt8(o, clamp(Math.round(x), -127, 127)), i16 = (o: number, x: number) => b.setInt16(o, clamp(Math.round(x), -32767, 32767));
  u8(0, Kind.State);
  u8(1, Math.max(0, PHASES.indexOf(m.phase)) | (m.smoke ? 16 : 0) | (m.paused ? 32 : 0) | (VERSION << 6));
  u8(2, m.flight & 255); u8(3, m.rough * 50);
  b.setUint32(4, Math.max(0, Math.round(m.at)) >>> 0);
  for (let k = 0; k < 3; k++) { b.setFloat32(8 + 4 * k, m.p[k]); i16(30 + 2 * k, m.v[k] * 100); i16(36 + 2 * k, m.w[k] * 1000); }
  i16(20, m.above * 50);
  for (let k = 0; k < 4; k++) i16(22 + 2 * k, m.q[k] * 32767);
  u8(42, m.brakeL * 255); u8(43, m.brakeR * 255); i8(44, m.shift * 127); u8(45, m.bar * 255); u8(46, m.ears * 255); u8(47, m.inflation * 255); u8(48, m.run * 15); i8(49, m.vario * 10);
  i16(50, m.pitch * 10000); i16(52, Math.atan2(Math.sin(m.heading), Math.cos(m.heading)) * 10000);
  b.setUint16(54, clamp(Math.round(m.time * 10), 0, 65535));
  for (let i = 0; i < STRIPS; i++) { const o = 56 + (i >> 1); b.setUint8(o, b.getUint8(o) | (clamp(Math.round((m.infl[i] ?? 1) * 15), 0, 15) << (i % 2 ? 4 : 0))); }
  return new Uint8Array(b.buffer);
}

/** Null for whatever makes no sense. */
export function readMoment(b: DataView): Moment | null {
  if (b.byteLength !== SIZE || b.getUint8(0) !== Kind.State) return null;
  const f = b.getUint8(1), phase = PHASES[f & 15];
  if (f >> 6 !== VERSION || !phase) return null;
  const three = (at: number, step: number, k: number, get: 'getFloat32' | 'getInt16'): [number, number, number] => [b[get](at) * k, b[get](at + step) * k, b[get](at + 2 * step) * k];
  const p = three(8, 4, 1, 'getFloat32'), q = [0, 1, 2, 3].map((k) => b.getInt16(22 + 2 * k) / 32767) as Moment['q'], l = Math.hypot(...q);
  if (!p.every((x) => Number.isFinite(x) && Math.abs(x) < 4e5) || p[1] < -100 || p[1] > 12000 || !(l > 0.9 && l < 1.1)) return null;
  const v = three(30, 2, 0.01, 'getInt16'), speed = Math.hypot(...v);
  if (speed > 90) for (let k = 0; k < 3; k++) v[k] *= 90 / speed;
  const u = (o: number) => b.getUint8(o) / 255;
  return {
    at: b.getUint32(4), flight: b.getUint8(2), phase, smoke: !!(f & 16), paused: !!(f & 32), p, above: b.getInt16(20) / 50, q: q.map((x) => x / l) as Moment['q'], v, w: three(36, 2, 0.001, 'getInt16').map((x) => clamp(x, -8, 8)) as Moment['w'],
    brakeL: u(42), brakeR: u(43), shift: b.getInt8(44) / 127, bar: u(45), ears: u(46), inflation: u(47), run: b.getUint8(48) / 15, vario: b.getInt8(49) / 10, rough: b.getUint8(3) / 50,
    pitch: clamp(b.getInt16(50) / 10000, -2.4, 2.4), heading: b.getInt16(52) / 10000, time: b.getUint16(54) / 10,
    infl: Array.from({ length: STRIPS }, (_, i) => ((b.getUint8(56 + (i >> 1)) >> (i % 2 ? 4 : 0)) & 15) / 15),
  };
}

// ------------------------------------------------------------------------ the rest, now and then

/** The place and the air everybody flies in. */
export interface Air {
  /** Goes up whenever somebody takes the group elsewhere; of two with the same number the one with the smaller id counts. */
  rev: number;
  by: string;
  /** A site of the game, or where somebody has found a launch. */
  site: string;
  at?: [number, number];
  /** The weather as it stands in the link. */
  cond: string;
}

export interface Result {
  time: number;
  gain: number;
  far: number;
  top: number;
}

export interface About {
  name: string;
  wing: string;
  livery: string;
  /** Same person after loading the page again. */
  who: string;
  /** Order of coming: the first one's clock counts. */
  rank: number;
  /** Moment on his own clock when the air of the group began, ms. */
  zero: number;
  /** Where his metres are counted from. */
  origin: [number, number];
  doing: 'menu' | 'here' | 'away';
  best: Result | null;
}

export type News =
  | { k: 'about'; about: About }
  | { k: 'air'; air: Air }
  | { k: 'thermals'; rev: number; rect: Rect; list: Thermal[] }
  | { k: 'call' };

/** Ground covered by somebody's weather: west, north, east, south, m. */
export type Rect = [number, number, number, number];

const num = (x: unknown, a: number, b: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= a && x <= b;
const obj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const place = (x: unknown): x is [number, number] => Array.isArray(x) && x.length === 2 && num(x[0], -85, 85) && num(x[1], -180, 180);

const FIELDS: [keyof Thermal, number, number][] = [['x', -4e5, 4e5], ['z', -4e5, 4e5], ['ground', -100, 9000], ['strength', 0, 14], ['radius', 20, 500], ['period', 60, 7200], ['offset', 0, 7200], ['duty', 0.1, 1], ['top', 0, 12000], ['seed', 0, 1e7]];

export function writeNews(n: News): string {
  if (n.k === 'thermals') return JSON.stringify({ v: VERSION, k: n.k, rev: n.rev, rect: n.rect.map(Math.round), list: n.list.map((t) => FIELDS.map(([f]) => +(t[f] as number).toFixed(f === 'duty' ? 5 : 3))) });
  return JSON.stringify({ v: VERSION, ...n });
}

/** Written by a newer or an older game? */
export const foreign = (text: string) => { const v = /^\{"v":(\d{1,4})\b/.exec(text); return !!v && Number(v[1]) !== VERSION; };

export function readNews(text: string): News | null {
  let m: unknown;
  try { m = JSON.parse(text); } catch { return null; }
  if (!obj(m) || m.v !== VERSION) return null;
  if (m.k === 'call') return { k: 'call' };
  if (m.k === 'about') {
    const a = m.about;
    if (!obj(a) || !place(a.origin) || !num(a.rank, 0, 1e6) || !num(a.zero, -1e12, 1e12) || typeof a.who !== 'string') return null;
    const b = obj(a.best) && num(a.best.time, 0, 1e5) && num(a.best.gain, 0, 1e4) && num(a.best.far, 0, 1e6) && num(a.best.top, 0, 12000) ? { time: a.best.time, gain: a.best.gain, far: a.best.far, top: a.best.top } : null;
    return { k: 'about', about: {
      name: cleanName(a.name) || 'Pilot', wing: WINGS.some((w) => w.id === a.wing) ? (a.wing as string) : 'kite', livery: LIVERIES.some((l) => l.id === a.livery) ? (a.livery as string) : '', who: a.who.replace(/[^0-9a-f]/g, '').slice(0, 16),
      rank: Math.floor(a.rank), zero: a.zero, origin: [a.origin[0], a.origin[1]], doing: a.doing === 'here' || a.doing === 'away' ? a.doing : 'menu', best: b,
    } };
  }
  if (m.k === 'air') {
    const a = m.air;
    if (!obj(a) || !num(a.rev, 1, 1e6) || typeof a.by !== 'string' || !/^[0-9a-f]{16}$/.test(a.by) || typeof a.site !== 'string' || !/^[\w:.,-]{1,60}$/.test(a.site) || typeof a.cond !== 'string' || !/^[\w-]{22}$/.test(a.cond) || (a.at !== undefined && !place(a.at))) return null;
    return { k: 'air', air: { rev: Math.floor(a.rev), by: a.by, site: a.site, cond: a.cond, ...(a.at ? { at: a.at as [number, number] } : {}) } };
  }
  if (m.k === 'thermals') {
    const r = m.rect;
    if (!num(m.rev, 1, 1e6) || !Array.isArray(r) || r.length !== 4 || !r.every((x) => num(x, -4e5, 4e5)) || !Array.isArray(m.list) || m.list.length > 200) return null;
    const list: Thermal[] = [];
    for (const row of m.list as unknown[]) {
      if (!Array.isArray(row) || row.length !== FIELDS.length || !FIELDS.every(([, a, b], i) => num(row[i], a, b))) return null;
      const t = { active: 0, cloud: 0 } as Thermal;
      FIELDS.forEach(([f], i) => { (t as unknown as Record<string, number>)[f] = row[i] as number; });
      if (t.top - t.ground < 50) return null;
      list.push(t);
    }
    return { k: 'thermals', rev: Math.floor(m.rev), rect: [r[0], r[1], r[2], r[3]] as Rect, list };
  }
  return null;
}

/** Which of two airs counts. */
export const newer = (a: Air, b: Air) => a.rev > b.rev || (a.rev === b.rev && a.by < b.by);

/**
 * Everybody works out the thermals around himself, and small differences between two devices would give two different days.
 * So where the areas overlap, those of whoever came first count; all others keep what lies outside.
 */
export function mergeThermals(sets: { rect: Rect; list: Thermal[] }[]): Thermal[] {
  const out: Thermal[] = [], inside = (t: Thermal, r: Rect) => t.x > r[0] && t.z > r[1] && t.x < r[2] && t.z < r[3];
  sets.forEach((s, i) => {
    for (const t of s.list) if (!sets.slice(0, i).some((q) => inside(t, q.rect)) && !out.some((o) => Math.hypot(o.x - t.x, o.z - t.z) < 500)) out.push(t);
  });
  return out;
}
