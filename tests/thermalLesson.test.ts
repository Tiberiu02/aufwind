import { describe, expect, it } from 'vitest';
import { ThermalLesson, lessonStart, lessonThermal } from '../src/game/thermalLesson';
import type { Session } from '../src/game/session';
import type { Thermal, Weather } from '../src/sim/weather';

const thermal = (x: number, z: number, ground: number, top: number): Thermal => ({ x, z, ground, top, strength: 4, radius: 150, period: 900, offset: 0, duty: 0.6, active: 0, cloud: 0, seed: 1 });
const weather = (...t: Thermal[]) => ({ t: 100, thermals: t, lean: () => ({ x: 0, z: 0 }) }) as unknown as Weather;
const flat = { heightAt: () => 500 };

describe('the lesson on thermals', () => {
  it('takes a deep thermal that is not far away, and wakes it up', () => {
    const shallow = thermal(500, 0, 1900, 2500), deep = thermal(1500, 0, 900, 2600), far = thermal(20000, 0, 500, 3000);
    const q = lessonThermal(weather(shallow, deep, far), { x: 0, z: 0 })!;
    expect(q).toBe(deep);
    expect(q.strength).toBeGreaterThanOrEqual(5);
    const ph = ((100 + q.offset) % q.period) / q.period;
    expect(ph).toBeGreaterThan(0.2);
    expect(ph).toBeLessThan(q.duty - 0.5);
    expect(lessonThermal(weather(shallow), { x: 0, z: 0 })).toBeNull();
  });
  it('starts in front of it, facing it, with height to spare', () => {
    const q = thermal(1000, 1000, 500, 2500), p = lessonStart(weather(q), flat, q, { x: 0, z: 0 });
    const d = Math.hypot(p.x - 1000, p.z - 1000);
    expect(d).toBeGreaterThan(350);
    expect(d).toBeLessThan(500);
    expect(p.y).toBeGreaterThan(700);
    expect((Math.sin(p.heading) * (1000 - p.x) - Math.cos(p.heading) * (1000 - p.z)) / d).toBeGreaterThan(0.98);
  });
  it('leads through circles to the end', () => {
    const q = thermal(0, 0, 500, 3000), l = new ThermalLesson(weather(q), q, () => false, (m) => `${m} m`), said = new Set<string>();
    const g = { pos: [0, 900, 400], heading: 0, bank: 0 }, s = { g, phase: 'fly', over: false, agl: 400, vario: 0 } as unknown as Session;
    let t = 0, circling = false;
    for (; t < 400 && !l.done; t += 0.05) {
      const away = Math.hypot(g.pos[0], g.pos[2]);
      if (away < 60) circling = true;
      if (circling) g.heading += 0.42 * 0.05;
      g.pos[0] += Math.sin(g.heading) * 10 * 0.05; g.pos[2] -= Math.cos(g.heading) * 10 * 0.05;
      (s as { vario: number }).vario = away < 90 ? 2 : -1;
      g.pos[1] += (s.vario) * 0.05;
      const text = l.update(0.05, s);
      if (text) said.add(text.replace(/\d+/g, '#').slice(0, 24));
    }
    expect(l.done).toBe(true);
    expect([...said].some((x) => x.startsWith('Warm air'))).toBe(true);
    expect([...said].some((x) => x.startsWith('The vario beeps'))).toBe(true);
    expect([...said].some((x) => x.startsWith('That is how'))).toBe(true);
    expect(said.has('undefined')).toBe(false);
  });
});
