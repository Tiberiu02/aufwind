import { describe, expect, it } from 'vitest';
import { Pace } from '../src/render/pace';

interface Machine {
  hz: number;
  /** Graphics time at full resolution that does and does not depend on it, ms. */
  pixels: number;
  fixed: number;
  cpu?: number;
  /** Tells how long the card works. */
  timer?: boolean;
  /** Slows the card's clock when it has little to do. */
  lazy?: boolean;
}

/** Plays `seconds` on a made-up machine; the screen shows a picture only at its refreshes. */
function play(p: Pace, m: Machine, seconds: number) {
  const step = 1000 / m.hz, end = seconds * 1000;
  let t = 0, last = 0, ready = 0, n = 0, gpuAvg = 0, seed = 1;
  const scales: number[] = [];
  while (t < end) {
    t += step;
    if (t < ready - 1e-6) continue; // the browser is held up until the card has caught up
    if (!p.beat(t)) continue;
    seed = (seed * 16807) % 2147483647;
    const noise = 1 + ((seed % 1000) / 1000 - 0.5) * 0.12;
    let gpu = (m.fixed + m.pixels * p.scale * p.scale) * noise;
    const free = p.target;
    if (m.lazy && gpu < free * 0.9) gpu = Math.min(gpu * 2.5, free * 0.92);
    gpuAvg = gpuAvg ? gpuAvg + (gpu - gpuAvg) * 0.1 : gpu;
    const work = Math.max(gpu, m.cpu ?? 1);
    ready = Math.max(ready, t) + work - 0.02;
    if (last) p.drawn(t - last, m.cpu ?? 1, m.timer === false ? 0 : gpuAvg);
    last = t;
    n++;
    scales.push(p.scale);
  }
  const tail = scales.slice(-Math.round(scales.length / 3));
  return { fps: (n / end) * 1000, scale: tail.reduce((a, b) => a + b, 0) / tail.length, min: Math.min(...scales), changes: scales.filter((s, i) => i > scales.length / 2 && s !== scales[i - 1]).length };
}

describe('pace', () => {
  it('learns the rhythm of the screen', () => {
    for (const hz of [60, 90, 120, 144, 240]) {
      const p = new Pace();
      play(p, { hz, pixels: 0.5, fixed: 0.5 }, 5);
      expect(p.refresh).toBeCloseTo(1000 / hz, 1);
    }
  });
  it('draws every refresh at full resolution on a fast machine', () => {
    const p = new Pace(), r = play(p, { hz: 144, pixels: 3, fixed: 1.5 }, 40);
    expect(r.fps).toBeGreaterThan(140);
    expect(r.scale).toBe(1);
  });
  it('gives up some resolution to reach the rate of the screen', () => {
    const p = new Pace(), r = play(p, { hz: 144, pixels: 6, fixed: 2 }, 60);
    expect(r.fps).toBeGreaterThan(128);
    expect(r.scale).toBeGreaterThan(0.72);
    expect(r.scale).toBeLessThan(0.95);
    expect(r.changes).toBeLessThan(12);
  });
  it('does not blur the picture for a rate it cannot reach', () => {
    const p = new Pace(), r = play(p, { hz: 144, pixels: 9, fixed: 6 }, 60);
    expect(r.scale).toBeGreaterThan(0.69);
    expect(r.scale).toBeLessThan(0.75);
  });
  it('goes lower only to stay smooth', () => {
    const p = new Pace(), r = play(p, { hz: 60, pixels: 24, fixed: 7 }, 60);
    expect(r.min).toBeGreaterThanOrEqual(0.5);
    expect(r.fps).toBeGreaterThan(50);
  });
  it('finds full resolution on a card that slows its clock when idle', () => {
    const p = new Pace();
    p.scale = 0.7;
    const r = play(p, { hz: 144, pixels: 3, fixed: 1.5, lazy: true }, 150);
    expect(r.scale).toBeGreaterThan(0.93);
  });
  it('keeps the resolution when the processor sets the pace', () => {
    const p = new Pace(), r = play(p, { hz: 144, pixels: 2, fixed: 1, cpu: 11 }, 40);
    expect(r.scale).toBe(1);
  });
  it('works without a clock for the card', () => {
    const slow = new Pace(), a = play(slow, { hz: 60, pixels: 16, fixed: 5, timer: false }, 60);
    expect(a.scale).toBeGreaterThan(0.6);
    expect(a.scale).toBeLessThan(0.95);
    const cpu = new Pace(), b = play(cpu, { hz: 60, pixels: 2, fixed: 1, cpu: 24, timer: false }, 60);
    expect(b.scale).toBeGreaterThan(0.9);
  });
  it('saves power at about 60 pictures a second', () => {
    for (const hz of [60, 120, 144, 240]) {
      const p = new Pace();
      p.saver = true;
      const r = play(p, { hz, pixels: 1, fixed: 1 }, 20);
      expect(r.fps).toBeGreaterThan(56);
      expect(r.fps).toBeLessThan(76);
    }
  });
  /** Pictures that are ready at the given times and get onto the screen with the refresh after that; returns how much the speed on the screen strays. */
  const judder = (times: number[], stepOf: (ms: number) => number, shown: (t: number) => number) => {
    let at = 0, worst = 0, sum = 0;
    for (let i = 1; i < times.length; i++) {
      const move = stepOf(times[i] - times[i - 1]), gap = shown(times[i]) - shown(times[i - 1]);
      if (i > 60) { at += move; worst = Math.max(worst, Math.abs(move - gap)); sum += (move - gap) ** 2; }
    }
    return { worst, rms: Math.sqrt(sum / times.length), at };
  };
  it('moves everything on evenly although the clock is coarse', () => {
    for (const hz of [60, 90, 120, 144]) {
      const T = 1000 / hz, times = Array.from({ length: 2000 }, (_, i) => Math.floor(i * T)), p = new Pace();
      const raw = judder(times, (ms) => ms, (t) => Math.round(t / T + 0.3) * T), even = judder(times, (ms) => p.step(ms), (t) => Math.round(t / T + 0.3) * T);
      expect(even.worst).toBeLessThan(0.12);
      expect(even.worst).toBeLessThan(raw.worst / 3);
      expect(Math.abs(even.at - times[times.length - 1] + times[60])).toBeLessThan(3); // and no time gets lost
    }
  });
  it('does not leap when a picture comes late', () => {
    const p = new Pace(), T = 1000 / 60, steps: number[] = [];
    for (let i = 0; i < 200; i++) steps.push(p.step(i === 100 ? 100 : i % 50 === 20 ? 30 : T));
    expect(Math.max(...steps)).toBeLessThan(T * 1.35);
    expect(p.step(5000)).toBeLessThan(T * 1.1); // back from another tab
    // a machine that draws every second refresh only
    for (let i = 0; i < 40; i++) p.step(2 * T);
    expect(p.step(2 * T)).toBeCloseTo(2 * T, 1);
    for (let i = 0; i < 3; i++) p.step(400);
    expect(p.step(400)).toBe(100);
  });
  it('notices another screen', () => {
    const p = new Pace();
    play(p, { hz: 144, pixels: 1, fixed: 1 }, 10);
    let t = 1e6;
    for (let i = 0; i < 2000; i++) { t += 1000 / 60; if (p.beat(t)) p.drawn(1000 / 60, 1, 2); }
    expect(p.refresh).toBeCloseTo(1000 / 60, 0);
  });
});
