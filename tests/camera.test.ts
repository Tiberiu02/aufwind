import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { DEG, airDensity, clamp, wrapPi } from '../src/core/math';
import { Spring, SpringTurn } from '../src/core/spring';
import type { CameraMode, CameraRig as Rig } from '../src/game/camera';
import { Session, type Ground, type PilotInput } from '../src/game/session';
import { HANG } from '../src/render/canopy';
import type { GliderView } from '../src/render/gliderView';
import { gait } from '../src/render/pilot';
import type { Weather } from '../src/sim/weather';
import { WINGS } from '../src/sim/wings';
import { GeoFrame } from '../src/world/geo';

vi.stubGlobal('matchMedia', () => ({ matches: false }));
const { CameraRig, lens } = await import('../src/game/camera');

const geo = new GeoFrame({ lat: 46.7, lon: 7.8 }), at = { lat: 46.7, lon: 7.8 };
const air = { update() {}, sigmaAt: () => 0.4, density: (y: number) => airDensity(y), windAt: (_x: number, _y: number, _z: number, o: Float64Array) => { o[0] = 0.5; o[1] = 0; o[2] = 3; return o; }, turbulenceAt: (x: number, _y: number, z: number, s: number, o: Float64Array) => { o[0] = s * Math.sin(z / 13); o[1] = s * Math.sin(x / 9 + z / 17); o[2] = 0; } } as unknown as Weather;
/** A bumpy slope to the north that ends in a plain 60 m below. */
const height = (x: number, z: number) => { const d = Math.max(-200, -z); return (d < 140 ? 500 - d * 0.43 : 439.8) + 0.3 * Math.sin(x / 5) * Math.sin(z / 6); };
const ground: Ground = { heightAt: height, isWater: () => false, obstacle: () => null };

/** Launch, two turns, landing and what follows, seen by a camera; `each` runs before every picture. */
function film(mode: CameraMode, steps: () => number, solid?: (x: number, y: number, z: number) => boolean, each: (t: number, rig: Rig, s: Session) => void = () => {}) {
  const s = new Session(WINGS[1], air, ground, geo, { ...at, heading: 0 }, at), g = s.g, q = new THREE.Quaternion(), cam = new THREE.PerspectiveCamera(58, 1.6, 0.5, 1e5), rig = new CameraRig(cam, height, solid);
  s.assist = true;
  rig.set(mode);
  const view = { quaternion: q, setFirstPerson() {}, pilot: { look() {}, stride: -1 }, hang: (o: THREE.Vector3) => o.set(0, g.pilotY + HANG, 0).applyQuaternion(q).add(new THREE.Vector3(g.pos[0], g.pos[1], g.pos[2])) } as unknown as GliderView;
  const out: { t: number; dt: number; phase: string; p: THREE.Vector3; q: THREE.Quaternion; g: THREE.Vector3; fov: number }[] = [];
  for (let t = 0, over = 0; over < 9 && t < 120;) {
    const dt = steps(), f = s.flightTime, turn = f > 8 && f < 13 ? 1 : f > 14 && f < 19 ? -1 : 0, flare = s.phase === 'runout' || (f > 6 && s.agl < 2.5) ? 1 : 0;
    const hands: PilotInput = { brakeL: Math.max(flare, turn < 0 ? 0.3 : 0), brakeR: Math.max(flare, turn > 0 ? 0.3 : 0), shift: clamp(turn, -1, 1), bar: 0, launch: t > 1 && f === 0 };
    t += dt;
    s.update(dt, hands);
    if (s.over) over += dt;
    q.set(g.q[0], g.q[1], g.q[2], g.q[3]);
    view.pilot.stride = s.phase !== 'fly' && s.runSpeed > 0.3 ? (Math.max(0, view.pilot.stride) + gait(s.runSpeed).rate * dt) % 1 : -1;
    each(t, rig, s);
    rig.update(dt, s, view);
    out.push({ t, dt, phase: s.phase, p: cam.position.clone(), q: cam.quaternion.clone(), g: new THREE.Vector3(g.pos[0], g.pos[1], g.pos[2]), fov: cam.fov });
  }
  return out;
}
type Shot = ReturnType<typeof film>;
/** The largest change of speed from one picture to the next: of the place, m/s, and of the direction, degrees/s. */
function leaps(o: Shot) {
  let move = 0, turn = 0;
  for (let i = 3; i < o.length; i++) {
    const [a, b, c] = [o[i - 2], o[i - 1], o[i]];
    move = Math.max(move, c.p.clone().sub(b.p).divideScalar(c.dt).sub(b.p.clone().sub(a.p).divideScalar(b.dt)).length());
    turn = Math.max(turn, Math.abs(c.q.angleTo(b.q) / c.dt - b.q.angleTo(a.q) / b.dt) / DEG);
  }
  return { move, turn };
}
const hz = (n: number) => () => 1 / n;

