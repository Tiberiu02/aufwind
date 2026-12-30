/** Vegetation heights of Switzerland, read from the colours of the national forest inventory's map. */
import { blobOf, download } from '../core/net';
import { clamp, lerp } from '../core/math';
import { fill } from '../world/sources';

export const LIDAR = 'https://wmts.geo.admin.ch/1.0.0/ch.bafu.landesforstinventar-vegetationshoehenmodell_lidar/default/current/3857/{z}/{x}/{y}.png';

/** The map's colour scale and the heights it stands for, m (middle of each class). */
export const SCALE: [number, number, number, number][] = [[255, 255, 255, 0], [255, 255, 171, 1.8], [255, 255, 87, 3], [236, 252, 0, 4.2], [171, 245, 0, 7.2], [102, 235, 0, 12.5], [0, 201, 30, 20], [0, 158, 140, 30], [0, 105, 92, 38], [0, 55, 60, 45]];
export const HALF = [0, 0.6, 0.8, 0.9, 2.2, 2.4, 4.5, 4.5, 3, 3];
/** Height for every colour, 5 bits per channel, in 0.2 m steps. */
let table: Uint8Array | null = null;
export function heights(): Uint8Array {
  if (table) return table;
  const t = new Uint8Array(32768);
  for (let i = 0; i < t.length; i++) {
    const r = ((i >> 10) & 31) * 8.226, g = ((i >> 5) & 31) * 8.226, b = (i & 31) * 8.226;
    let best = Infinity, h = 0;
    for (let k = 0; k + 1 < SCALE.length; k++) {
      const p = SCALE[k], q = SCALE[k + 1], dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
      const u = clamp(((r - p[0]) * dx + (g - p[1]) * dy + (b - p[2]) * dz) / (dx * dx + dy * dy + dz * dz), 0, 1);
      const d = (r - p[0] - dx * u) ** 2 + (g - p[1] - dy * u) ** 2 + (b - p[2] - dz * u) ** 2;
      if (d < best) { best = d; h = lerp(p[3], q[3], u); }
    }
    t[i] = Math.round(h * 5);
  }
  return (table = t);
}

/** Heights in 0.2 m steps for one map tile, `n` pixels a side. */
export async function vegetation(z: number, x: number, y: number, n: number, signal?: AbortSignal): Promise<Uint8Array | null> {
  const b = await download(fill(LIDAR, z, x, y), blobOf, signal, 2);
  if (!b) return null;
  const m = await createImageBitmap(b, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const g = new OffscreenCanvas(n, n).getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingEnabled = n < m.width;
  g.drawImage(m, 0, 0, n, n);
  const d = g.getImageData(0, 0, n, n).data;
  m.close();
  const T = heights(), out = new Uint8Array(n * n);
  for (let o = 0; o < out.length; o++) out[o] = d[o * 4 + 3] < 128 ? 0 : T[((d[o * 4] >> 3) << 10) | ((d[o * 4 + 1] >> 3) << 5) | (d[o * 4 + 2] >> 3)];
  return out;
}
