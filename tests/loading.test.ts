import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GeoFrame } from '../src/world/geo';
import { IMAGERY } from '../src/world/sources';
import type { FromWorker, NodeRequest, ToWorker } from '../src/workers/protocol';

/** Hills of different sizes, 500 to 3000 m. */
const ground = (x: number, z: number) => 1500 + 900 * Math.sin(x / 2900) * Math.cos(z / 3700) + 500 * Math.sin(x / 700 + z / 900) + 60 * Math.sin(x / 90) * Math.sin(z / 80);

const geo = new GeoFrame({ lat: 46.7, lon: 7.8 });
let now = 1000;
const jobs: { w: { onmessage?: (e: { data: FromWorker }) => void }; m: ToWorker }[] = [];
beforeAll(() => {
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('Worker', class { onmessage?: () => void; postMessage(m: ToWorker) { if (m.type === 'node' || m.type === 'grid') jobs.push({ w: this, m }); } terminate() {} });
});
afterAll(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const gl = new Proxy({}, { get: (_t, k) => (typeof k === 'string' && k === k.toUpperCase() ? 1 : () => ({})) });
const renderer = { getContext: () => gl, properties: { get: () => ({ __webglTexture: {} }) }, initTexture() {}, copyTextureToTexture() {}, state: { activeTexture() {} } } as unknown as THREE.WebGLRenderer;

function answer(m: NodeRequest): FromWorker {
  const N = 32, V = N + 1, o = geo.tileOrigin(m.z, m.x, m.y), heights = new Float32Array(V * V), full = new Uint8Array(128 * 128 * 4);
  let min = Infinity, max = -Infinity;
  for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) { const h = (heights[j * V + i] = ground(o.x + (i / N) * m.size, o.z + (j / N) * m.size)); min = Math.min(min, h); max = Math.max(max, h); }
  return { type: 'node', id: m.id, heights, surface: new Int8Array(V * V * 4), min, max, image: { close() {} } as unknown as ImageBitmap, colors: new Uint8Array(64 * 64 * 4), geo: full, mask: full, ground: full, groundColors: new Uint8Array(64 * 64 * 4) };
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
    // finer pieces need a while to take over after they have arrived
    for (let k = 0, calm = 0; k < 4000; k++) {
      now += 16;
      t.update(cam, 900, 6, h); pictures++;
      calm = t.pending ? 0 : calm + 1;
      if (calm > (h ? 0 : 80)) return true;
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

describe('terrain behind the curtain', { timeout: 40000 }, () => {
  it('arrives as sharp as piece by piece, with fewer downloads', async () => {
    const slow = await load(false, false), fast = await load(true, true);
    expect(slow.done && fast.done).toBe(true);
    // the curtain opens: nothing changes any more, and nothing is missing
    const { asked } = fast.count();
    expect(fast.settle(false)).toBe(true);
    expect(fast.count().asked).toBe(asked);
    const key = (p: Piece) => `${p.z}/${p.x}/${p.y}`, a = shown(slow.t).map(key).sort(), b = shown(fast.t).map(key).sort();
    expect(b).toEqual(a);
    expect(apart(shown(fast.t))).toBe(true);
    expect(asked).toBeLessThan(slow.count().asked * 0.85);
  });

  it('puts the coarser pieces together from finer ones', async () => {
    const f = await load(true, true), t = f.t as unknown as { roots: Node[] };
    interface Node { heights: Float32Array | null; ox: number; oz: number; size: number; min: number; max: number; kids: Node[] | null; tex: unknown }
    let n = 0;
    const walk = (q: Node) => {
      if (!q.kids?.every((k) => k.heights)) return;
      n++;
      expect(q.heights && q.tex).toBeTruthy();
      for (const [i, j] of [[0, 0], [5, 9], [16, 16], [17, 30], [32, 32]]) expect(q.heights![j * 33 + i]).toBeCloseTo(ground(q.ox + (i / 32) * q.size, q.oz + (j / 32) * q.size), 0);
      expect(q.min).toBeLessThanOrEqual(Math.min(...q.heights!) + 0.01);
      q.kids.forEach(walk);
    };
    t.roots.forEach(walk);
    expect(n).toBeGreaterThan(10);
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

describe('flying over the terrain', { timeout: 60000 }, () => {
  it('never makes the ground jump when its detail changes', async () => {
    const { t, cam, look } = await load(false, false);
    const { coarser } = await import('../src/world/grid');
    type Drawn = Piece & { like: number; heights: Float32Array; parent: Drawn | null };
    const N = 32, V = N + 1, ways = new Map<Drawn, ReturnType<typeof coarser>>(), focal = 900 / (2 * Math.tan((29 * Math.PI) / 180));
    /** Height of the ground as it is drawn, with what the graphics card adds to it. */
    const drawn = (x: number, z: number) => {
      const on = (shown(t) as Drawn[]).filter((q) => x >= q.ox && z >= q.oz && x < q.ox + q.size && z < q.oz + q.size), n = on[0];
      expect(on.length).toBeLessThan(2);
      if (!n) return NaN;
      if (!ways.has(n)) ways.set(n, coarser(n.heights, n.parent?.heights ?? null, N, n.x & 1, n.y & 1));
      const w = ways.get(n)!, cell = (n.px * 512) / N, thin = Math.min(1, Math.max(0, 1 - (cell - 9.5) / 3)), at = (k: number) => n.heights[k] + (w.half[k] * thin) * (1 - n.like) + w.parent[k] * n.like;
      const u = ((x - n.ox) / n.size) * N, v = ((z - n.oz) / n.size) * N, i = u | 0, j = v | 0, a = u - i, b = v - j, k = j * V + i;
      return a + b <= 1 ? at(k) + (at(k + 1) - at(k)) * a + (at(k + V) - at(k)) * b : at(k + V + 1) + (at(k + V) - at(k + V + 1)) * (1 - a) + (at(k + 1) - at(k + V + 1)) * (1 - b);
    };
    const points = Array.from({ length: 400 }, (_, k) => ({ x: ((k % 20) - 10) * 130 + 17, z: -300 - ((k / 20) | 0) * 190 }));
    let worst = 0, changes = 0, was = points.map(() => NaN), pieces = '';
    for (let f = 0; f < 900; f++) {
      now += 16;
      look(0, -f * 1.2, 0); // seventy metres a second, straight ahead
      cam.position.y += 260;
      cam.updateMatrixWorld();
      t.update(cam, 900, 2, false);
      for (const j of jobs.splice(0, 2)) j.w.onmessage!({ data: answer(j.m as NodeRequest) });
      const h = points.map((p) => drawn(p.x, p.z)), list = shown(t).map((q) => `${q.z}/${q.x}/${q.y}`).sort().join();
      if (list !== pieces) changes++;
      pieces = list;
      if (f > 5) h.forEach((v, k) => { const p = points[k], d = Math.hypot(p.x - cam.position.x, p.z - cam.position.z, v - cam.position.y); if (p.z < cam.position.z - 60 && Number.isFinite(v - was[k])) worst = Math.max(worst, (Math.abs(v - was[k]) / d) * focal); });
      was = h;
    }
    expect(changes).toBeGreaterThan(20);
    expect(worst).toBeLessThan(0.1); // pixels from one picture to the next; ten times as much when finer pieces replace coarser ones at once
  });

  it('comes back after the graphics card has forgotten everything', async () => {
    const f = await load(true, true), before = shown(f.t).length, h = f.t.heightAt(300, -200);
    f.t.renew();
    expect(f.t.gpuNodes).toBe(0);
    expect(f.t.heightAt(300, -200)).toBe(h); // nobody falls through the ground meanwhile
    expect(f.settle(true) && f.settle(false)).toBe(true);
    expect(shown(f.t).length).toBe(before);
    expect(apart(shown(f.t))).toBe(true);
  });
});
