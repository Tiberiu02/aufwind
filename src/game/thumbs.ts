/**
 * Two thumbs on the glass are two hands on the brake handles. Nothing there can be felt, so the
 * handles come to the thumbs: a pull starts wherever a thumb is put down, always has room to be
 * pulled all the way, and turns back at once instead of having to come all the way up first.
 */
import { clamp, clamp01, smoothstep } from '../core/math';

export interface Thumb {
  /** Pointer that belongs to it. */
  id: number;
  side: 0 | 1;
  /** Where the hand would be all the way up, and where the thumb is, in CSS pixels. */
  x0: number;
  y0: number;
  x: number;
  y: number;
  /** Pixels for a full pull. */
  travel: number;
  /** For a thumb that slipped off the lower edge: when to let go, ms. */
  until?: number;
}

/** Beyond its ends the handle comes along with the thumb; above it only after this share of the travel. */
const SLACK = 0.12;
const DEAD = 0.06;
/** Room left at the lower edge, where phones have gestures of their own. */
const EDGE = 16;

/** Full travel for the size of the screen, and for a thumb that has been put down at `y`. */
export const fullTravel = (height: number) => clamp(height * 0.3, 90, 190);
const roomFor = (y: number, height: number) => clamp(height - EDGE - y, 56, fullTravel(height));

export function putDown(thumbs: Iterable<Thumb>, id: number, side: 0 | 1, x: number, y: number, height: number): Thumb {
  const t: Thumb = { id, side, x0: x, y0: y, x, y, travel: roomFor(y, height) };
  // Both hands need the same travel, or pulling them together would start a turn. The other one keeps its depth.
  for (const o of thumbs) if (o.side !== side) {
    const k = Math.min(o.travel, t.travel);
    o.y0 = o.y - ((o.y - o.y0) / o.travel) * k;
    o.travel = t.travel = k;
  }
  return t;
}

export function moveTo(t: Thumb, x: number, y: number) {
  t.x = x; t.y = y;
  t.y0 = clamp(t.y0, y - t.travel, y + t.travel * SLACK);
}

/** How far the handle is down, 0..1. */
export const pullOf = (t: Thumb) => clamp01((t.y - t.y0) / t.travel);

/** Sideways: the weight goes over. A thumb moves in an arc when it pulls, that much does not count. */
export function leanOf(t: Thumb) {
  const d = t.x - t.x0, free = 12 + Math.abs(t.y - t.y0) * 0.35;
  return clamp((Math.sign(d) * Math.max(0, Math.abs(d) - free)) / (t.travel * 0.7), -1, 1);
}

export interface Hands { left: number; right: number; shift: number }

/** What the thumbs ask for. */
export function readHands(thumbs: Iterable<Thumb>, out: Hands): Hands {
  let l = 0, r = 0, lean = 0, n = 0;
  for (const t of thumbs) {
    const p = clamp01((pullOf(t) - DEAD) / (1 - DEAD));
    if (t.side) r = p; else l = p;
    lean += leanOf(t);
    n++;
  }
  // Nobody pulls two thumbs down to the same millimetre: while both are, a small difference means straight on.
  const d = r - l, w = 0.24 * smoothstep(0.08, 0.35, Math.min(l, r)), e = Math.abs(d) < w ? (d * Math.abs(d)) / w : d, m = (l + r) / 2;
  out.left = m - e / 2; out.right = m + e / 2;
  out.shift = clamp((out.right - out.left) * 1.5 + (n ? lean / n : 0) * 0.9, -1, 1);
  return out;
}
