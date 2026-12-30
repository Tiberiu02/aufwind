import { describe, expect, it } from 'vitest';
import { Glider } from '../src/sim/glider';
import { WINGS, wingById } from '../src/sim/wings';

const RHO = 1.1116; // 1000 m
const DEG = 180 / Math.PI;
const input = { brakeL: 0, brakeR: 0, shift: 0, bar: 0 };

function settle(g: Glider, inp = input, seconds = 20) {
  for (let i = 0; i < seconds * 240; i++) {
    g.updateControls(inp, 1 / 240);
    g.step(1 / 240, RHO);
  }
}

describe('gliders match their data sheets', () => {
  for (const w of WINGS) {
    it(w.name, () => {
      const g = new Glider(w);
      const trim = g.steady(0, 0);
      expect(trim.speed * 3.6).toBeCloseTo(w.trimSpeed, 1);
      expect(trim.glide).toBeCloseTo(w.trimGlide, 1);
      const top = g.steady(0, 1);
      expect(top.speed * 3.6).toBeCloseTo(w.topSpeed, 1);
      expect(top.glide).toBeCloseTo(w.topGlide, 1);
      const slow = g.steady(0.7, 0);
      expect(slow.speed).toBeLessThan(trim.speed * 0.78);
    });
  }
});

describe('a wing that has been solved before', () => {
  it('is exactly the same', () => {
    // another name makes it another wing for the memory, but not for the air
    for (const w of WINGS) {
      const state = (g: Glider) => { const { spec: _, ...rest } = g as unknown as Record<string, unknown>; return JSON.stringify(rest, (_k, v: unknown) => (v instanceof Float64Array ? [...v] : v)); };
      new Glider(w);
      expect(state(new Glider({ ...w, colors: WINGS[0].colors }))).toBe(state(new Glider({ ...w, blurb: 'searched anew' })));
    }
  });
});

