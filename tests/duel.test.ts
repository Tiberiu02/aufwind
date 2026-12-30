import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { decodeDuel, encodeDuel } from '../src/game/duel';
import { RATE, SIZE, pack, unpack } from '../src/game/ghost';

/** Six minutes: straight, then circles to the right in slow lift, then a long glide. */
function way() {
  const v: number[] = [], q = new THREE.Quaternion(), e = new THREE.Euler();
  let x = 0, y = 0, z = 0, h = 2.5;
  for (let f = 0; f < 360 * RATE; f++) {
    const t = f / RATE, w = t > 60 && t < 160 ? 0.32 : 0, bank = Math.atan((10.5 * w) / 9.81);
    h += w / RATE; x += (Math.sin(h) * 10.5) / RATE; z += (-Math.cos(h) * 10.5) / RATE; y += (w ? 0.9 : -1.1) / RATE;
    q.setFromEuler(e.set(0, -h, -bank, 'YXZ'));
    v.push(Math.round(x * 2), Math.round(y * 2), Math.round(z * 2), ...[q.x, q.y, q.z, q.w].map((k) => Math.round(k * 32767)));
  }
  return Int16Array.from(v);
}
const cond = { dayOfYear: 291, time: 13.5, windDir: 230, windSpeed: 12, thermals: 0.65, base: 2850, clouds: true, turbulence: 1, fog: 1050 };

describe('a flight in a link', () => {
  const v = way(), text = encodeDuel({ course: 'rings', time: 312.4, hits: 21, wing: 'swift', cond, path: pack(v) }), d = decodeDuel(text)!;
  it('is short and keeps course, wing and weather', () => {
    expect(text).toMatch(/^[\w-]+$/);
    expect(text.length).toBeLessThan(1600);
    expect(d).toMatchObject({ course: 'rings', time: 312.4, hits: 21, wing: 'swift' });
    for (const [k, x] of Object.entries(cond)) expect(d.cond[k as keyof typeof cond]).toBe(x);
  });
  it('flies the same way with the same attitude', () => {
    const b = unpack(d.path), n = Math.min(b.length, v.length) / SIZE;
    expect(n).toBeGreaterThan(358 * RATE);
    const qa = new THREE.Quaternion(), qb = new THREE.Quaternion();
    let far = 0, off = 0;
    for (let f = 10; f < n - 10; f++) {
      const o = f * SIZE;
      far = Math.max(far, Math.hypot(v[o] - b[o], v[o + 1] - b[o + 1], v[o + 2] - b[o + 2]) / 2);
      const t = f / RATE;
      if ((t > 20 && t < 57) || (t > 66 && t < 155) || t > 170) off = Math.max(off, qa.fromArray(v, o + 3).normalize().angleTo(qb.fromArray(b, o + 3).normalize()));
    }
    expect(far).toBeLessThan(2.2);
    expect(off).toBeLessThan(0.2);
  });
  it('does not trip over broken links', () => {
    for (const t of ['', 'abc', '!!', text.slice(0, -7), 'C' + text.slice(1)]) expect(decodeDuel(t)).toBeNull();
  });
});
