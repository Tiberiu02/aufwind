/**
 * Cross-country scoring the way pilots compare their flights: the longest way over up to three
 * turning points, or a triangle. A triangle has to come back near its start, what is missing is
 * taken off, and it counts more; most of all when its legs are nearly equal and it is really closed.
 */
export type XcKind = 'free' | 'flat' | 'fai';

export interface XcFlight {
  kind: XcKind;
  /** Metres that count. */
  distance: number;
  points: number;
  /** Start, turning points and end; for a triangle its three corners. */
  route: { x: number; z: number }[];
}

type P = { x: number; z: number };

export const XC_NAMES: Record<XcKind, string> = { free: 'cross-country', flat: 'flat triangle', fai: 'FAI triangle' };

/** Keeps the shape of a track with at most `max` points; circles in thermals fall together. */
export function thin(track: readonly P[], max: number): P[] {
  if (track.length < 2) return [...track];
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const p of track) { x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z); }
  for (let gap = Math.max(60, Math.hypot(x1 - x0, z1 - z0) / max); ; gap *= 1.25) {
    const out: P[] = [track[0]];
    for (const p of track) { const q = out[out.length - 1]; if (Math.hypot(p.x - q.x, p.z - q.z) >= gap) out.push(p); }
    const end = track[track.length - 1];
    if (out[out.length - 1] !== end) out.push(end);
    if (out.length <= max) return out;
  }
}

export function scoreFlight(track: readonly P[], max = 90): XcFlight | null {
  const p = thin(track, max), n = p.length;
  if (n < 2) return null;
  const d = new Float64Array(n * n);
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) d[i * n + j] = d[j * n + i] = Math.hypot(p[i].x - p[j].x, p[i].z - p[j].z);

  // ---- four legs over three turning points
  let best = new Float64Array(n);
  const from: Int16Array[] = [];
  for (let leg = 0; leg < 4; leg++) {
    const next = Float64Array.from(best), f = new Int16Array(n).fill(-1);
    for (let j = 1; j < n; j++) for (let i = 0; i < j; i++) { const v = best[i] + d[i * n + j]; if (v > next[j]) { next[j] = v; f[j] = i; } }
    from.push(f);
    best = next;
  }
  let end = 0;
  for (let i = 1; i < n; i++) if (best[i] > best[end]) end = i;
  const route: P[] = [p[end]];
  for (let leg = 3, at = end; leg >= 0; leg--) { const f = from[leg][at]; if (f >= 0) { route.unshift(p[f]); at = f; } }
  let out: XcFlight = { kind: 'free', distance: best[end], points: best[end] / 1000, route };

  // ---- triangles: how close the track comes back, before corner i and after corner k
  const back = new Float64Array(n * n).fill(Infinity);
  for (let i = 0; i < n; i++) for (let k = n - 1; k > i; k--) back[i * n + k] = Math.min(d[i * n + k], i ? back[(i - 1) * n + k] : Infinity, k < n - 1 ? back[i * n + k + 1] : Infinity);
  for (let i = 0; i < n - 2; i++) for (let k = i + 2; k < n; k++) {
    const ik = d[i * n + k], gap = back[i * n + k];
    for (let j = i + 1; j < k; j++) {
      const a = d[i * n + j], b = d[j * n + k], round = a + b + ik;
      if (gap > round * 0.2 || (round - gap) * 1.6 <= out.points * 1000) continue;
      const fai = Math.min(a, b, ik) >= round * 0.28, points = ((round - gap) / 1000) * ((fai ? 1.4 : 1.2) + (gap <= round * 0.05 ? 0.2 : 0));
      if (points > out.points) out = { kind: fai ? 'fai' : 'flat', distance: round - gap, points, route: [p[i], p[j], p[k], p[i]] };
    }
  }
  return out;
}
