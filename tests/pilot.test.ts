import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { STAND } from '../src/game/session';
import { PilotView } from '../src/render/pilot';
import { WINGS } from '../src/sim/wings';

const slope = (_x: number, z: number) => 0.4 * z; // downhill towards -z
/** The pilot goes north at these speeds, one for every picture. */
function go(speeds: number[], dt: number, each: (v: PilotView, i: number, z: number) => void) {
  const v = new PilotView(WINGS[0], new THREE.Texture()), place = new THREE.Matrix4();
  let z = 0;
  speeds.forEach((s, i) => {
    z -= s * dt;
    place.makeTranslation(0, slope(0, z) + STAND - v.drop, z);
    v.pose(s > 0.3 ? 'run' : 'stand', 0, 0, 0, 0, s, dt, 0, { place, ground: slope });
    each(v, i, z);
  });
  return v;
}

describe('feet', () => {
  for (const [fps, speed] of [[60, 1.2], [60, 5.5], [15, 3]] as const) it(`stay where they came down at ${speed} m/s and ${fps} pictures a second`, () => {
    const was = [new THREE.Vector3(), new THREE.Vector3()], stood = [false, false];
    let steps = 0, slid = 0, off = 0;
    go(new Array(fps * 4).fill(speed), 1 / fps, (v, i, z) => v.feet.forEach((f, k) => {
      if (f.step < 0 && stood[k]) slid = Math.max(slid, f.at.distanceTo(was[k]));
      if (f.step < 0 && !stood[k] && i) steps++;
      if (f.step < 0) off = Math.max(off, Math.abs(f.at.y - slope(f.at.x, f.at.z)), Math.abs(f.at.z - z) - 0.6);
      was[k].copy(f.at); stood[k] = f.step < 0;
    }));
    expect(slid).toBeLessThan(1e-6);
    expect(off).toBeLessThan(1e-6);
    expect(steps).toBeGreaterThan(5);
  });
  it('come together after a run', () => {
    const v = go([...new Array(60).fill(4), ...new Array(120).fill(0)], 1 / 60, () => {});
    expect(Math.abs(v.feet[0].at.z - v.feet[1].at.z)).toBeLessThan(0.3);
    expect(v.feet[0].step).toBe(-1);
  });
});
