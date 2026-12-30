/** The wings against published figures: data sheets, EN 926-2 limits, DHV safety tests. Sources in docs/physics.md. */
import { describe, expect, it } from 'vitest';
import { Glider } from '../src/sim/glider';
import { wingById } from '../src/sim/wings';

const RHO = 1.1116, H = 1 / 240, D = 180 / Math.PI, hands = { brakeL: 0, brakeR: 0, shift: 0, bar: 0, ears: 0 };
type Hands = Partial<typeof hands>;
const fly = (g: Glider, h: Hands, s: number, f: (t: number) => void = () => {}) => { for (let i = 0; i < s * 240; i++) { g.updateControls({ ...hands, ...h }, H); g.step(H, RHO); f(i * H); } };
const ready = (id: string) => { const g = new Glider(wingById(id)); g.reset(0, 3000, 0, 0); fly(g, {}, 12); return g; };

describe('an EN B wing next to published figures', () => {
  it('has the polar of its class', () => {
    const g = new Glider(wingById('kite'));
    let sink = 9;
    for (let b = 0; b < 0.8; b += 0.05) sink = Math.min(sink, g.steady(b, 0).sink);
    expect(sink).toBeGreaterThan(1.0);
    expect(sink).toBeLessThan(1.15);
  });

  it('flies as slowly as real wings and stalls at the end of the brake travel', () => {
    for (const id of ['stork', 'kite']) {
      const g = ready(id);
      let slowest = 99, at = 0;
      for (let b = 0; b <= 1 && !at; b += 0.0025) { fly(g, { brakeL: b, brakeR: b }, 0.1); if (g.stalled > 0.35) at = b; else slowest = Math.min(slowest, g.airspeed * 3.6); }
      expect(slowest).toBeGreaterThan(22);
      expect(slowest).toBeLessThan(26.5);
      expect(at).toBeGreaterThan(0.8);
    }
  });

  it('sinks in turns as the load on the wing demands, plus a little for the brake', () => {
    for (const [brakeR, shift] of [[0.2, 0.5], [0.3, 1], [0.4, 1]]) {
      const g = ready('kite');
      fly(g, { brakeR, shift }, 18);
      const y = g.pos[1], v = g.airspeed, w = Math.hypot(g.w[0], g.w[1], g.w[2]);
      fly(g, { brakeR, shift }, 8);
      const sink = (y - g.pos[1]) / 8, ideal = 1.07 / Math.cos(Math.atan((v * w) / 9.81)) ** 1.5;
      expect(sink / ideal).toBeGreaterThan(1);
      expect(sink / ideal).toBeLessThan(1.35);
    }
  });

  it('circles in 14 to 20 seconds as in a thermal', () => {
    const g = ready('kite');
    fly(g, { brakeR: 0.35, shift: 1 }, 20);
    const t = (2 * Math.PI) / Math.hypot(g.w[0], g.w[1], g.w[2]);
    expect(t).toBeGreaterThan(14);
    expect(t).toBeLessThan(20);
  });

  it('is turned more easily than a tandem, less easily than a mini wing', () => {
    const circle = (id: string) => { const g = ready(id); fly(g, { brakeR: 0.3, shift: 1 }, 18); return (2 * Math.PI) / Math.hypot(g.w[0], g.w[1], g.w[2]); };
    const b = circle('kite');
    expect(circle('pelican')).toBeGreaterThan(b * 1.02);
    expect(circle('falcon')).toBeLessThan(b * 0.9);
  });

  it('swings back and forth in 5 to 7 seconds and calms down by itself', () => {
    const g = ready('kite'), level = g.pitch;
    fly(g, { brakeL: 0.3, brakeR: 0.3 }, 0.8);
    const turns: [number, number][] = [];
    let a = g.pitch, b = g.pitch;
    fly(g, {}, 20, (t) => { const c = g.pitch; if ((b - a) * (c - b) < 0) turns.push([t, (b - level) * D]); a = b; b = c; });
    expect(turns[3][0] - turns[1][0]).toBeGreaterThan(5);
    expect(turns[3][0] - turns[1][0]).toBeLessThan(7);
    expect(Math.abs(turns[4][1])).toBeLessThan(0.5);
  });

  it('spirals at 14 m/s and more with 3 to 4 g, and comes out by itself', () => {
    const g = ready('kite');
    let turned = 0, last = g.heading, after = 0, most = 0, load = 0;
    fly(g, { brakeR: 0.7, shift: 1 }, 25, () => { turned += Math.atan2(Math.sin(g.heading - last), Math.cos(g.heading - last)); last = g.heading; if (!after && turned > 4 * Math.PI) after = -g.vel[1]; most = Math.max(most, -g.vel[1]); load = Math.max(load, g.gLoad); });
    expect(after).toBeGreaterThan(10);
    expect(after).toBeLessThan(20);
    expect(most).toBeLessThan(22);
    expect(load).toBeGreaterThan(3);
    expect(load).toBeLessThan(4.5);
    fly(g, {}, 12);
    expect(g.vel[1]).toBeGreaterThan(-2);
  });

  it('every wing goes down fast in a spiral, and comes out by itself', () => {
    for (const id of ['stork', 'swift', 'falcon', 'pelican']) {
      const g = ready(id);
      let most = 0, load = 0;
      fly(g, { brakeR: 0.7, shift: 1 }, 25, () => { most = Math.max(most, -g.vel[1]); load = Math.max(load, g.gLoad); });
      expect(most, id).toBeGreaterThan(15);
      expect(most, id).toBeLessThan(23);
      expect(load, id).toBeLessThan(4.5);
      fly(g, {}, 14);
      expect(-g.vel[1], id).toBeLessThan(2.4);
    }
  });

  it('comes down at 2 to 3 m/s with big ears', () => {
    const g = ready('kite');
    fly(g, { ears: 1 }, 12);
    expect(-g.vel[1]).toBeGreaterThan(1.9);
    expect(-g.vel[1]).toBeLessThan(3);
    expect(g.collapsed).toBe(0);
    fly(g, { ears: 1, bar: 1 }, 12);
    expect(-g.vel[1]).toBeGreaterThan(2.6);
    fly(g, {}, 10);
    expect(-g.vel[1]).toBeLessThan(1.3);
  });
});