describe('springs', () => {
  it('follow even motion exactly and swallow leaps without a jerk, whatever the frame rate', () => {
    for (const n of [30, 60, 120]) {
      const a = new Spring(5, 1), b = new Spring(5), c = new Spring(5);
      a.set(0, 3); b.set(0); c.set(0);
      let v = 0;
      for (let i = 1; i <= n * 2; i++) { a.to((3 * i) / n, 1 / n); b.to((3 * i) / n, 1 / n); c.to(1, 1 / n); if (i <= n / 5) v = c.at; }
      expect(a.at).toBeCloseTo(6, 6);
      expect(b.at).toBeCloseTo(6 - (2 * 3) / 5, 3);
      expect(Math.abs(v - 1 + 2 * Math.exp(-1))).toBeLessThan(0.035);
      expect(c.at).toBeCloseTo(1, 2);
    }
    const t = new SpringTurn(5, 1), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i <= 600; i++) t.to(q.setFromAxisAngle(up, i / 60), 1 / 60); // more than once round
    expect(t.at.angleTo(q)).toBeLessThan(1e-3);
  });
});

describe('the camera', () => {
  it('does not leap when the flight goes from one phase to the next', () => {
    for (const mode of ['chase', 'orbit', 'pilot'] as const) {
      const o = film(mode, hz(60)), l = leaps(o);
      expect([...new Set(o.map((x) => x.phase))]).toEqual(expect.arrayContaining(['ready', 'inflate', 'run', 'fly', 'runout', 'landed']));
      expect(l.move, mode).toBeLessThan(mode === 'pilot' ? 2 : 0.4);
      expect(l.turn, mode).toBeLessThan(mode === 'pilot' ? 8 : 2);
    }
  });
  it('stays calm when the glider hits the ground hard', () => {
    // pushed down from 40 m with more and more speed
    const o = film('chase', hz(60), undefined, (t, _rig, s) => { if (t > 9 && s.phase === 'fly') s.g.vel[1] = Math.min(s.g.vel[1], -(t - 9) * 6); }), i = o.findIndex((s) => s.t > 9.1);
    expect(o[o.length - 1].phase).toBe('crashed');
    // the glider stops from 30 m/s, the camera takes a moment for it
    expect(leaps(o.slice(i)).move).toBeLessThan(5);
    expect(leaps(o.slice(o.findIndex((s) => s.phase === 'crashed') + 30)).move).toBeLessThan(0.5);
  });
  it('goes the same way at every frame rate', () => {
    const a = film('chase', hz(60)), b = film('chase', hz(120));
    // the flights themselves differ a little, so compare the view of the glider
    for (let i = 0; a[i].phase !== 'landed' && b[i * 2 + 1].phase !== 'landed'; i += 20) expect(a[i].p.clone().sub(a[i].g).distanceTo(b[i * 2 + 1].p.clone().sub(b[i * 2 + 1].g)), `${a[i].t} ${a[i].phase}`).toBeLessThan(0.7);
  });
  it('stays out of the ground and the trees and keeps the pilot in view', () => {
    const tree = (x: number, y: number, z: number) => [[3, 14], [-5, 9], [6, -190], [-9, -215], [12, -230], [-14, -240]].some(([a, b]) => Math.hypot(x - a, z - b) < 2.5 && y < height(a, b) + 17);
    let hidden = 0, inside = 0;
    const o = film('chase', hz(60), tree);
    for (const s of o) {
      if (tree(s.p.x, s.p.y, s.p.z)) inside++;
      expect(s.p.y - height(s.p.x, s.p.z)).toBeGreaterThan(0.59);
      for (const k of [0.4, 0.6, 0.8]) { const q = s.g.clone().lerp(s.p, k); if (q.y < height(q.x, q.z)) { hidden++; break; } }
    }
    expect(inside / o.length).toBeLessThan(0.01);
    expect(hidden).toBe(0);
    expect(leaps(o).move).toBeLessThan(1.6);
  });
  it('swings round the pilot, never through, and softly back after a look around', () => {
    let left = 0, last = 0;
    const o = film('chase', hz(60), undefined, (t, rig) => { if (t > 9 && t < 9.4) { rig.look(-30, 0); left = t; } last = t; });
    expect(last).toBeGreaterThan(left + 10);
    for (const s of o) expect(s.p.distanceTo(s.g)).toBeGreaterThan(9);
    const back = o.filter((s) => s.t > left + 1.5 && s.t < left + 8), yaw = back.map((s) => Math.atan2(s.g.x - s.p.x, -(s.g.z - s.p.z)));
    let fast = 0;
    for (let i = 1; i < yaw.length; i++) fast = Math.max(fast, Math.abs(wrapPi(yaw[i] - yaw[i - 1])) * 60);
    expect(fast).toBeLessThan(2.6);
    expect(leaps(back).turn).toBeLessThan(6);
  });
  it('cuts to another view with one clean cut', () => {
    const o = film('chase', hz(60), undefined, (t, rig) => { if (t > 12 && rig.mode === 'chase') rig.set('pilot'); }), i = o.findIndex((s) => s.t > 12);
    expect(o[i - 1].p.distanceTo(o[i - 1].g)).toBeGreaterThan(9);
    expect(o[i].p.distanceTo(o[i].g)).toBeLessThan(1.5);
    expect(leaps(o.slice(i - 1 + 1)).move).toBeLessThan(4);
  });
  it('has a lens for every shape of screen', () => {
    expect(lens(58, 16 / 9)).toBe(58);
    expect(lens(58, 390 / 844)).toBeGreaterThan(75);
    expect(lens(58, 844 / 390)).toBeLessThan(56);
    for (let a = 0.4; a < 2.6; a += 0.01) expect(Math.abs(lens(58, a + 0.01) - lens(58, a))).toBeLessThan(1.2);
  });
});
