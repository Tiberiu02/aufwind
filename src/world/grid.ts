/** The grid every piece of ground is drawn with, and what it needs to turn into a coarser one without a jump. */

/**
 * Way from every point of a grid, m, to the ground of the piece this one is a quarter of (qx, qy: which),
 * and to the ground that is left when only every other point is drawn.
 */
export function coarser(h: Float32Array, from: Float32Array | null, N: number, qx: number, qy: number) {
  const V = N + 1, M = N / 2, parent = new Float32Array(V * V), half = new Float32Array(V * V), at = (i: number, j: number) => from![(qy * M + j / 2) * V + qx * M + i / 2];
  let span = 0.01;
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
    // cells are split along the diagonal from top right to bottom left: a point in between lies in the middle of a line in that direction
    const k = j * V + i, a = i & 1, b = j & 1;
    half[k] = (h[k + a - b * V] + h[k - a + b * V]) / 2 - h[k];
    parent[k] = from ? (at(i + a, j - b) + at(i - a, j + b)) / 2 - h[k] : half[k]; // without one it will be put together every other point of this
    span = Math.max(span, Math.abs(half[k]), Math.abs(parent[k]));
  }
  return { parent, half, span };
}

/** Unit grid with a skirt, position = (u, skirt, v), and its triangles twice: all of them, then those of every other point. */
export function makeGrid(N: number) {
  const V = N + 1;
  const pos = new Float32Array((V * V + 4 * V) * 3);
  let o = 0;
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) { pos[o++] = i / N; pos[o++] = 0; pos[o++] = j / N; }
  for (let e = 0; e < 4; e++) for (let i = 0; i < V; i++) {
    pos[o++] = e < 2 ? i / N : e === 2 ? 0 : 1;
    pos[o++] = 1;
    pos[o++] = e < 2 ? (e === 0 ? 0 : 1) : i / N;
  }
  const idx: number[] = [], base = V * V;
  const mesh = (q: number) => {
    for (let j = 0; j < N; j += q) for (let i = 0; i < N; i += q) {
      const a = j * V + i, b = a + q, c = a + V * q, d = c + q;
      idx.push(a, c, b, b, c, d);
    }
    for (let e = 0; e < 4; e++) for (let i = 0; i < N; i += q) {
      const s0 = base + e * V + i, s1 = s0 + q;
      const t0 = e === 0 ? i : e === 1 ? N * V + i : e === 2 ? i * V : i * V + N;
      const t1 = e < 2 ? t0 + q : t0 + V * q;
      if (e === 0 || e === 3) idx.push(t0, t1, s0, t1, s1, s0);
      else idx.push(t0, s0, t1, t1, s0, s1);
    }
  };
  mesh(1);
  const full = idx.length;
  mesh(2);
  return { position: pos, index: new Uint16Array(idx), full, half: idx.length - full };
}
