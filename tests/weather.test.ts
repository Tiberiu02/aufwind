import { describe, expect, it } from 'vitest';
import { Weather, type Conditions } from '../src/sim/weather';
import { GeoFrame } from '../src/world/geo';

const geo = new GeoFrame({ lat: 46.7, lon: 7.8 });
/** An east-west ridge, 800 m high, with a few spurs. The south side is at +z. */
const height = (x: number, z: number) => 900 + 800 * Math.exp(-((z / 1100) ** 2)) * (1 + 0.12 * Math.sin(x / 800));
const terrain = {
  heightAt: height,
  requestGrid: async (z: number, x0: number, y0: number, nx: number, ny: number) => {
    const c = geo.tileSize(z) / 512, o = geo.tileOrigin(z, 0, 0), a = new Float32Array(nx * ny);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) a[j * nx + i] = height(o.x + (x0 + i + 0.5) * c, o.z + (y0 + j + 0.5) * c);
    return a;
  },
};
const day: Conditions = { windDir: 180, windSpeed: 12, thermals: 0.8, base: 2700, time: 13, dayOfYear: 196, turbulence: 1, clouds: true };
const launch = { x: 0, z: 150, heading: 180 };

async function make(cond: Partial<Conditions> = {}, extra: object = {}) {
  const w = new Weather({
    terrain, geo, conditions: { ...day, ...cond }, sun: [0.1, 0.85, 0.5], centre: { x: 0, z: 0 }, coastal: false, valleyWind: 1, launch, hotspots: [],
    colorAt: (_x, _z, o) => { o[0] = 110; o[1] = 125; o[2] = 80; return true; }, seed: 5, ...extra,
  }, false);
  await w.init();
  return w;
}
const lift = (w: Weather, x: number, y: number, z: number) => w.windAt(x, y, z, new Float64Array(3), false)[1];

describe('the moving air', () => {
  it('rises on the windward side of a ridge and sinks behind it', async () => {
    const w = await make({ thermals: 0, windSpeed: 25 });
    expect(lift(w, 0, height(0, 500) + 60, 500)).toBeGreaterThan(1);
    expect(lift(w, 0, height(0, -500) + 60, -500)).toBeLessThan(-0.8);
  });

  it('has a thermal in front of launch that a pilot reaches with height to spare', async () => {
    const w = await make(), y0 = height(launch.x, launch.z);
    const house = w.thermals.filter((t) => { const d = Math.hypot(t.x - launch.x, t.z - launch.z); return t.active > 0.5 && d < 2600 && t.z > launch.z && y0 - d / 8 - t.ground > 60; });
    expect(house.length).toBeGreaterThan(0);
    const t = house[0], y = t.ground + 350, l = w.lean(t, y);
    // strong enough to climb in, and gone a few hundred metres away
    expect(lift(w, t.x + l.x, y, t.z + l.z)).toBeGreaterThan(2);
    expect(lift(w, t.x + l.x + 420, y, t.z + l.z)).toBeLessThan(1);
  });

  it('has no thermals at night or when they are switched off', async () => {
    expect((await make({ thermals: 0 })).thermals).toHaveLength(0);
    expect((await make({ time: 22 })).heating()).toBe(0);
  });

  it('comes along on a long flight and keeps the thermals that are already there', async () => {
    const w = await make(), before = new Set(w.thermals), f0 = w.coarseField!;
    expect(await w.recentre(7000, 0)).toBe(true);
    const f = w.coarseField!, half = (f.n * f.cell) / 2;
    expect(Math.abs(f.ox + half - 7000)).toBeLessThan(200);
    expect(f).not.toBe(f0);
    const kept = w.thermals.filter((t) => before.has(t)).length;
    expect(kept).toBeGreaterThan(w.thermals.length * 0.4);
    expect(w.thermals.some((t) => t.x > f0.ox + f0.n * f0.cell)).toBe(true);
  });
});
