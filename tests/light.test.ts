import { describe, expect, it } from 'vitest';
import { Clouds } from '../src/render/clouds';
import { shared } from '../src/render/shared';
import { develop } from '../src/render/sky';
import { computeSky, SKY_H, SKY_W, skyElevation } from '../src/world/atmosphere';
import type { Weather } from '../src/sim/weather';

const sky = (deg: number, altitude = 1500) => computeSky({ sunY: Math.sin((deg * Math.PI) / 180), altitude, haze: 6 });
/** Radiance at an elevation and an azimuth from the sun, both in degrees. */
const at = (r: ReturnType<typeof sky>, el: number, az: number) => {
  let j = 0;
  while (j < SKY_H - 1 && skyElevation((j + 0.5) / SKY_H) < (el * Math.PI) / 180) j++;
  const o = (j * SKY_W + Math.min(SKY_W - 1, Math.floor(Math.sqrt(az / 180) * SKY_W))) * 4;
  return [r.lut[o], r.lut[o + 1], r.lut[o + 2]];
};

describe('sky', () => {
  it('has a blue noon with the red and green a camera sees', () => {
    const [r, g, b] = at(sky(55), 45, 90);
    // measured with 23 wavelengths: 0.24, 0.44, 1
    expect(r / b).toBeGreaterThan(0.2); expect(r / b).toBeLessThan(0.29);
    expect(g / b).toBeGreaterThan(0.39); expect(g / b).toBeLessThan(0.5);
  });
  it('gives sun and sky together a neutral light at noon', () => {
    const r = sky(60), l = [0, 1, 2].map((c) => r.sun[c] * r.req.sunY + r.ambient[c]);
    expect(Math.max(...l) / Math.min(...l)).toBeLessThan(1.05);
  });
  it('has blue shade in the evening, never mauve', () => {
    for (const deg of [0.5, 2, 5]) { const [r, g, b] = sky(deg).ambient; expect(g).toBeGreaterThan(r * 1.02); expect(b).toBeGreaterThan(g); }
  });
  it('has a golden sun in the evening', () => {
    const [r, g, b] = sky(4).sun;
    expect(r / g).toBeGreaterThan(1.3); expect(r / g).toBeLessThan(2); expect(g).toBeGreaterThan(b * 2);
  });
  it('gets steadily darker from noon to dusk, but never black', () => {
    let last = 0;
    for (const deg of [-6, -4, -2, 0, 2, 5, 12, 25, 45, 63]) {
      const { more } = develop(sky(deg)), y = Math.max(0, Math.sin((deg * Math.PI) / 180)), level = (more[1] * y + more[4]) * more[7];
      expect(level).toBeGreaterThan(last * 1.02);
      last = level;
      expect(level).toBeGreaterThan(0.03); expect(level).toBeLessThan(1.25);
    }
  });
  it('is never negative or broken', () => {
    for (const deg of [-6, -2, 0, 1]) for (const v of sky(deg).lut) expect(v >= 0 && v < 1e4).toBe(true);
  });
});

describe('clouds', () => {
  const none = { thermals: [] } as unknown as Weather;
  it('cast their shadow along the sun onto low and high ground', () => {
    shared.uSunDir.value.set(0.5, 0.7, 0.3).normalize();
    const c = new Clouds(none, { x: 0, z: 0 }, 2700, 1, 1, () => 600), s = shared.uSunDir.value;
    c.clouds.length = 0;
    c.clouds.push({ thermal: -1, x: 1500, y: 2700, z: -800, w: 700, h: 400, life: 1, puffs: new Float32Array(0) });
    c.mesh.visible = false;
    for (let i = 0; i < 12; i++) c.update(0.02, { x: 0, y: 900, z: 0 } as never); // it takes a few pictures
    const [cx, cz, k, strength] = shared.uCloudRect.value.toArray(), data = (shared.uCloudMap.value.image as { data: Uint8Array }).data, N = Math.sqrt(data.length);
    expect(strength).toBeGreaterThan(0.7);
    const shade = (x: number, y: number, z: number) => { // as in the shader
      const q = [x - shared.uCloudAlt.value.x * (y - shared.uCloudAlt.value.z), z - shared.uCloudAlt.value.y * (y - shared.uCloudAlt.value.z)];
      return data[Math.floor(((q[1] - cz) * k + 0.5) * N) * N + Math.floor(((q[0] - cx) * k + 0.5) * N)] / 255;
    };
    for (const y of [600, 1400, 2300]) {
      const t = (2900 - y) / s.y, x = 1500 - s.x * t, z = -800 - s.z * t;
      expect(shade(x, y, z)).toBeGreaterThan(0.8);
      expect(shade(x + 2500, y, z)).toBe(0);
      expect(c.sunThrough({ x, y, z })).toBeLessThan(0.3);
      expect(c.sunThrough({ x: x + 2500, y, z })).toBe(1);
    }
    c.dispose();
  });
});
