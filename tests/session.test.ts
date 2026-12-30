import { describe, expect, it } from 'vitest';
import { DEG, airDensity, wrapPi } from '../src/core/math';
import { HANG } from '../src/render/canopy';
import { STAND, Session, type Ground, type PilotInput } from '../src/game/session';
import type { Weather } from '../src/sim/weather';
import { WINGS } from '../src/sim/wings';
import { GeoFrame } from '../src/world/geo';

const geo = new GeoFrame({ lat: 46.7, lon: 7.8 });
/** Wind from the north, i.e. straight onto a launch that faces north. */
const air = (speed: number, up = 0) => ({
  update() {},
  windAt(_x: number, _y: number, _z: number, o: Float64Array) { o[0] = 0; o[1] = up; o[2] = speed; return o; },
  sigmaAt: () => 0.1, density: (y: number) => airDensity(y),
  turbulenceAt(_x: number, _y: number, _z: number, _s: number, o: Float64Array) { o.fill(0); },
}) as unknown as Weather;
const ground = (h: (d: number) => number): Ground => ({ heightAt: (_x, z) => h(-z), isWater: () => false, obstacle: () => null });
const slope = (deg: number) => ground((d) => 1500 - Math.max(-60, d) * Math.tan(deg * DEG));
const hands: PilotInput = { brakeL: 0, brakeR: 0, shift: 0, bar: 0, launch: false };

function launch(g: Ground, wind: number, wing = WINGS[1], up = 0) {
  const s = new Session(wing, air(wind, up), g, geo, { lat: 46.7, lon: 7.8, heading: 0 }, { lat: 46.72, lon: 7.8 });
  s.assist = true;
  let off = 0;
  for (let i = 0; i < 60 * 30 && !s.over; i++) {
    s.update(1 / 60, { ...hands, launch: s.phase !== 'fly' });
    if (s.phase === 'fly' && !off) off = s.time;
    if (off && s.time > off + 6) break;
  }
  return { s, off };
}

describe('launching', () => {
  for (const wing of WINGS) for (const [name, g] of [['a gentle slope', slope(14)], ['a normal slope', slope(24)], ['a steep slope', slope(38)]] as const) {
    it(`${wing.name} takes off from ${name}`, () => {
      for (const wind of [0, 2, 5]) {
        const { s, off } = launch(g, wind, wing);
        expect(s.phase, `${wind} m/s`).toBe('fly');
        expect(off).toBeLessThan(name === 'a gentle slope' ? 14 : 9);
        expect(Math.abs(wrapPi(s.g.heading))).toBeLessThan(0.3);
        expect(s.agl).toBeGreaterThan(1);
      }
    });
  }
  it('takes off over a cliff edge in ridge wind without being thrown about', () => {
    const cliff = ground((d) => (d < 12 ? 200 - 0.1 * d : 198.8 - (d - 12) * 1.05));
    for (const wind of [4, 6, 8]) {
      const { s } = launch(cliff, wind, WINGS[1], 1);
      expect(s.phase, `${wind} m/s`).toBe('fly');
      expect(Math.abs(wrapPi(s.g.heading))).toBeLessThan(0.3);
      expect(s.stats.maxSpeed).toBeLessThan(16);
    }
  });
});

describe('the run', () => {
  it('ends below trim speed, with a little brake that is let up softly in the air', () => {
    for (const [deg, most] of [[14, 10.4], [24, 10], [35, 9]] as const) {
      const s = new Session(WINGS[1], air(0), slope(deg), geo, { lat: 46.7, lon: 7.8, heading: 0 }, { lat: 46.72, lon: 7.8 });
      s.assist = true;
      let brake = 0, step = 0, was = 0, off = 0;
      for (let i = 0; i < 60 * 14 && s.flightTime < 4; i++) {
        s.update(1 / 60, { ...hands, launch: s.phase !== 'fly' });
        if (s.phase === 'fly' && !off) off = Math.hypot(s.g.vel[0], s.g.vel[2]);
        brake = Math.max(brake, s.g.brakeL); step = Math.max(step, Math.abs(s.g.brakeL - was)); was = s.g.brakeL;
      }
      expect(off, `${deg} degrees`).toBeLessThan(most);
      expect(brake).toBeGreaterThan(0.2);
      expect(step).toBeLessThan(0.07);
      expect(s.g.brakeL).toBeLessThan(0.01);
      expect(s.agl).toBeGreaterThan(3);
    }
  });
});

