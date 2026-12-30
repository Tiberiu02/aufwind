/** Summits to collect: fly over a named mountain and it is yours. */
import type { LatLon } from '../world/geo';

export interface Summit { name: string; x: number; z: number; ele: number }
/** One in the collection. */
export interface Climbed { name: string; ele: number; at: number }

/** How close to the summit counts: metres beside and above it. */
export const BESIDE = 260, ABOVE = 700;

/** The same mountain gets the same key at every site, even if its name is spelled the same as another's. */
export const summitKey = (name: string, p: LatLon) => `${name}@${p.lat.toFixed(2)},${p.lon.toFixed(2)}`;

export class Summits {
  readonly all: Summit[] = [];
  private readonly mine = new Set<Summit>();
  /** Collected on this flight, with whether they were new. */
  readonly today: { summit: Summit; fresh: boolean }[] = [];
  private known = 0;
  private timer = 0;

  constructor(private readonly source: { kind: string; name: string; x: number; z: number; ele: number }[], private readonly ground: (x: number, z: number) => number, private readonly geo: { toLatLon(x: number, z: number): LatLon }, private readonly book: { climbed: Record<string, Climbed>; climb(key: string, c: Climbed): void }) {}

  private key(s: Summit) { return summitKey(s.name, this.geo.toLatLon(s.x, s.z)); }

  private read() {
    for (; this.known < this.source.length; this.known++) {
      const l = this.source[this.known];
      if (l.kind !== 'peak' || !(l.ele > 0) || this.all.some((s) => Math.hypot(s.x - l.x, s.z - l.z) < 120 || (s.name === l.name && Math.hypot(s.x - l.x, s.z - l.z) < 1500))) continue;
      const s = { name: l.name, x: l.x, z: l.z, ele: l.ele };
      this.all.push(s);
      if (this.book.climbed[this.key(s)]) this.mine.add(s);
    }
  }

  has(s: Summit) { return this.mine.has(s); }

  /** Is the mountain of this name, about here, in the collection? */
  owns(name: string, x: number, z: number) {
    for (const s of this.mine) if (s.name === name && Math.hypot(s.x - x, s.z - z) < 1500) return true;
    return false;
  }

  /** One that is not collected yet and could be reached from here in a glide. */
  close(p: ArrayLike<number>) {
    let best: Summit | null = null, bd = 3000;
    for (const s of this.all) {
      const d = Math.hypot(s.x - p[0], s.z - p[2]);
      if (d < bd && d > 500 && !this.mine.has(s) && p[1] - d / 7 > s.ele + 30 && p[1] - d / 7 < s.ele + ABOVE) { bd = d; best = s; }
    }
    return best;
  }

  /** @returns the summit just flown over, if any */
  update(dt: number, p: ArrayLike<number>, flying: boolean): { summit: Summit; fresh: boolean } | null {
    if ((this.timer -= dt) > 0) return null;
    this.timer = 0.25;
    this.read();
    if (!flying) return null;
    for (const s of this.all) {
      const dx = p[0] - s.x, dz = p[2] - s.z;
      if (dx * dx + dz * dz > BESIDE * BESIDE || p[1] < s.ele + 5 || p[1] > s.ele + ABOVE || p[1] < this.ground(s.x, s.z) + 5 || this.today.some((t) => t.summit === s)) continue;
      const fresh = !this.mine.has(s), hit = { summit: s, fresh };
      this.mine.add(s);
      this.today.push(hit);
      if (fresh) this.book.climb(this.key(s), { name: s.name, ele: Math.round(s.ele), at: Date.now() });
      return hit;
    }
    return null;
  }
}
