import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Boats } from '../src/world/boats';
import type { Terrain } from '../src/world/terrain';

describe('boats', () => {
  it('stay on the lake and never turn on the spot', () => {
    // a lake with a headland and an island
    const wet = (x: number, z: number) => Math.hypot(x, z * 1.4) < 1100 && !(Math.abs(x) < 60 && z > 250) && Math.hypot(x + 500, z) > 70;
    const b = new Boats({ heightAt: () => 0 } as unknown as Terrain, 14, 1500, true, wet), cam = new THREE.Vector3(0, 200, 0);
    const list = (b as unknown as { boats: { x: number; z: number; h: number; v: number; kind: number }[] }).boats, was = new Map<object, number>();
    let ashore = 0, tight = Infinity, n = 0;
    for (let k = 0; k < 30 * 600; k++) {
      b.update(1 / 30, cam);
      for (const q of list) {
        n++;
        if (!wet(q.x, q.z)) ashore++;
        const h = was.get(q), rate = h === undefined ? 0 : Math.abs(q.h - h) * 30;
        if (rate > 0.02) tight = Math.min(tight, q.v / rate);
        was.set(q, q.h);
      }
    }
    expect(n).toBeGreaterThan(30 * 600 * 5);
    expect(ashore / n).toBeLessThan(0.002);
    expect(tight).toBeGreaterThan(4);
    b.dispose();
  }, 20000);
});