describe('folding, as in certification tests', () => {
  const fold = (id: string, from: number, to: number, value: number) => {
    const g = ready(id), y = g.pos[1];
    for (let i = from; i < to; i++) g.infl[i] = value;
    let turned = 0, last = g.heading, dive = 0, back = 0, open = 0, load = 0;
    fly(g, {}, 9, (t) => { turned += Math.atan2(Math.sin(g.heading - last), Math.cos(g.heading - last)); last = g.heading; dive = Math.min(dive, g.pitch); back = Math.max(back, g.pitch); load = Math.max(load, g.gLoad); if (!open && g.collapsed < 0.05) open = t; });
    return { turned: turned * D, dive: -dive * D, back: back * D, open, load, lost: y - g.pos[1], sink: -g.vel[1] };
  };
  it('a front collapse opens within three seconds without a dangerous dive', () => {
    for (const id of ['stork', 'kite', 'swift']) {
      const r = fold(id, 0, 14, 0.15);
      expect(r.open).toBeLessThan(3);
      expect(r.dive).toBeLessThan(30);
      expect(r.back).toBeLessThan(45);
      expect(r.lost).toBeLessThan(40);
    }
  });
  it('a side collapse turns the wing towards the folded side, more so the hotter the wing', () => {
    const a = fold('stork', 7, 14, 0), b = fold('kite', 7, 14, 0), d = fold('swift', 7, 14, 0);
    expect(a.turned).toBeGreaterThan(30);
    expect(a.turned).toBeLessThan(90);
    expect(b.turned).toBeGreaterThan(a.turned);
    expect(b.turned).toBeLessThan(180);
    expect(d.turned).toBeGreaterThan(b.turned);
    for (const r of [a, b, d]) { expect(r.open).toBeLessThan(6); expect(r.lost).toBeLessThan(45); expect(r.load).toBeLessThan(2.6); expect(r.sink).toBeLessThan(3.5); }
  });
});
