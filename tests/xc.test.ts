import { describe, expect, it } from 'vitest';
import { scoreFlight, thin } from '../src/game/xc';

const line = (...c: [number, number][]) => {
  const out: { x: number; z: number }[] = [];
  for (let i = 1; i < c.length; i++) { const [a, b] = c[i - 1], [e, f] = c[i], n = Math.ceil(Math.hypot(e - a, f - b) / 40); for (let k = 0; k < n; k++) out.push({ x: a + ((e - a) * k) / n, z: b + ((f - b) * k) / n }); }
  out.push({ x: c[c.length - 1][0], z: c[c.length - 1][1] });
  return out;
};

describe('cross-country scoring', () => {
  it('counts a straight flight as it is', () => {
    const r = scoreFlight(line([0, 0], [12000, 5000]))!;
    expect(r.kind).toBe('free');
    expect(r.distance).toBeCloseTo(13000, -2);
    expect(r.points).toBeCloseTo(13, 1);
  });
  it('counts up to three turning points, not more', () => {
    const zigzag = line([0, 0], [5000, 0], [0, 300], [5000, 600], [0, 900], [5000, 1200], [0, 1500]);
    const r = scoreFlight(zigzag)!;
    expect(r.route.length).toBeLessThanOrEqual(5);
    expect(r.distance).toBeGreaterThan(19000);
    expect(r.distance).toBeLessThan(21500);
  });
  it('prefers a closed triangle with even legs', () => {
    const r = scoreFlight(line([0, 0], [10000, 0], [5000, 8660], [100, 50]))!;
    expect(r.kind).toBe('fai');
    expect(r.distance).toBeGreaterThan(29000);
    expect(r.points / (r.distance / 1000)).toBeCloseTo(1.6, 2);
  });
  it('scores a narrow triangle lower, and takes the gap off', () => {
    const r = scoreFlight(line([0, 0], [10000, 0], [2000, 3500], [1500, 1500]))!;
    expect(r.kind).toBe('flat');
    expect(r.distance).toBeLessThan(24000);
  });
  it('is not fooled by circling in a thermal', () => {
    const c = Array.from({ length: 4000 }, (_, i) => ({ x: Math.cos(i / 10) * 90 + i * 0.05, z: Math.sin(i / 10) * 90 }));
    expect(scoreFlight(c)!.distance).toBeLessThan(1700);
    expect(thin(c, 90).length).toBeLessThanOrEqual(90);
  });
  it('is quick', () => {
    const long = line([0, 0], [30000, 8000], [12000, 26000], [500, 700]), t = performance.now();
    scoreFlight(long);
    expect(performance.now() - t).toBeLessThan(120);
  });
});
