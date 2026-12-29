import { describe, expect, it } from 'vitest';
import { FIELDS, LEVELS, analyse, blur, extremum, solveFlow, sunVisibility } from '../src/sim/flow';

const n = 128, cell = 50;
const at = (f: Float32Array, level: number, field: number, i: number, j: number) => f[(level * FIELDS + field) * n * n + j * n + i];

/** A long ridge running north-south, 400 m high. */
const ridge = new Float32Array(n * n);
for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) ridge[j * n + i] = 400 * Math.exp(-(((i - 64) * cell) ** 2) / (2 * 350 ** 2));

describe('potential flow over a ridge', () => {
  const f = solveFlow(ridge, n, cell);
  it('rises on the windward side and sinks in the lee', () => {
    // unit wind towards the east: windward is west (smaller i)
    expect(at(f, 1, 0, 58, 64)).toBeGreaterThan(0.3);
    expect(at(f, 1, 0, 70, 64)).toBeLessThan(-0.3);
  });
  it('follows the slope at the surface', () => {
    const slope = (ridge[64 * n + 59] - ridge[64 * n + 57]) / (2 * cell);
    expect(at(f, 0, 0, 58, 64)).toBeCloseTo(slope, 1);
  });
  it('weakens with height', () => {
    let last = Infinity;
    for (let l = 0; l < LEVELS.length; l++) {
      const w = at(f, l, 0, 58, 64);
      expect(w).toBeLessThan(last);
      last = w;
    }
  });
  it('speeds up over the crest', () => {
    expect(at(f, 1, 2, 64, 64)).toBeGreaterThan(0.15);
  });
  it('ignores wind along the ridge', () => {
    expect(Math.abs(at(f, 1, 1, 58, 64))).toBeLessThan(0.02);
  });
});

describe('terrain analysis', () => {
  it('filters extremes over a square window', () => {
    const a = new Float32Array(n * n);
    a[64 * n + 64] = 5;
    const m = extremum(a, n, 3, true);
    expect(m[61 * n + 67]).toBe(5);
    expect(m[60 * n + 64]).toBe(0);
    expect(extremum(a, n, 3, false)[64 * n + 64]).toBe(0);
  });
  it('keeps constants when blurring', () => {
    const a = new Float32Array(n * n).fill(7);
    expect(blur(a, n, 5)[1234]).toBeCloseTo(7, 4);
  });
  it('points up-valley', () => {
    // V-shaped valley along x whose floor rises towards the east
    const v = new Float32Array(n * n);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) v[j * n + i] = 500 + i * cell * 0.02 + Math.abs(j - 64) * cell * 0.6;
    const m = analyse(v, n, cell);
    expect(m.valleyX[64 * n + 64]).toBeGreaterThan(0.5);
    expect(Math.abs(m.valleyZ[64 * n + 64])).toBeLessThan(0.2);
  });
  it('casts the shadow away from the sun', () => {
    const s = sunVisibility(ridge, n, cell, [Math.cos(0.2), Math.sin(0.2), 0]); // sun low in the east
    expect(s[64 * n + 50]).toBeLessThan(60); // west of the ridge: shade
    expect(s[64 * n + 90]).toBe(255);
  });
});
