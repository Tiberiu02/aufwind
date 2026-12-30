/** Snow and leaves over the year. */
import { DEG, clamp, smoothstep } from '../core/math';

export interface Climate {
  lat: number;
  /** Height of the snow line in the middle of winter and of summer, m; none where it never snows. */
  snow?: [number, number];
}

export interface Season {
  /** Snow lies above this height, m. */
  line: number;
  /** 0 where the pictures already show the year's least snow. */
  amount: number;
  /** Autumn colours, and leaves gone, 0..1. */
  gold: number;
  bare: number;
}

/** Days since the middle of winter: 15 February in the north, half a year later in the south. */
const sinceWinter = (lat: number, day: number) => (((day - 46 + (lat < 0 ? 182.6 : 0)) % 365.25) + 365.25) % 365.25;

export function seasonAt(c: Climate, day: number): Season {
  if (!c.snow) return { line: 9999, amount: 0, gold: 0, bare: 0 };
  const d = sinceWinter(c.lat, day), [low, high] = c.snow, line = low + (high - low) * (0.5 - 0.5 * Math.cos((2 * Math.PI * d) / 365.25));
  const leaves = Math.abs(c.lat) > 35;
  // colours come at the beginning of October, the leaves are down by mid-November and back in the first days of May
  const gold = leaves ? smoothstep(226, 249, d) * (1 - smoothstep(272, 290, d)) : 0, bare = leaves ? Math.max(smoothstep(258, 284, d), 1 - smoothstep(62, 84, d)) : 0;
  return { line, amount: 1 - smoothstep(high - 700, high - 300, line), gold, bare };
}

/** Does anything look different from the pictures, which were taken in summer? */
export const seasonal = (s: Season) => s.amount > 0 || s.gold > 0 || s.bare > 0;

/** Sunrise and sunset, solar time. */
export function daylight(lat: number, day: number): [number, number] {
  const decl = 0.40928 * Math.sin((2 * Math.PI * (day - 80.5)) / 365.25), h = (Math.acos(clamp(-Math.tan(lat * DEG) * Math.tan(decl), -1, 1)) / Math.PI) * 12;
  return [12 - h, 12 + h];
}

/** The hours to fly in: from first light until dusk. */
export function hours(lat: number, day: number): [number, number] {
  const [rise, set] = daylight(lat, day), q = (v: number) => Math.round(v * 4) / 4;
  return [Math.max(6, q(rise)), Math.min(20.5, q(set + 0.6))];
}

const NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function dateText(day: number) {
  const d = new Date(Date.UTC(2026, 0, Math.round(day)));
  return `${d.getUTCDate()} ${NAMES[d.getUTCMonth()]}`;
}
