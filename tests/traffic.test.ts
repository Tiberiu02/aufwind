import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Traffic } from '../src/game/traffic';
import type { World } from '../src/game/world';

/** A slope that falls away to the south into a flat valley and, if wanted, thermals. */
function world(thermals: { x: number; z: number }[], id = 'test') {
  const heightAt = (x: number, z: number) => 1000 + 40 * Math.sin(x / 300) - 0.5 * Math.min(z, 260);
  const list = thermals.map((t) => ({ ...t, ground: heightAt(t.x, t.z), strength: 3, radius: 60, period: 600, offset: 0, duty: 1, active: 1, top: 2400 }));
  return {
    launch: { x: 0, z: 0 }, site: { id, launch: { heading: 180 } }, cond: { base: 2500 }, terrain: { rootsReady: true }, heightAt,
    weather: {
      ready: true, thermals: list, lean: () => ({ x: 0, z: 0 }),
      windAt: (x: number, _y: number, z: number, o: Float64Array) => { o[0] = 0; o[1] = list.some((t) => Math.hypot(t.x - x, t.z - z) < 60) ? 2.4 : 0; o[2] = 0; },
    },
  } as unknown as World;
}

function fly(w: World, seconds: number, cam: THREE.Vector3, look: (t: Traffic, at: number) => void) {
  const t = new Traffic(w, 8, 0), dt = 1 / 30;
  for (let k = 0; k < seconds / dt; k++) { t.update(dt, cam, null); look(t, k * dt); }
  t.dispose();
}

describe('other pilots', () => {
  it('stay above the ground, turn calmly and never vanish before the viewer, even without thermals', () => {
    const w = world([]), cam = new THREE.Vector3(0, 1100, 100);
    let low = 1e9, jump = 0, snap = 0, was: { x: number; y: number; z: number; bank: number }[] = [];
    fly(w, 400, cam, (t) => {
      t.fliers.forEach((f, i) => {
        low = Math.min(low, f.y - w.heightAt(f.x, f.z));
        const o = was[i];
        if (o && Math.hypot(o.x - cam.x, o.z - cam.z) < 2900) { jump = Math.max(jump, Math.hypot(f.x - o.x, f.y - o.y, f.z - o.z)); snap = Math.max(snap, Math.abs(f.bank - o.bank)); }
      });
      was = t.fliers.map((f) => ({ x: f.x, y: f.y, z: f.z, bank: f.bank }));
    });
    expect(low).toBeGreaterThan(12);
    expect(jump).toBeLessThan(1);
    expect(snap * 30).toBeLessThan(2.4);
  });

  it('circle the same way round in one thermal and keep apart', () => {
    let wrong = 0, close = 0, n = 0;
    for (const id of ['a', 'ab', 'abc', 'abcd']) fly(world([{ x: 0, z: 500 }], id), 300, new THREE.Vector3(0, 1200, 0), (t, at) => {
      if (at < 60) return;
      const inside = t.fliers.filter((f) => f.thermal && Math.hypot(f.x, f.z - 500) < 60);
      for (const a of inside) for (const b of inside) if (a !== b && Math.abs(a.y - b.y) < 10) { n++; if (a.side !== b.side) wrong++; if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 9) close++; }
    });
    expect(n).toBeGreaterThan(1000);
    expect(wrong).toBe(0);
    expect(close / Math.max(1, n)).toBeLessThan(0.05);
  });
});
