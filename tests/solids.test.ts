import { describe, expect, it } from 'vitest';
import { INFO, MASK, faces, rebuild, type Part } from '../src/workers/solids';
import { KIND } from '../src/workers/houses';

type V3 = [number, number, number];
/** A rectangle in thin strips; every second strip is cut once more, so that corners lie on the edges of neighbours. */
const strips = (a: V3, b: V3, c: V3, n: number): V3[][] => {
  const at = (u: number, v: number): V3 => [a[0] + (b[0] - a[0]) * u + (c[0] - a[0]) * v, a[1] + (b[1] - a[1]) * u + (c[1] - a[1]) * v, a[2] + (b[2] - a[2]) * u + (c[2] - a[2]) * v], out: V3[][] = [];
  for (let i = 0; i < n; i++) for (const [v0, v1] of i % 2 ? [[0, 0.4], [0.4, 1]] : [[0, 1]]) {
    const p = at(i / n, v0), q = at((i + 1) / n, v0), r = at((i + 1) / n, v1), s = at(i / n, v1);
    out.push([p, q, r], [p, r, s]);
  }
  return out;
};
const part = (roof: boolean, tris: V3[][], id = 0): Part => ({ roof, p: new Float64Array(tris.flat(2)), index: new Uint32Array(tris.flat().map((_, i) => i)), id: new Float32Array(tris.flat().map(() => id + 0.0007)) });

/** 10 by 8 m, eaves at 5 m, ridge along x at 8 m, standing on ground at 100 m with a cellar of 3 m. */
const house = (x = 0, z = 0) => {
  const y = 100, P = (u: number, v: number, w: number): V3 => [x + u, y + v, z + w];
  const wall = [
    ...strips(P(0, -3, 8), P(10, -3, 8), P(0, 5, 8), 5), ...strips(P(10, -3, 0), P(0, -3, 0), P(10, 5, 0), 5),
    ...strips(P(10, -3, 8), P(10, -3, 0), P(10, 5, 8), 4), ...strips(P(0, -3, 0), P(0, -3, 8), P(0, 5, 0), 4),
    [P(10, 5, 8), P(10, 5, 0), P(10, 8, 4)], [P(0, 5, 0), P(0, 5, 8), P(0, 8, 4)],
    ...strips(P(0, -3, 0), P(10, -3, 0), P(0, -3, 8), 3), // floor
  ];
  const roof = [...strips(P(-1, 5, 8.5), P(11, 5, 8.5), P(-1, 8, 4), 6), ...strips(P(11, 5, -0.5), P(-1, 5, -0.5), P(11, 8, 4), 6),
    ...strips(P(11, 4.8, 8.5), P(-1, 4.8, 8.5), P(11, 7.8, 4), 6)]; // and an underside
  return { wall, roof };
};

describe('surveyed buildings', () => {
  it('joins the pieces of a plane, also where corners meet edges', () => {
    const f = faces(strips([0, 0, 0], [10, 0, 0], [0, 4, 0], 8));
    expect(f).toHaveLength(1);
    expect(f[0].loops).toHaveLength(1);
    expect(f[0].loops[0]).toHaveLength(4);
  });

  it('keeps holes', () => {
    const ring = [strips([0, 0, 0], [10, 0, 0], [0, 2, 0], 1), strips([0, 8, 0], [10, 8, 0], [0, 10, 0], 1), strips([0, 2, 0], [3, 2, 0], [0, 8, 0], 1), strips([7, 2, 0], [10, 2, 0], [7, 8, 0], 1)].flat();
    const f = faces(ring);
    expect(f).toHaveLength(1);
    expect(f[0].loops).toHaveLength(2);
  });

  it('rebuilds a house from few triangles, in the right place and height', () => {
    const { wall, roof } = house(), raw = wall.length + roof.length, m = rebuild([part(false, wall), part(true, roof)], [100], () => 0, () => true);
    expect(m.index.length / 3).toBeLessThan(raw / 2);
    const [x, z, ground, top, eave, area, from, to] = m.info;
    expect([x, z].map(Math.round)).toEqual([5, 4]);
    expect(ground).toBe(100);
    expect(top).toBeGreaterThanOrEqual(108); // the chimney rises above the ridge
    expect(eave).toBeCloseTo(105, 1);
    expect(area).toBeCloseTo(80, 0);
    expect(from).toBe(0);
    expect(to).toBe(m.position.length / 3);
    // tiles lie on the upper side only, and nothing lies deeper than the cellar
    for (let i = 0; i < m.position.length / 3; i++) {
      if (m.color[i * 4 + 3] === KIND.tiles * 20) expect(m.normal[i * 4 + 1]).toBeGreaterThan(0);
      expect(m.position[i * 3 + 1]).toBeGreaterThan(96.9);
    }
    // corners run around every triangle in the direction of its normal
    for (let i = 0; i < m.index.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => m.index[i + k] * 3), p = m.position, u = [0, 1, 2].map((k) => p[b + k] - p[a + k]), v = [0, 1, 2].map((k) => p[c + k] - p[a + k]), n = (a / 3) * 4;
      expect((u[1] * v[2] - u[2] * v[1]) * m.normal[n] + (u[2] * v[0] - u[0] * v[2]) * m.normal[n + 1] + (u[0] * v[1] - u[1] * v[0]) * m.normal[n + 2]).toBeGreaterThan(-1e-3);
    }
  });

  it('puts windows below the eaves only', () => {
    const { wall, roof } = house(), m = rebuild([part(false, wall), part(true, roof)], [100], () => 0, () => true);
    for (let i = 0; i < m.position.length / 3; i++) {
      if (m.color[i * 4 + 3] !== KIND.plaster * 20) continue;
      const long = Math.abs(m.wall[i * 4 + 2]) > 2.4;
      if (m.position[i * 3 + 1] > 105.01) expect(long).toBe(false);
      if (long) expect(m.wall[i * 4 + 3]).toBeCloseTo(5, 1);
    }
  });

  it('knows where houses stand, and leaves out what stands in a landing strip', () => {
    const a = house(), b = house(40, 0), parts = [part(false, a.wall), part(true, a.roof), part(false, b.wall, 1), part(true, b.roof, 1)];
    const all = rebuild(parts, [100, 100], () => 0, () => true), one = rebuild(parts, [100, 100], () => 0, (r) => r[0][0] < 20);
    expect(all.info.length / INFO).toBe(2);
    expect(one.info.length / INFO).toBe(1);
    const on = (m: typeof all, x: number, z: number) => { const k = m.mask, i = Math.round((x - k.x) / MASK), j = Math.round((z - k.z) / MASK); return i >= 0 && j >= 0 && i < k.w && j < k.h ? k.on[j * k.w + i] : 0; };
    expect([on(all, 5, 4), on(all, 45, 4), on(all, 25, 4), on(one, 45, 4)]).toEqual([1, 1, 0, 0]);
  });
});
