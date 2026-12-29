import { describe, expect, it } from 'vitest';
import { airDensity } from '../src/core/math';
import { Ghost, GhostWriter } from '../src/game/ghost';
import { Recorder } from '../src/game/replay';
import { Session } from '../src/game/session';
import type { Weather } from '../src/sim/weather';
import { wingById } from '../src/sim/wings';
import { GeoFrame } from '../src/world/geo';

const calm = {
  update() {}, sigmaAt: () => 0.05, density: (y: number) => airDensity(y),
  windAt: (_x: number, _y: number, _z: number, o: Float64Array) => o.fill(0),
  turbulenceAt: (_x: number, _y: number, _z: number, _s: number, o: Float64Array) => { o.fill(0); },
} as unknown as Weather;
const ll = { lat: 46.7, lon: 7.8 };

/** A minute with turns, recorded and written down as a ghost; also keeps where the glider really was. */
function flight() {
  const s = new Session(wingById('kite'), calm, { heightAt: () => 0, isWater: () => false, obstacle: () => null }, new GeoFrame(ll), { ...ll, heading: 0 }, ll);
  s.startAirborne(100, 1500, -50, 0.4);
  const rec = new Recorder(), ghost = new GhostWriter({ x: 0, y: 1400, z: 0 }), truth: { t: number; p: number[]; bank: number }[] = [];
  for (let i = 0; i < 60 * 90; i++) {
    const t = i / 90, turn = t > 10 && t < 40;
    s.update(1 / 90, { brakeL: turn ? 0.35 : 0, brakeR: 0, shift: turn ? -1 : 0, bar: 0, launch: false });
    rec.update(1 / 90, s); ghost.update(s.flightTime, s);
    truth.push({ t: (i + 1) / 90, p: [...s.g.pos], bank: s.g.bank });
  }
  return { s, rec, ghost, truth };
}

describe('recording a flight', () => {
  const { s, rec, ghost, truth } = flight();
  it('plays back smoothly where the glider was', () => {
    expect(rec.length).toBeGreaterThan(59);
    let worst = 0, last: number[] | null = null, jump = 0;
    for (let t = 1; t < 59; t += 0.037) {
      rec.restore(t, s);
      const at = truth[Math.round((t + truth[0].t) * 90) - 1];
      worst = Math.max(worst, Math.hypot(s.g.pos[0] - at.p[0], s.g.pos[1] - at.p[1], s.g.pos[2] - at.p[2]));
      if (last) jump = Math.max(jump, Math.abs(Math.hypot(s.g.pos[0] - last[0], s.g.pos[1] - last[1], s.g.pos[2] - last[2]) / 0.037 - s.g.airspeed));
      last = [...s.g.pos];
    }
    expect(worst).toBeLessThan(0.3);
    expect(jump).toBeLessThan(0.8);
    rec.restore(30, s);
    expect(s.phase).toBe('fly');
    expect(s.g.brakeL).toBeCloseTo(0.35, 1);
    expect(s.g.bank).toBeLessThan(-0.2);
  });
  it('fits a ghost into a short text and brings it back', () => {
    const text = ghost.text;
    expect(text.length).toBeLessThan(60 * 90);
    const g = new Ghost(text, { x: 0, y: 1400, z: 0 });
    expect(g.length).toBeGreaterThan(58);
    for (const t of [3.1, 17.4, 33.3, 55]) {
      const at = truth[Math.round(t * 90) - 1].p, off = g.update(t, at[0], at[2]);
      expect(off).not.toBeNull();
      expect(off!).toBeLessThan(1);
      expect(Math.abs(g.mesh.position.y - at[1])).toBeLessThan(1);
    }
    expect(g.update(80, 0, 0)).toBeNull();
    g.dispose();
  });
});
