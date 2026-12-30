import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { hash2 } from '../src/core/math';
import { GeoFrame } from '../src/world/geo';

// neither a graphics card nor workers here: whatever is asked of them does nothing
const nothing: unknown = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => 1 : k === 'isColor' ? undefined : nothing), apply: () => nothing, construct: () => nothing as object });
vi.stubGlobal('Worker', class { postMessage() {} terminate() {} });
const { Forest } = await import('../src/world/forest');
const { slimness } = await import('../src/world/flora/flora');
const { treeModel } = await import('../src/world/flora/models');

const geo = new GeoFrame({ lat: 46.7, lon: 7.8 });
interface Set { n: number; pos: Float32Array; mesh: THREE.Mesh }

function wood(ground: { height: (x: number, z: number) => number; res: (x: number, z: number) => number }) {
  const f = new Forest(nothing as THREE.WebGLRenderer, geo, { heightAt: (x: number, z: number) => ground.height(x, z), resolutionAt: (x: number, z: number) => ground.res(x, z) } as never,
    { reach: 900, near: 60, density: 1, frame: 32, detail: 0.3, workers: 0 }, 'alpine', { url: '', maxZoom: 18 } as never, false, 0, null, []);
  const o = f as unknown as { tiles: Map<string, unknown>; choose: () => void; nearSets: Set[]; flora: { update: () => boolean } };
  o.choose = () => {};
  o.flora.update = () => false;
  const size = geo.tileSize(16), a = geo.tileAt(16, 0, 0), x = Math.floor(a.x), y = Math.floor(a.y), at = geo.tileOrigin(16, x, y), n = 4500, S = 3;
  const trees = Array.from({ length: n }, (_, i) => ({ x: hash2(i, 1) * size * 0.999, z: hash2(i, 2) * size * 0.999, h: 8 + 20 * hash2(i, 3), r: Math.floor(hash2(i, 4) * 255), s: i % 5 }));
  const cell = (t: { x: number; z: number }) => Math.floor((t.z / size) * S) * S + Math.floor((t.x / size) * S);
  trees.sort((p, q) => cell(p) - cell(q));
  const pos = new Float32Array(n * 4), tint = new Uint8Array(n * 4), more = new Uint8Array(n * 4), start = new Uint32Array(S * S + 1);
  trees.forEach((t, i) => { pos.set([t.x, 0, t.z, t.h], i * 4); tint.set([127, 127, 127, t.r], i * 4); more.set([127, 200, t.s, 0], i * 4); });
  for (let k = 0; k <= S * S; k++) start[k] = trees.filter((t) => cell(t) < k).length;
  o.tiles.set('t', { key: 't', state: 'arrived', x, y, ox: at.x, oz: at.z, size, data: { id: 0, ok: true, pos, tint, more, start }, chunks: [], buffers: [], shown: 1, used: 0 });
  return { f, sets: o.nearSets, trees: trees.map((t, i) => ({ ...t, x: at.x + pos[i * 4], z: at.z + pos[i * 4 + 2], y: () => pos[i * 4 + 1] })), mid: { x: at.x + size / 2, z: at.z + size / 2 } };
}

describe('the woods', () => {
  it('cut off the empty corners of the pictures of firs, and never a branch', () => {
    const fir = treeModel('spruce', 0.7), top = slimness(fir), p = fir.geometry.attributes.position.array;
    expect(top[0]).toBeLessThan(0.35);
    expect(top[7]).toBeGreaterThan(0.7);
    for (const j of [0, 3, 7]) for (let a = 0; a < 8; a++) {
      const e = (j / 7) * Math.PI / 2, az = (a / 8) * Math.PI * 2, c = Math.cos(e), s = Math.sin(e), hx = fir.radius * 1.05, hy = (0.5 * c + fir.radius * s) * 1.05;
      for (let k = 0; k < p.length; k += 3) {
        const x = (p[k] * Math.cos(az) - p[k + 2] * Math.sin(az)) / hx, y = ((p[k + 1] - 0.5) * c - (p[k] * Math.sin(az) + p[k + 2] * Math.cos(az)) * s) / hy;
        expect(Math.abs(x)).toBeLessThanOrEqual(1 + (top[j] - 1) * (y * 0.5 + 0.5) + 1e-6);
      }
    }
  });

  it('have a model for every tree that is close and in the picture', () => {
    const { f, sets, trees, mid } = wood({ height: () => 500, res: () => 1 }), cam = new THREE.Vector3(mid.x, 530, mid.z), dir = new THREE.Vector3(), half = 0.75;
    let missing = 0, asked = 0, drawn = 0;
    for (let k = 0; k < 400; k++) {
      const a = k * 0.05;
      cam.set(mid.x + 90 * Math.sin(a * 0.4), 520 + 15 * Math.sin(k * 0.03), mid.z + 90 * Math.cos(a * 0.4));
      dir.set(Math.sin(a), -0.35, -Math.cos(a)).normalize();
      f.update(0.03, cam, null as never, true, { dir, half });
      const [R, step] = f.flora.near.value.toArray(), have = new Set<string>();
      for (const s of sets) for (let i = 0; i < s.n; i++) have.add(`${(s.pos[i * 4] + s.mesh.position.x).toFixed(1)},${(s.pos[i * 4 + 2] + s.mesh.position.z).toFixed(1)}`);
      drawn += have.size;
      for (const t of trees) {
        const d = Math.hypot(t.x - cam.x, t.y() - cam.y, t.z - cam.z);
        if (d >= R * (0.85 + (0.3 * t.r) / 255) - step) continue; // a picture by now
        const seen = [0, 0.5, 1].some((q) => new THREE.Vector3(t.x - cam.x, t.y() + q * t.h - cam.y, t.z - cam.z).normalize().dot(dir) > Math.cos(half));
        if (!seen) continue;
        asked++;
        if (!have.has(`${t.x.toFixed(1)},${t.z.toFixed(1)}`)) missing++;
      }
    }
    expect(asked).toBeGreaterThan(5000);
    expect(missing).toBe(0);
    expect(drawn / asked).toBeLessThan(3);
  });

  it('stand on the ground everywhere once finer ground has arrived in any corner', () => {
    let fine = false;
    const corner = (x: number, z: number) => fine && x < 0 && z < 0, ground = { height: (x: number, z: number) => (corner(x, z) ? 507 : 500), res: (x: number, z: number) => (corner(x, z) ? 0.5 : 2) };
    const { f, trees, mid } = wood({ height: (x, z) => ground.height(x - mid0.x + 170, z - mid0.z + 170), res: (x, z) => ground.res(x - mid0.x + 170, z - mid0.z + 170) }), cam = new THREE.Vector3(mid.x, 540, mid.z), view = { dir: new THREE.Vector3(0, 0, -1), half: 0.7 };
    for (let k = 0; k < 5; k++) f.update(0.03, cam, null as never, true, view);
    fine = true;
    for (let k = 0; k < 200; k++) f.update(0.03, cam, null as never, true, view);
    const off = trees.filter((t) => Math.abs(t.y() - ground.height(t.x - mid.x + 170, t.z - mid.z + 170) + 0.15) > 0.01);
    expect(off.length).toBe(0);
  });
});
const mid0 = (() => { const size = geo.tileSize(16), a = geo.tileAt(16, 0, 0), o = geo.tileOrigin(16, Math.floor(a.x), Math.floor(a.y)); return { x: o.x + size / 2, z: o.z + size / 2 }; })();
