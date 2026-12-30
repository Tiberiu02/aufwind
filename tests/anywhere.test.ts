import { describe, expect, it } from 'vitest';
import { conditionsOn } from '../src/game/conditions';
import { findLandings, findLaunch, scout, siteFrom, siteKey, type Field, type Heights } from '../src/game/anywhere';
import { EARTH, mercX, mercY } from '../src/world/geo';

const P = { lat: 46.8, lon: 8.2 }, K = Math.cos((P.lat * Math.PI) / 180);
/** A round mountain of 1500 m in a plain at 500 m, with a lake to the south and a cliff on the north side. e, n: metres from the top. */
const hill = (e: number, n: number) => {
  const r = Math.hypot(e, n), h = 500 + 1500 * Math.max(0, 1 - r / 3400) ** 1.25;
  if (n < -3600 && n > -6500 && Math.abs(e) < 2500) return 498;
  return n > 0 && r > 250 && r < 2600 && Math.abs(e) < 500 ? h - 260 : h + (r > 3400 ? 0.4 * Math.sin(e / 90) : 0);
};
const heights: Heights = async (z, x0, y0, nx, ny) => {
  const step = EARTH / 2 ** z / 512, out = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out[j * nx + i] = hill(((x0 + i + 0.5) * step - mercX(P.lon)) * K, (mercY(P.lat) - (y0 + j + 0.5) * step) * K);
  return out;
};
const field = async (z: number, n: number): Promise<Field> => {
  const step = EARTH / 2 ** z / 512, x0 = Math.round(mercX(P.lon) / step - n / 2), y0 = Math.round(mercY(P.lat) / step - n / 2);
  return { h: await heights(z, x0, y0, n, n), n, step, mx: (x0 + 0.5) * step, my: (y0 + 0.5) * step, cell: step * K };
};
const shift = (e: number, n: number) => ({ lat: P.lat + n / 111320, lon: P.lon + e / (111320 * K) });

describe('a launch anywhere', () => {
  it('finds a slope that falls away, facing downhill', async () => {
    const f = await field(14, 300);
    const L = findLaunch(f, shift(300, 0))!;
    expect(L).not.toBeNull();
    expect(L.heading).toBeGreaterThan(60); expect(L.heading).toBeLessThan(120); // east side, facing east
    expect(L.slope).toBeGreaterThan(9); expect(L.slope).toBeLessThan(41);
    expect(L.altitude).toBeGreaterThan(1700);
  });
  it('finds fields that can be reached, on land', async () => {
    const f = await field(12, 700), L = findLaunch(await field(14, 300), shift(0, -300))!, T = findLandings(f, L);
    expect(T.length).toBeGreaterThan(4);
    for (const t of T) {
      expect(t.distance).toBeLessThan((L.altitude - t.altitude) * 6.7);
      const n = (t.lat - P.lat) * 111320, e = (t.lon - P.lon) * 111320 * K;
      expect(n < -3650 && n > -6450 && Math.abs(e) < 2450).toBe(false); // not in the lake
      expect(t.altitude).toBeLessThan(700);
    }
  });
  it('says no on a plain', async () => {
    const r = await scout(shift(9000, 9000), false, heights);
    expect(r.ok).toBe(false);
  });
  it('makes a site with sun, wind and names that fit', () => {
    const L = { ...shift(300, 0), altitude: 1900, heading: 95, slope: 27, moved: 0 }, T = { ...shift(4500, 0), altitude: 500, distance: 4200 };
    const s = siteFrom(L, T, { id: 'swisstopo', swiss: true, elevation: 16 }, [{ name: 'Testhorn', kind: 'peak', cls: 'peak', ...P, ele: 2000, rank: 1 }, { name: 'Dorf', kind: 'place', cls: 'village', ...shift(5000, 300), ele: 0, rank: 9 }]);
    expect(s).toMatchObject({ id: siteKey(L), name: 'Testhorn', place: 'Dorf', own: true, flora: 'alpine' });
    expect(s.conditions.windDir).toBe(100); // into the wind
    expect(s.conditions.time).toBeLessThan(11.5); // morning sun on an east face
    const south = siteFrom({ ...L, lat: -33, heading: 95 }, { ...T, lat: -33 }, { id: 'sentinel', swiss: false, elevation: 12 }, []);
    expect(south.conditions.time).toBeLessThan(11.5);
    expect(south.name).toMatch(/33\.000° S/);
    for (const q of [s, south]) { const c = conditionsOn(q, 32); expect(c.base).toBeGreaterThan(q.launch.altitude + 100); }
  });
});