describe('behaviour in flight', () => {
  it('settles into its trim glide and stays level', () => {
    const g = new Glider(wingById('kite'));
    g.reset(0, 1000, 0, 0.7);
    settle(g, input, 30);
    expect(g.airspeed * 3.6).toBeCloseTo(39.7, 0);
    expect(g.vel[1]).toBeGreaterThan(-1.25);
    expect(g.vel[1]).toBeLessThan(-0.95);
    expect(Math.abs(g.bank * DEG)).toBeLessThan(0.5);
    expect(g.heading).toBeCloseTo(0.7, 1);
  });

  it('turns towards the pulled brake and the weight shift', () => {
    const g = new Glider(wingById('kite'));
    g.reset(0, 1000, 0, 0);
    settle(g, { ...input, brakeR: 0.3, shift: 1 }, 6);
    expect(g.bank * DEG).toBeGreaterThan(18);
    expect(-g.w[1]).toBeGreaterThan(0.2);
    const l = new Glider(wingById('kite'));
    l.reset(0, 1000, 0, 0);
    settle(l, { ...input, brakeL: 0.3, shift: -1 }, 6);
    expect(l.bank * DEG).toBeLessThan(-18);
  });

  it('flares: pulling both brakes from trim stops the sink for a moment', () => {
    const g = new Glider(wingById('stork'));
    g.reset(0, 1000, 0, 0);
    settle(g, input, 15);
    let best = -9;
    for (let i = 0; i < 2 * 240; i++) {
      g.updateControls({ ...input, brakeL: 1, brakeR: 1 }, 1 / 240);
      g.step(1 / 240, RHO);
      best = Math.max(best, g.vel[1]);
    }
    expect(best).toBeGreaterThan(-0.1);
    expect(Math.hypot(g.vel[0], g.vel[2])).toBeLessThan(8);
  });

  it('stalls when the brakes stay buried and flies again when they are released', () => {
    const g = new Glider(wingById('kite'));
    g.reset(0, 2000, 0, 0);
    settle(g, { ...input, brakeL: 1, brakeR: 1 }, 6);
    expect(g.stalled).toBeGreaterThan(0.7);
    expect(g.vel[1]).toBeLessThan(-4);
    settle(g, input, 15);
    expect(g.stalled).toBeLessThan(0.05);
    expect(g.vel[1]).toBeGreaterThan(-1.8);
  });

  it('spirals down hard when a turn is held, then recovers', () => {
    const g = new Glider(wingById('kite'));
    g.reset(0, 3000, 0, 0);
    settle(g, { ...input, brakeR: 0.65, shift: 1 }, 14);
    expect(g.vel[1]).toBeLessThan(-8);
    expect(g.gLoad).toBeGreaterThan(2);
    settle(g, input, 20);
    expect(g.vel[1]).toBeGreaterThan(-2);
    expect(Math.abs(g.bank * DEG)).toBeLessThan(12);
  });

  it('spins when one brake is buried, and flies on when it is let go', () => {
    const g = new Glider(wingById('kite'));
    g.reset(0, 3000, 0, 0);
    settle(g, input, 6);
    let turned = 0, last = g.heading, slip = 0;
    for (let i = 0; i < 5; i++) {
      settle(g, { ...input, brakeR: 1 }, 1);
      turned += Math.atan2(Math.sin(g.heading - last), Math.cos(g.heading - last)); last = g.heading;
      const d = Math.atan2(g.vel[0], -g.vel[2]) - g.heading;
      slip = Math.max(slip, Math.abs(Math.atan2(Math.sin(d), Math.cos(d))));
    }
    expect(turned * DEG).toBeGreaterThan(130);
    expect(slip * DEG).toBeGreaterThan(40); // it turns on the spot, not in a curve
    settle(g, input, 14);
    expect(g.stalled).toBeLessThan(0.05);
    expect(g.vel[1]).toBeGreaterThan(-1.8);
    expect(Math.abs(g.bank * DEG)).toBeLessThan(8);
  });

  it('has hands that start and stop softly but reach the seat in half a second', () => {
    const g = new Glider(wingById('kite'));
    g.reset(0, 1000, 0, 0);
    settle(g, input, 6);
    let v = 0, before = 0, jerk = 0, t = 0, load = g.gLoad, kick = 0;
    for (let i = 0; i < 240; i++) {
      g.updateControls({ ...input, brakeL: 0.6, brakeR: 0.6 }, 1 / 240);
      g.step(1 / 240, RHO);
      const now = (g.brakeR - before) * 240;
      jerk = Math.max(jerk, Math.abs(now - v)); v = now; before = g.brakeR;
      kick = Math.max(kick, Math.abs(g.gLoad - load) * 240); load = g.gLoad;
      if (!t && g.brakeR > 0.57) t = i / 240;
    }
    expect(jerk).toBeLessThan(0.4); // the hand's speed never jumps
    expect(kick).toBeLessThan(2.5); // and nor does the load, g per second
    expect(t).toBeLessThan(0.5);
  });

  it('falls behind the pilot on flying into rising air and dives where it ends', () => {
    const g = new Glider(wingById('kite'));
    g.reset(0, 1000, 0, 0);
    settle(g, input, 12);
    const level = g.pitch, z0 = g.pos[2];
    let back = 0, dive = 0, i = 0;
    for (let d = 0; d < 260; d = z0 - g.pos[2], i++) {
      const up = 2 * Math.min(1, Math.max(0, d / 15)) * Math.min(1, Math.max(0, (130 - d) / 15));
      for (let k = 0; k < g.windS.length; k += 3) g.windS[k + 1] = up;
      g.windP[1] = up;
      g.step(1 / 240, RHO);
      const p = (g.pitch - level) * DEG;
      if (d < 45) back = Math.max(back, p); else if (d > 120) dive = Math.min(dive, p);
    }
    expect(back).toBeGreaterThan(2);
    expect(back).toBeLessThan(10);
    expect(dive).toBeLessThan(-4);
    expect(dive).toBeGreaterThan(-15);
  });
});