describe('steering on the run', () => {
  it('leans the wing and carries the turn into the air without a jump', () => {
    const s = new Session(WINGS[1], air(2), slope(24), geo, { lat: 46.7, lon: 7.8, heading: 0 }, { lat: 46.72, lon: 7.8 });
    s.assist = true;
    let lean = 0, jump = 0, was = 0;
    for (let i = 0; i < 60 * 8 && s.flightTime < 1.5; i++) {
      s.update(1 / 60, { ...hands, launch: s.phase !== 'fly', brakeR: 0.35, shift: 0.5 });
      jump = Math.max(jump, Math.abs(s.g.bank - was)); was = s.g.bank;
      if (s.phase === 'run') lean = s.g.bank;
    }
    expect(s.phase).toBe('fly');
    expect(lean).toBeGreaterThan(0.03);
    expect(jump).toBeLessThan(0.02);
    expect(s.g.heading).toBeGreaterThan(0.15);
  });
});

describe('a hop that comes down at the launch again', () => {
  // A short bump throws the pilot into the air, then the ground goes on level.
  const bump = ground((d) => (d < 14 ? 100 : 100 - Math.min(3, (d - 14) * 0.5)));
  it('lays the wing out again instead of ending the flight', () => {
    const s = new Session(WINGS[1], air(4), bump, geo, { lat: 46.7, lon: 7.8, heading: 0 }, { lat: 46.72, lon: 7.8 });
    s.assist = true;
    let flew = false;
    for (let i = 0; i < 60 * 40; i++) { flew ||= s.phase === 'fly'; s.update(1 / 60, { ...hands, launch: !flew }); if (flew && s.phase === 'ready') break; }
    expect(flew).toBe(true);
    expect(s.phase).toBe('ready');
    expect(s.flightTime).toBe(0);
  });
});

