import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GeoFrame } from '../src/world/geo';
import { IMAGERY } from '../src/world/sources';
import type { FromWorker, NodeRequest, ToWorker } from '../src/workers/protocol';

/** Hills of different sizes, 500 to 3000 m. */
const ground = (x: number, z: number) => 1500 + 900 * Math.sin(x / 2900) * Math.cos(z / 3700) + 500 * Math.sin(x / 700 + z / 900) + 60 * Math.sin(x / 90) * Math.sin(z / 80);

const geo = new GeoFrame({ lat: 46.7, lon: 7.8 });
const jobs: { w: { onmessage?: (e: { data: FromWorker }) => void }; m: ToWorker }[] = [];
beforeAll(() => {
  vi.stubGlobal('Worker', class { onmessage?: () => void; postMessage(m: ToWorker) { if (m.type === 'node' || m.type === 'grid') jobs.push({ w: this, m }); } terminate() {} });
});
afterAll(() => { vi.unstubAllGlobals(); });

const gl = new Proxy({}, { get: (_t, k) => (typeof k === 'string' && k === k.toUpperCase() ? 1 : () => ({})) });
const renderer = { getContext: () => gl, properties: { get: () => ({ __webglTexture: {} }) }, initTexture() {}, state: { activeTexture() {} } } as unknown as THREE.WebGLRenderer;

function answer(m: NodeRequest): FromWorker {
  const N = 32, V = N + 1, o = geo.tileOrigin(m.z, m.x, m.y), heights = new Float32Array(V * V), four = new Uint8Array(4);
  let min = Infinity, max = -Infinity;
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) { const h = (heights[j * V + i] = ground(o.x + (i / N) * m.size, o.z + (j / N) * m.size)); min = Math.min(min, h); max = Math.max(max, h); }
  return { type: 'node', id: m.id, heights, surface: new Int8Array(V * V * 4), min, max, image: { close() {} } as unknown as ImageBitmap, colors: new Uint8Array(64 * 64 * 4), geo: four, mask: four, ground: four, groundColors: new Uint8Array(64 * 64 * 4) };
}

/** Loads the view of a camera; `n` pieces arrive between two pictures. */
async function load(hidden: boolean, survey: boolean, n = 3) {
  const { Terrain } = await import('../src/world/terrain');
  jobs.length = 0;
  const t = new Terrain({ geo, imagery: IMAGERY.swisstopo, elevationMax: 16, tint: [1, 1, 1], cells: 32, workers: 2, detail: 2, budget: 130, maxAnisotropy: 4, relief: 128, surface: 512, lidar: true, trees: 1100, season: false, fog: false, mirror: 0, renderer });
  const cam = new THREE.PerspectiveCamera(58, 0.5, 0.5, 160000);
  const look = (x: number, z: number, heading: number) => { cam.position.set(x, ground(x, z) + 8, z); cam.rotation.set(-0.12, heading, 0, 'YXZ'); cam.updateMatrixWorld(); };
  look(0, 0, 0.6);
  if (survey) {
    const z = 9, c = geo.tileAt(z, 0, 0), cell = geo.tileSize(z) / 512, x0 = Math.round(c.x * 512) - 128, y0 = Math.round(c.y * 512) - 128, o = geo.tileOrigin(z, 0, 0);
    void t.requestGrid(z, x0, y0, 256, 256);
    const j = jobs.pop()!;
    j.w.onmessage!({ data: { type: 'grid', id: (j.m as { id: number }).id, nx: 256, ny: 256, heights: Float32Array.from({ length: 65536 }, (_, k) => ground(o.x + (x0 + (k % 256) + 0.5) * cell, o.z + (y0 + Math.floor(k / 256) + 0.5) * cell)) } });
  }
  let asked = 0, pictures = 0;
  const settle = (h: boolean) => {
    for (let k = 0; k < 4000; k++) {
      t.update(cam, 900, 6, h); pictures++;
      if (!t.pending) return true;
      for (const j of jobs.splice(0, n)) { asked++; j.w.onmessage!({ data: answer(j.m as NodeRequest) }); }
    }
    return false;
  };
  const done = settle(hidden);
  return { t, cam, look, settle, done, count: () => ({ asked, pictures }) };
}

type Piece = { z: number; x: number; y: number; ox: number; oz: number; size: number; px: number };
const shown = (t: unknown) => (t as { show: Piece[] }).show;
/** No two pieces lie over each other. */
const apart = (list: Piece[]) => list.every((a, i) => list.every((b, k) => k <= i || a.z === b.z || !(a.z < b.z ? b.x >> (b.z - a.z) === a.x && b.y >> (b.z - a.z) === a.y : a.x >> (a.z - b.z) === b.x && a.y >> (a.z - b.z) === b.y)));

describe('terrain behind the curtain', () => {
  it('arrives as sharp as piece by piece, with fewer downloads', async () => {
    const slow = await load(false, false), fast = await load(true, true);
    expect(slow.done && fast.done).toBe(true);
    // the curtain opens: nothing changes any more, and nothing is missing
    expect(fast.settle(false)).toBe(true);
    const key = (p: Piece) => `${p.z}/${p.x}/${p.y}`, a = shown(slow.t).map(key).sort(), b = shown(fast.t).map(key).sort();
    expect(b).toEqual(a);
    expect(apart(shown(fast.t))).toBe(true);
    expect(fast.count().asked).toBeLessThan(slow.count().asked * 0.9);
  });

  it('has no holes when the view turns or moves away', async () => {
    const f = await load(true, true);
    for (const [x, z, a] of [[0, 0, 3.5], [900, -1500, 1], [6000, 4000, 2]] as const) {
      f.look(x, z, a);
      for (let k = 0; k < 4; k++) { f.t.update(f.cam, 900, 2, false); expect(apart(shown(f.t))).toBe(true); expect(shown(f.t).length).toBeGreaterThan(3); }
      expect(f.settle(false)).toBe(true);
      expect(shown(f.t).every((p) => p.px <= 2.001 || p.z >= 18)).toBe(true);
    }
    expect(f.t.gpuNodes).toBeLessThan(400);
  });
});
