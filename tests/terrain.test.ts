import { describe, expect, it } from 'vitest';
import { coarser } from '../src/world/grid';

describe('levels of detail of the ground', () => {
  const N = 8, V = N + 1, size = 800;
  /** Heights of a piece whose north-west corner lies at x0, z0. */
  const piece = (x0: number, z0: number, s: number, f: (x: number, z: number) => number) => Float32Array.from({ length: V * V }, (_, k) => f(x0 + ((k % V) * s) / N, z0 + (((k / V) | 0) * s) / N));
  const hill = (x: number, z: number) => 300 * Math.sin(x / 130) * Math.cos(z / 170) + 0.2 * x;

  it('a finer piece can take exactly the shape of the one it replaces', () => {
    const parent = piece(0, 0, size, hill);
    // height of the coarse ground on the triangles that are drawn
    const coarse = (x: number, z: number) => {
      const u = Math.min(N - 1e-9, (x / size) * N), v = Math.min(N - 1e-9, (z / size) * N), i = u | 0, j = v | 0, a = u - i, b = v - j, k = j * V + i;
      return a + b <= 1 ? parent[k] + (parent[k + 1] - parent[k]) * a + (parent[k + V] - parent[k]) * b : parent[k + V + 1] + (parent[k + V] - parent[k + V + 1]) * (1 - a) + (parent[k + 1] - parent[k + V + 1]) * (1 - b);
    };
    for (const [qx, qy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const h = piece((qx * size) / 2, (qy * size) / 2, size / 2, (x, z) => hill(x, z) + 3), { parent: away, half, span } = coarser(h, parent, N, qx, qy);
      for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
        const k = j * V + i;
        expect(h[k] + away[k]).toBeCloseTo(coarse((qx * size) / 2 + (i * size) / 2 / N, (qy * size) / 2 + (j * size) / 2 / N), 3);
        if (!((i | j) & 1)) expect(half[k]).toBe(0);
        expect(Math.max(Math.abs(away[k]), Math.abs(half[k]))).toBeLessThanOrEqual(span);
      }
    }
  });
});
