import { describe, expect, it } from 'vitest';
import { flyCourse, type Course } from '../src/game/rivals';

const course: Course = {
  launch: { x: 0, z: 0 }, heading: Math.PI, h0: 2000, goal: 600, soar: false,
  points: [{ x: 600, z: 2500, r: 150 }, { x: -1800, z: 3000, r: 150 }, { x: -500, z: 6000, r: 120 }],
  ground: (_x, z) => Math.max(600, 2000 - z * 0.45),
};
const length = Math.hypot(600, 2500) + Math.hypot(2400, 500) + Math.hypot(1300, 3000);

describe('rivals in the race', () => {
  for (const [name, pace] of [['bronze', 7], ['silver', 9], ['gold', 11]] as const) it(`${name} reaches the goal on time, through every turnpoint, without touching the ground`, () => {
    const t = length / pace, w = flyCourse(course, t, 1), at = (s: number) => { const i = Math.min(w.n - 1, Math.round(s / 0.25)) * 6; return [w.v[i], w.v[i + 1], w.v[i + 2], w.v[i + 3], w.v[i + 4], w.v[i + 5]]; };
    const [x, , z] = at(t), last = course.points[2];
    expect(Math.hypot(x - last.x, z - last.z)).toBeLessThan(last.r + 10);
    for (const p of course.points) {
      let best = 1e9;
      for (let i = 0; i < w.n; i++) best = Math.min(best, Math.hypot(w.v[i * 6] - p.x, w.v[i * 6 + 2] - p.z));
      expect(best).toBeLessThan(p.r);
    }
    for (let i = 0; i < w.n; i++) expect(w.v[i * 6 + 1] - course.ground(w.v[i * 6], w.v[i * 6 + 2])).toBeGreaterThan(1);
    // the speed of a paraglider, all the way
    for (let s = 10; s < t - 5; s += 7) { const a = at(s), b = at(s + 1), v = Math.hypot(a[0] - b[0], a[2] - b[2]); expect(v).toBeGreaterThan(7.5); expect(v).toBeLessThan(13.5); expect(Math.abs(a[4])).toBeLessThan(0.5); }
    expect(at(0)[5]).toBeGreaterThan(length * 0.85);
    expect(at(t + 3)[5]).toBe(0);
  });
  it('soars level along a slope', () => {
    const w = flyCourse({ ...course, h0: 60, goal: 3, soar: true, ground: () => 20, points: [{ x: 480, z: 60, r: 70 }, { x: -480, z: 60, r: 70 }, { x: 100, z: 200, r: 70 }] }, 200, -1);
    for (let i = 60; i < 700; i++) expect(Math.abs(w.v[i * 6 + 1] - 86)).toBeLessThan(12);
  });
});
