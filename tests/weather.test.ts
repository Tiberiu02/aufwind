import { describe, expect, it } from 'vitest';
import { Session } from '../src/game/session';
import { Centring, easeHands, Steering } from '../src/game/steering';
import { Weather, type Conditions } from '../src/sim/weather';
import { WINGS } from '../src/sim/wings';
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

  it('carries a circling glider up instead of blowing it out of the thermal', async () => {
    const w = await make({ windSpeed: 14 }), t = w.thermals.filter((q) => q.strength > 4 && q.radius > 150)[0];
    const y = t.ground + 300, l = w.lean(t, y);
    for (const thumbs of [false, true]) {
      const s = new Session(WINGS[1], w, { heightAt: height, isWater: () => false, obstacle: () => null }, geo, { lat: 46.7, lon: 7.8, heading: 0 }, { lat: 46.7, lon: 7.8 });
      const st = new Steering(), c = new Centring(), h = { left: 0, right: 0, shift: 0 };
      s.assist = true;
      s.startAirborne(t.x + l.x - 60, y, t.z + l.z, 0);
      for (let i = 0; i < 120 * 60; i++) {
        t.active = 0.9;
        const tighten = c.update(1 / 60, s.g.climb);
        let u = { left: 0, right: 0, shift: 0 };
        if (thumbs) { h.left = 0; h.right = 0.45; h.shift = 0.65; easeHands(h, s.g, tighten); u = h; } else u = st.update(1 / 60, 1, false, s.g, tighten);
        s.update(1 / 60, { brakeL: u.left, brakeR: u.right, shift: u.shift, bar: 0, launch: false });
      }
      expect(s.g.pos[1] - y).toBeGreaterThan(100);
    }
  }, 30000);

  it('has thermals with an even core, an edge to be felt within seconds, and sinking air around them', async () => {
    const w = await make({ windSpeed: 4 }), sum = [0, 0, 0, 0], list = w.thermals.filter((q) => q.top - q.ground > 900 && q.strength > 4);
    for (const t of list) {
      t.active = 1;
      const y = t.ground + 500, l = w.lean(t, y), r = t.radius * (0.55 + 0.75 * (500 / (t.top - t.ground)) ** 0.45);
      [0, 0.35, 1, 1.4].forEach((d, i) => { for (let a = 0; a < 6; a++) sum[i] += lift(w, t.x + l.x + Math.sin(a) * d * r, y, t.z + l.z + Math.cos(a) * d * r) / t.strength / 6 / list.length; });
    }
    expect(sum[1]).toBeGreaterThan(sum[0] * 0.8);
    expect(sum[2]).toBeLessThan(sum[0] * 0.3);
    expect(sum[3]).toBeLessThan(-0.03);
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

  it('has eddies that pass as slowly after an hour as in the first minutes', async () => {
    const w = await make({ windSpeed: 20 }), o = new Float64Array(3);
    /** Mean rate of change felt by a wing that crosses the air at 11 m/s. */
    const pace = () => {
      let sum = 0, last = 0, x = 0;
      for (let i = 0; i < 6000; i++) {
        w.update(1 / 60, x, 2500, 0);
        x += 11 / 60;
        w.turbulenceAt(x, 2500, 0, 1, o);
        if (i) sum += Math.abs(o[1] - last) * 60;
        last = o[1];
      }
      return sum / 6000;
    };
    const early = pace();
    w.t += 3600;
    const late = pace();
    expect(late / early).toBeGreaterThan(0.6);
    expect(late / early).toBeLessThan(1.6);
  });
});
