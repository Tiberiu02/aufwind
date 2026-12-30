import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { RoadSet } from '../src/workers/roads';
import { Roads } from '../src/world/roads';
import type { Terrain } from '../src/world/terrain';

const terrain = { heightAt: () => 0, resolutionAt: () => 1, colorAt: () => false } as unknown as Terrain;

/** A small village: two streets that cross, and lanes that end in a field. */
function village(): RoadSet {
  const lines: [number, number[]][] = [[2, [-600, 0, 0, 0]], [2, [0, 0, 600, 0]], [2, [0, 0, 0, 300, 60, 420]], [2, [0, 0, 0, -350]], [4, [300, 0, 300, 160]]];
  const info: number[] = [], at = [0], pts: number[] = [];
  // the lane at x = 300 starts at a point of the street
  lines[1][1] = [0, 0, 300, 0, 600, 0];
  for (const [k, p] of lines) { info.push(k, 0); pts.push(...p); at.push(pts.length / 2); }
  return { info: new Uint8Array(info), at: new Uint32Array(at), pts: new Float32Array(pts), parked: new Float32Array(0) } as RoadSet;
}

describe('cars on the roads', () => {
  it('slow down, turn round at the end of a lane and keep their distance', () => {
    const r = new Roads(terrain, { moving: 14, parked: 0, reach: 2000, leftHand: false, train: null, postbus: false }), cam = new THREE.Vector3(0, 80, 0);
    r.add('a', village());
    const cars = (r as unknown as { movers: { s: number; v: number; dir: number; heading: number; gone: boolean; line: { p: Float32Array } }[] }).movers;
    const dt = 1 / 30, before = new Map<object, { v: number; h: number }>();
    let brake = 0, spin = 0, gone = 0, close = 0, n = 0, all = cars;
    for (let k = 0; k < 30 * 240; k++) {
      r.update(dt, cam);
      all = (r as unknown as { movers: typeof cars }).movers;
      if (k < 90) { for (const m of all) before.set(m, { v: m.v, h: m.heading }); continue; }
      for (const m of all) {
        const o = before.get(m);
        if (m.gone) gone++;
        if (o) { brake = Math.max(brake, (o.v - m.v) / dt); const t = Math.abs(Math.atan2(Math.sin(m.heading - o.h), Math.cos(m.heading - o.h))) / dt; if (m.v > 7) spin = Math.max(spin, t); }
        before.set(m, { v: m.v, h: m.heading });
        for (const q of all) if (q !== m && q.line === m.line && q.dir === m.dir) { n++; if (Math.abs(q.s - m.s) < 4) close++; }
      }
    }
    expect(all.length).toBeGreaterThan(5);
    expect(gone).toBe(0);
    expect(brake).toBeLessThan(6.5);
    expect(spin).toBeLessThan(2);
    expect(close / Math.max(1, n)).toBeLessThan(0.02);
    r.dispose();
  });
});
