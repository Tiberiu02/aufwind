import { describe, expect, it } from 'vitest';
import { Session, type PilotInput } from '../src/game/session';
import { airDensity } from '../src/core/math';
import { easeHands, Steering } from '../src/game/steering';
import { moveTo, putDown, readHands } from '../src/game/thumbs';
import type { Weather } from '../src/sim/weather';
import { WINGS, type WingSpec } from '../src/sim/wings';
import { GeoFrame } from '../src/world/geo';

const geo = new GeoFrame({ lat: 46.7, lon: 7.8 });
const calm = {
  update() {}, sigmaAt: () => 0.1, density: (y: number) => airDensity(y),
  windAt: (_x: number, _y: number, _z: number, o: Float64Array) => o.fill(0),
  turbulenceAt: (_x: number, _y: number, _z: number, _s: number, o: Float64Array) => { o.fill(0); },
} as unknown as Weather;
const deg = 180 / Math.PI;

function airborne(wing: WingSpec, relaxed: boolean) {
  const s = new Session(wing, calm, { heightAt: () => 0, isWater: () => false, obstacle: () => null }, geo, { lat: 46.7, lon: 7.8, heading: 0 }, { lat: 46.7, lon: 7.8 });
  s.assist = relaxed;
  s.startAirborne(0, 3000, 0, 0);
  /** Flies on and averages bank and sink over the second half. */
  const fly = (sec: number, hands: () => Partial<PilotInput>) => {
    let turned = 0, last = s.g.heading, sink = 0, n = 0, bank = 0, worst = 0;
    for (let i = 0; i < sec * 60; i++) {
      s.update(1 / 60, { brakeL: 0, brakeR: 0, shift: 0, bar: 0, launch: false, ...hands() });
      turned += Math.atan2(Math.sin(s.g.heading - last), Math.cos(s.g.heading - last));
      last = s.g.heading;
      if (i > sec * 30) { sink -= s.g.vel[1]; bank += s.g.bank; worst = Math.max(worst, Math.abs(s.g.bank)); n++; }
    }
    return { turned: turned * deg, sink: sink / n, bank: (bank / n) * deg, worst: worst * deg };
  };
  return { s, fly };
}

describe('turning with keys, a stick or by tilting', () => {
  for (const wing of WINGS) for (const relaxed of [true, false]) it(`${wing.name} ${relaxed ? 'relaxed' : 'in real air'}: circles steadily, then levels out`, () => {
    const { s, fly } = airborne(wing, relaxed), st = new Steering();
    const ask = (v: number, hard = false) => () => {
      const u = st.update(1 / 60, v, hard, s.g);
      return { brakeL: u.left, brakeR: u.right, shift: u.shift };
    };
    fly(8, ask(0));
    const right = fly(60, ask(1));
    expect(right.bank).toBeGreaterThan(22);
    expect(right.worst).toBeLessThan(42);
    expect(right.sink).toBeLessThan(wing.id === 'falcon' ? 3.4 : 2.3);
    expect(right.turned).toBeGreaterThan(900); // a circle in less than 24 s
    expect(fly(8, ask(0)).worst).toBeLessThan(4);
    const left = fly(20, ask(-1));
    expect(left.bank).toBeLessThan(-22);
    fly(6, ask(0));
    expect(fly(14, ask(1, true)).sink).toBeGreaterThan(4); // Shift makes it a spiral dive
    expect(fly(24, ask(0)).worst).toBeLessThan(8);
  });
});

describe('turning with the brake handles, relaxed', () => {
  for (const wing of WINGS) it(`${wing.name} does not wind up into a spiral when one brake is held down`, () => {
    const { s, fly } = airborne(wing, true);
    const pull = (p: number) => () => {
      const h = { left: 0, right: p, shift: Math.min(1, p * 1.5) };
      easeHands(h, s.g);
      return { brakeL: h.left, brakeR: Math.min(0.62, h.right), shift: h.shift };
    };
    fly(8, pull(0));
    const some = fly(40, pull(0.35)), full = fly(40, pull(1));
    expect(some.bank).toBeGreaterThan(10);
    expect(full.bank).toBeGreaterThan(some.bank);
    expect(full.worst).toBeLessThan(55);
    expect(full.sink).toBeLessThan(6);
    // and goes into the turn without swinging past it and back
    fly(20, pull(0));
    let most = 0;
    for (let i = 0; i < 24; i++) { fly(0.25, pull(0.7)); most = Math.max(most, s.g.bank * deg); }
    expect(most - fly(20, pull(0.7)).bank).toBeLessThan(3);
  });
});

describe('letting go of the brake handles, relaxed', () => {
  for (const wing of WINGS) for (const deep of [0.35, 1]) it(`${wing.name} levels out from ${deep === 1 ? 'a deep' : 'a gentle'} pull instead of swinging to the other side`, () => {
    const { s, fly } = airborne(wing, true), st = new Steering(), h = { left: 0, right: 0, shift: 0 }, t = putDown([], 1, 1, 300, 200, 664);
    moveTo(t, 300, 200 + t.travel * deep);
    const thumb = (down: boolean) => () => {
      readHands(down ? [t] : [], h);
      if (down) { easeHands(h, s.g); st.handed(1 / 60); return { brakeL: h.left, brakeR: Math.min(0.62, h.right), shift: h.shift }; }
      const u = st.update(1 / 60, 0, false, s.g);
      return { brakeL: u.left, brakeR: u.right, shift: u.shift };
    };
    fly(8, thumb(false));
    expect(fly(10, thumb(true)).bank).toBeGreaterThan(deep === 1 ? 30 : 12);
    let least = 0;
    for (let i = 0; i < 20; i++) { fly(0.5, thumb(false)); least = Math.min(least, s.g.bank * deg); }
    expect(least).toBeGreaterThan(-4);
    expect(Math.abs(s.g.bank * deg)).toBeLessThan(2);
  });
});
