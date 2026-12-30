import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { airDensity } from '../src/core/math';
import { Ghost, GhostWriter } from '../src/game/ghost';
import type { Recorder as Rec } from '../src/game/replay';
import { Session } from '../src/game/session';
import type { Weather } from '../src/sim/weather';
import { wingById } from '../src/sim/wings';
import { GeoFrame } from '../src/world/geo';

vi.stubGlobal('matchMedia', () => ({ matches: false }));
const { Film, Recorder } = await import('../src/game/replay');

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
    // the attitude too: its rate must not change in steps at every recorded frame
    let step = 0;
    const seen: THREE.Quaternion[] = [];
    for (let t = 9; t < 14; t += 1 / 60) {
      rec.restore(t, s);
      seen.push(new THREE.Quaternion(s.g.q[0], s.g.q[1], s.g.q[2], s.g.q[3]));
      const n = seen.length;
      if (n > 2) step = Math.max(step, Math.abs(seen[n - 1].angleTo(seen[n - 2]) - seen[n - 2].angleTo(seen[n - 3])) * 60);
    }
    expect(step).toBeLessThan(0.05);
    rec.restore(30, s);
    expect(s.phase).toBe('fly');
    expect(s.g.brakeL).toBeCloseTo(0.35, 1);
    expect(s.g.bank).toBeLessThan(-0.2);
  });
  it('is filmed by a calm crew', () => {
    // a mountain on one side and a wood below the way
    const height = (x: number, z: number) => Math.max(0, 1612 - Math.hypot(x - 120, z + 330) * 1.4), tree = (x: number, y: number, z: number) => y < 1390 && Math.sin(x / 7) * Math.sin(z / 7) > 0.8;
    for (const pace of [1, 4]) {
      const cam = new THREE.PerspectiveCamera(58, 1.7, 0.5, 1e5), film = new Film(rec as Rec, height, tree), at: THREE.Vector3[] = [], to: THREE.Quaternion[] = [];
      let shot: unknown = null, cuts = 0, began = 0, shortest = 99;
      for (let t = 1; t < 55; t += pace / 60) {
        rec.restore(t, s);
        film.update(1 / 60, t, pace, s, cam);
        cam.updateMatrixWorld();
        const now = (film as unknown as { shot: unknown }).shot, p = new THREE.Vector3(s.g.pos[0], s.g.pos[1] + 2.5, s.g.pos[2]), on = p.clone().project(cam);
        if (now !== shot) { if (shot) shortest = Math.min(shortest, t - began); shot = now; began = t; cuts++; at.length = to.length = 0; }
        at.push(cam.position.clone()); to.push(cam.quaternion.clone());
        const n = at.length;
        expect(cam.position.y).toBeGreaterThan(height(cam.position.x, cam.position.z) + 0.5);
        expect(tree(cam.position.x, cam.position.y, cam.position.z)).toBe(false);
        expect(Math.hypot(on.x, on.y)).toBeLessThan(0.4); // well inside the picture
        expect(cam.position.distanceTo(p)).toBeGreaterThan(7);
        if (n > 1) expect(to[n - 1].angleTo(to[n - 2]) * 60, `pan at ${t}`).toBeLessThan(1.1 * pace);
        if (n > 2) expect(at[n - 1].clone().addScaledVector(at[n - 2], -2).add(at[n - 3]).length() * 60).toBeLessThan(0.6 * pace * pace);
      }
      expect(cuts).toBeGreaterThan(pace > 1 ? 2 : 5);
      expect(shortest).toBeGreaterThan(3);
    }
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