describe('landing', () => {
  const flat = ground(() => 500);
  const approach = (flareAt: number, wing = WINGS[1], fps = 60) => {
    const s = new Session(wing, air(1.5), flat, geo, { lat: 46.7, lon: 7.8, heading: 0 }, { lat: 46.7, lon: 7.8 });
    s.assist = true;
    s.startAirborne(0, 525, 0, 0);
    s.flightTime = 30;
    let letUp = 0, last = 0;
    for (let i = 0; i < 60 * fps && !s.over; i++) {
      const f = s.phase !== 'fly' || s.agl < flareAt ? 1 : 0;
      s.update(1 / fps, { ...hands, brakeL: f, brakeR: f });
      if (s.phase === 'fly') { letUp += Math.max(0, last - s.g.brakeL); last = s.g.brakeL; }
    }
    return Object.assign(s, { letUp });
  };
  it('a flare at two and a half metres is soft', () => {
    const s = approach(2.5);
    expect(s.phase).toBe('landed');
    expect(s.stats.touchVs).toBeLessThan(1.3);
    expect(s.stats.touchGs).toBeLessThan(6);
  });
  it('relaxed, both hands down anywhere between one and six metres lands softly and slowly, with one steady pull', () => {
    for (const wing of WINGS) for (const from of [1, 1.5, 2.5, 4, 6]) {
      if (from === 1 && wing.id === 'falcon') continue; // gone in half a second at its speed
      const s = approach(from, wing), what = `${wing.name} from ${from} m`;
      expect(s.phase, what).toBe('landed');
      expect(s.stats.touchVs, what).toBeLessThan(0.9);
      expect(s.stats.touchGs, what).toBeLessThan((wing.trimSpeed / 3.6) * 0.72);
      expect(s.letUp, what).toBeLessThan(0.35);
    }
  });
  it('lands the same at 30 and at 144 pictures a second', () => {
    const a = approach(2.5, WINGS[1], 30), b = approach(2.5, WINGS[1], 144);
    expect(Math.abs(a.stats.touchVs - b.stats.touchVs)).toBeLessThan(0.1);
    expect(Math.abs(a.stats.touchGs - b.stats.touchGs)).toBeLessThan(0.3);
    expect(Math.abs(a.g.pos[2] - b.g.pos[2])).toBeLessThan(1.5);
  });
  it('touches down without a jump: the bank levels out, the knees give and straighten again', () => {
    const s = new Session(WINGS[1], air(1.5), flat, geo, { lat: 46.7, lon: 7.8, heading: 0 }, { lat: 46.7, lon: 7.8 });
    s.startAirborne(0, 515, 0, 0);
    s.flightTime = 30;
    const STANDING = 500 + STAND - s.g.pilotY - HANG;
    let bank = 0, y = 0, step = 0, turn = 0, knees = 0, was = '';
    for (let i = 0; i < 60 * 30 && !s.over; i++) {
      s.update(1 / 60, { ...hands, brakeR: 0.35, shift: 0.6 });
      if (was) { step = Math.max(step, Math.abs(s.g.pos[1] - y)); if (s.phase !== was) turn = Math.abs(s.g.bank - bank); }
      if (s.phase === 'runout') knees = Math.max(knees, STANDING - s.g.pos[1]);
      bank = s.g.bank; y = s.g.pos[1]; was = s.phase;
    }
    expect(s.phase).toBe('landed');
    expect(turn).toBeLessThan(0.06);
    expect(step).toBeLessThan(0.05);
    expect(knees).toBeGreaterThan(0.03);
    expect(s.g.pos[1]).toBeCloseTo(STANDING, 2);
  });
  it('without a flare the pilot still walks away, but faster', () => {
    const s = approach(0);
    expect(s.phase).toBe('landed');
    expect(s.stats.touchGs).toBeGreaterThan(7);
  });

  it('comes to rest where it belongs: in the water, on the ground in front of a wall, on a roof, up in a tree', () => {
    for (const [place, y] of [['water', 0], ['wall', 0], ['roof', 6], ['tree', 3]] as const) {
      const what = place === 'wall' || place === 'roof' ? 'house' : place, from = place === 'roof' ? -10 : -60, top = place === 'roof' ? 506 : 507;
      const g: Ground = { heightAt: () => 500, isWater: () => what === 'water', obstacle: (_x, h, z, r) => (what !== 'water' && z < from && h < top + r ? what : null) };
      const s = new Session(WINGS[1], air(1.5), g, geo, { lat: 46.7, lon: 7.8, heading: 0 }, { lat: 46.7, lon: 7.8 });
      s.startAirborne(0, 512, 0, 0);
      s.flightTime = 30;
      let last = s.g.pos[1], jump = 0;
      for (let i = 0; i < 60 * 30; i++) { s.update(1 / 60, hands); jump = Math.max(jump, Math.abs(s.g.pos[1] - last)); last = s.g.pos[1]; }
      expect(s.phase).toBe(what === 'house' ? 'crashed' : what);
      expect(jump, what).toBeLessThan(0.12); // never moved about in one go
      const feet = s.g.pos[1] + s.g.pilotY + HANG - STAND - 500;
      if (what === 'tree') expect(feet).toBeGreaterThan(y); else expect(Math.abs(feet - y), place).toBeLessThan(place === 'roof' ? 0.4 : 0.1);
      if (place === 'wall') expect(s.g.pos[2]).toBeGreaterThan(-61);
    }
  });
});
