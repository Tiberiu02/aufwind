import { describe, expect, it } from 'vitest';
import { airDensity } from '../src/core/math';
import { Judge, challengesFor, medalFor, raceLevels, ringCount } from '../src/game/challenges';
import { gridHeight, layRings } from '../src/game/rings';
import { Session } from '../src/game/session';
import { SITES } from '../src/game/sites';
import type { Weather } from '../src/sim/weather';
import { wingById } from '../src/sim/wings';
import { GeoFrame } from '../src/world/geo';

describe('medals', () => {
  it('go by the levels of a challenge, whichever way is better', () => {
    const up = { levels: [10, 20, 30] }, down = { levels: [25, 8, 2], less: true };
    expect([5, 10, 25, 40].map((v) => medalFor(up, v))).toEqual([0, 1, 2, 3]);
    expect([30, 25, 5, 1].map((v) => medalFor(down, v))).toEqual([0, 1, 2, 3]);
    expect(medalFor(up, null)).toBe(0);
    expect(medalFor({ levels: [0, 0, 0], less: true }, 100)).toBe(0);
  });
  it('can be won at every site, step by step', () => {
    for (const s of SITES) for (const c of challengesFor(s)) {
      if (c.id === 'race') continue;
      const [a, b, d] = c.levels;
      if (c.less) { expect(a).toBeGreaterThan(b); expect(b).toBeGreaterThan(d); } else { expect(a).toBeLessThan(b); expect(b).toBeLessThan(d); }
      if (c.id === 'rings') expect(d).toBeLessThanOrEqual(ringCount(s));
      if (c.id === 'climb') expect(d).toBeLessThan(s.conditions.base - s.launch.altitude + 200);
    }
    const [bronze, silver, gold] = raceLevels(6000);
    expect(bronze).toBeGreaterThan(silver);
    expect(silver).toBeGreaterThan(gold);
  });
});

const calm = {
  update() {}, sigmaAt: () => 0.05, density: (y: number) => airDensity(y),
  windAt: (_x: number, _y: number, _z: number, o: Float64Array) => o.fill(0),
  turbulenceAt: (_x: number, _y: number, _z: number, _s: number, o: Float64Array) => { o.fill(0); },
} as unknown as Weather;
const ll = { lat: 46.7, lon: 7.8 };
const up = (y: number, relaxed = false) => { const s = new Session(wingById('kite'), calm, { heightAt: () => 0, isWater: () => false, obstacle: () => null }, new GeoFrame(ll), { ...ll, heading: 0 }, ll); s.assist = relaxed; s.startAirborne(0, y, 0, 0); return s; };
const none = { brakeL: 0, brakeR: 0, shift: 0, bar: 0, launch: false };

describe('the judge', () => {
  const fly = (s: Session, j: Judge, sec: number, hands: (t: number) => object, on: (name: string) => void = () => {}) => { for (let i = 0; i < sec * 60; i++) { s.update(1 / 60, { ...none, ...hands(i / 60) }); const f = j.update(1 / 60, s); if (f) on(f.name); } };
  it('gives nothing for flying straight or for gentle circles', () => {
    const s = up(2000), j = new Judge();
    fly(s, j, 20, () => ({}));
    fly(s, j, 60, () => ({ brakeR: 0.2, shift: 0.5 }));
    expect(j.points).toBe(0);
    expect(j.low).toBe(0);
  });
  it('sees a spiral, and pays more for a chain', () => {
    const s = up(3000), j = new Judge(), seen: string[] = [];
    fly(s, j, 24, () => ({ brakeR: 0.7, shift: 1 }), (n) => seen.push(n));
    expect(seen).toContain('Spiral');
    expect(j.chain).toBeGreaterThan(2);
    expect(j.points).toBeGreaterThan(300);
  });
  it('sees wingovers', () => {
    const s = up(3000), j = new Judge(), seen: string[] = [];
    let side = 1, held = 0;
    fly(s, j, 5, () => ({}));
    // lean over with the swing, as pilots do
    fly(s, j, 45, () => { held += 1 / 60; if (held > 1 && s.g.bank * side > 0.6) { side = -side; held = 0; } return side > 0 ? { brakeR: 0.55, shift: 1 } : { brakeL: 0.55, shift: -1 }; }, (n) => seen.push(n));
    expect(seen.some((n) => /ingover/.test(n))).toBe(true);
  });
  it('counts metres close to the ground', () => {
    const s = up(160), j = new Judge();
    fly(s, j, 200, () => ({}));
    expect(j.low).toBeGreaterThan(60);
    expect(j.low).toBeLessThan(200);
  });
});

describe('ring courses', () => {
  // a mountainside with spurs, falling towards north, and a flat valley
  const n = 300, cell = 13, ox = -n * cell / 2, oz = -2800, h = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const x = ox + i * cell, z = oz + j * cell; h[j * n + i] = Math.max(600, 1900 + z * 0.42 + 90 * Math.sin(x / 260) * Math.min(1, Math.max(0, (z + 2600) / 1500))); }
  const grid = { n, cell, ox, oz, h };
  it('follow the slope with room to spare and leave the landing field in reach', () => {
    const rings = layRings({ grid, launch: { x: 0, z: 0 }, heading: 0, landing: { x: 300, z: -2700 }, lift: null, count: 24 });
    expect(rings.length).toBe(24);
    rings.forEach((r, i) => {
      expect(r.y - gridHeight(grid, r.x, r.z)).toBeGreaterThan(38);
      if (i) { const p = rings[i - 1], d = Math.hypot(r.x - p.x, r.z - p.z); expect(d).toBeGreaterThan(90); expect(d).toBeLessThan(122); expect(p.y - r.y).toBeGreaterThan(d / 12); }
    });
    const e = rings[23];
    expect(e.y - 600).toBeGreaterThan(Math.hypot(e.x - 300, e.z + 2700) / 8);
    // close to the mountain, not out in the middle of the valley
    expect(rings.filter((r) => r.y - gridHeight(grid, r.x, r.z) < 130).length).toBeGreaterThan(16);
  });
  it('stay in the lift where there is no height to spare', () => {
    const lift = (_x: number, _y: number, z: number) => 2.4 * Math.exp(-(((z + 40) / 60) ** 2));
    const rings = layRings({ grid, launch: { x: 0, z: 0 }, heading: 0, landing: { x: 0, z: -400 }, lift, count: 12 });
    expect(rings.length).toBe(12);
    expect(rings.filter((r) => lift(r.x, r.y, r.z) > 1.2).length).toBeGreaterThan(7);
  });
});
