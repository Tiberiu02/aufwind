/** Whole flights in moving air: the same at every frame rate, and nothing breaks whatever the hands do. */
import { describe, expect, it } from 'vitest';
import { airDensity, noise3, rng } from '../src/core/math';
import { Session, type PilotInput } from '../src/game/session';
import type { Weather } from '../src/sim/weather';
import { WINGS } from '../src/sim/wings';
import { GeoFrame } from '../src/world/geo';

const geo = new GeoFrame({ lat: 46.7, lon: 7.8 }), at = { lat: 46.7, lon: 7.8 };
const none: PilotInput = { brakeL: 0, brakeR: 0, shift: 0, bar: 0, launch: false };
const hills = (x: number, z: number) => 500 + 60 * Math.sin(x / 90) + 40 * Math.cos(z / 60);
/** Wind from the north with eddies of about 20 m, `rough` m/s strong. */
const air = (wind: number, rough: number) => ({
  update() {}, sigmaAt: () => rough, density: (y: number) => airDensity(y),
  windAt(_x: number, _y: number, _z: number, o: Float64Array) { o[0] = 0; o[1] = 0; o[2] = wind; return o; },
  turbulenceAt(x: number, y: number, z: number, s: number, o: Float64Array) { for (let k = 0; k < 3; k++) o[k] = 2 * s * noise3(x / 20 + k * 7.3, y / 20, z / 20); },
}) as unknown as Weather;

describe('a flight', () => {
  it('goes the same way at 30, 60 and 144 pictures a second', () => {
    const fly = (fps: number) => {
      const s = new Session(WINGS[1], air(3, 0.6), { heightAt: () => 0, isWater: () => false, obstacle: () => null }, geo, { ...at, heading: 0 }, at);
      s.startAirborne(0, 1500, 0, 0);
      for (let i = 0; i < 20 * fps; i++) { const t = i / fps; s.update(1 / fps, { ...none, brakeR: t > 3 && t < 9 ? 0.4 : 0, shift: t > 3 && t < 9 ? 0.8 : 0, brakeL: t > 12 && t < 13 ? 0.6 : 0 }); }
      return s.g.pos;
    };
    const a = fly(60);
    for (const fps of [30, 144]) { const b = fly(fps); expect(Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]), `${fps}`).toBeLessThan(4); }
  });

  it('survives wild hands in wild air', () => {
    for (let seed = 1; seed <= 10; seed++) {
      const R = rng(seed), s = new Session(WINGS[seed % WINGS.length], air(R() * 16, R() * 3), { heightAt: hills, isWater: () => false, obstacle: () => null }, geo, { ...at, heading: 0 }, at);
      s.assist = seed % 3 === 0;
      s.startAirborne(0, 1400, 0, R() * 6);
      let hands = none, next = 0;
      for (let i = 0; i < 2500 && !s.over; i++) {
        const dt = R() < 0.02 ? 0.1 : 1 / (30 + R() * 110), pull = () => (R() < 0.4 ? 0 : R() < 0.3 ? 1 : R());
        if ((next -= dt) < 0) { next = R() * 3; hands = { brakeL: pull(), brakeR: pull(), shift: R() * 2 - 1, bar: pull(), ears: R() < 0.1 ? 1 : 0, launch: R() < 0.5 }; }
        s.update(dt, hands);
        const g = s.g, sum = [...g.pos, ...g.vel, ...g.q, ...g.w, ...g.infl, ...g.att, s.vario, s.agl, g.gLoad].reduce((a, b) => a + b);
        if (!Number.isFinite(sum) || Math.hypot(...g.vel) > 60 || g.gLoad > 7) expect.unreachable(`seed ${seed}, picture ${i}: ${Array.from(g.vel)} m/s, ${g.gLoad} g`);
      }
    }
  });
});
