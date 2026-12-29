/** The trees around the viewer: which map tiles are planted, and how each tree is drawn. */
import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import type { SunShadows } from '../render/shadows';
import { COVER_N } from '../workers/vector.worker';
import { FLORA_SPECIES, FOREST_SPLIT, type ForestReply, type ForestRequest } from '../workers/forest.worker';
import { Flora } from './flora/flora';
import type { Species } from './flora/leaves';
import type { GeoFrame } from './geo';
import type { ImagerySource } from './sources';
import type { Terrain } from './terrain';

const Z = 16;

export interface ForestQuality {
  /** How far trees are drawn, and how far as full models, m. */
  reach: number;
  near: number;
  density: number;
  /** Pixels per picture of a tree. */
  frame: number;
  detail: number;
  workers: number;
}

export type FloraName = ForestRequest['flora'];

interface Chunk {
  from: number;
  n: number;
  geometry: THREE.InstancedBufferGeometry;
  mesh: THREE.Mesh;
  caster: THREE.Mesh | null;
  x: number;
  z: number;
}

interface Tile {
  key: string;
  state: 'loading' | 'arrived' | 'planted' | 'empty';
  x: number;
  y: number;
  ox: number;
  oz: number;
  size: number;
  data: ForestReply | null;
  chunks: Chunk[];
  /** Ground resolution the trees were last set on. */
  res: number;
  used: number;
}

export class Forest {
  readonly group = new THREE.Group();
  readonly flora: Flora;
  private readonly workers: Worker[] = [];
  private readonly tiles = new Map<string, Tile>();
  private readonly byId = new Map<number, Tile>();
  private nextId = 1;
  private frame = 0;
  private readonly nearSets: { mesh: THREE.Mesh; pos: Float32Array; tint: Uint8Array; more: Uint8Array; n: number }[] = [];
  private readonly nearAt = new THREE.Vector3(1e9, 0, 0);
  private nearDirty = true;
  private readonly cap: number;
  /** Counts up whenever trees appear, move or go. */
  version = 0;
  /** Tiles still on their way, for the loading screen. */
  busy = 0;
  trees = 0;
  /** Strips without trees: take-off and landing. */
  readonly clear: { ax: number; az: number; bx: number; bz: number; r: number }[];

  constructor(
    renderer: THREE.WebGLRenderer, private readonly geo: GeoFrame, private readonly terrain: Terrain, private readonly q: ForestQuality,
    private readonly kind: FloraName, private readonly imagery: ImagerySource, private readonly swiss: boolean, private readonly larch: number,
    private readonly shadows: SunShadows | null, clear: Forest['clear'],
  ) {
    this.clear = clear;
    this.flora = new Flora(renderer, [...FLORA_SPECIES[kind]] as Species[], q.frame, q.detail, true);
    for (let i = 0; i < q.workers; i++) {
      const w = new Worker(new URL('../workers/forest.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<ForestReply>) => this.arrive(e.data);
      this.workers.push(w);
    }
    this.cap = Math.round(500 + q.near * q.near * 0.09);
    this.flora.models.forEach((m, i) => {
      const g = new THREE.InstancedBufferGeometry();
      for (const n of ['position', 'normal', 'uv', 'look']) g.setAttribute(n, m.geometry.attributes[n]);
      g.setIndex(m.geometry.index);
      const pos = new Float32Array(this.cap * 4), tint = new Uint8Array(this.cap * 4), more = new Uint8Array(this.cap * 4);
      g.setAttribute('iPos', new THREE.InstancedBufferAttribute(pos, 4).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute('iTint', new THREE.InstancedBufferAttribute(tint, 4, true).setUsage(THREE.DynamicDrawUsage));
      g.setAttribute('iMore', new THREE.InstancedBufferAttribute(more, 4, true).setUsage(THREE.DynamicDrawUsage));
      g.instanceCount = 0;
      const mesh = new THREE.Mesh(g, this.flora.nearMaterials[i]);
      mesh.frustumCulled = false;
      mesh.visible = false;
      this.group.add(mesh);
      this.nearSets.push({ mesh, pos, tint, more, n: 0 });
    });
    this.flora.farMaterial.uniforms.uReach.value.set(q.reach * 0.55, q.reach);
    this.casterMaterial = shadows ? shadows.treeMaterial(this.flora.albedo.texture, this.flora.radii) : null;
  }
  private readonly casterMaterial: THREE.Material | null;

  private arrive(r: ForestReply) {
    const t = this.byId.get(r.id);
    this.byId.delete(r.id);
    if (!t) return;
    t.data = r;
    t.state = r.pos.length ? 'arrived' : 'empty';
  }

  /** @param cover map cover of a level 14 tile, or null while it is not there yet */
  update(cam: THREE.Vector3, cover: (x: number, y: number) => Uint8Array | null) {
    const f = this.frame++;
    if (f % 10 === 0) this.choose(cam, cover);
    // one tile per picture is planted or set on finer ground
    let work: Tile | null = null, best = Infinity;
    for (const t of this.tiles.values()) {
      if (t.state !== 'arrived' && t.state !== 'planted') continue;
      const d = this.distance(t, cam), res = this.terrain.resolutionAt(t.ox + t.size / 2, t.oz + t.size / 2);
      if (t.state === 'arrived' ? res > 12 : !(res * 1.9 < t.res && d < 900)) continue;
      const p = d + (t.state === 'arrived' ? 0 : 300);
      if (p < best) { best = p; work = t; }
    }
    if (work) {
      if (work.state === 'arrived') this.plant(work); else this.seat(work);
      this.version++;
      this.nearDirty = true;
      this.shadows?.touch();
    }
    if (f % 6 === 0) this.thin(cam);
    this.closeUp(cam);
  }

  private distance(t: Tile, p: THREE.Vector3) {
    return Math.hypot(Math.max(t.ox - p.x, 0, p.x - t.ox - t.size), Math.max(t.oz - p.z, 0, p.z - t.oz - t.size));
  }

  private choose(cam: THREE.Vector3, cover: (x: number, y: number) => Uint8Array | null) {
    const { geo, q } = this, size = geo.tileSize(Z);
    const a = geo.tileAt(Z, cam.x - q.reach, cam.z - q.reach), b = geo.tileAt(Z, cam.x + q.reach, cam.z + q.reach);
    const want: { x: number; y: number; d: number }[] = [];
    let loading = this.byId.size;
    for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) {
      const o = geo.tileOrigin(Z, x, y), d = Math.hypot(Math.max(o.x - cam.x, 0, cam.x - o.x - size), Math.max(o.z - cam.z, 0, cam.z - o.z - size));
      if (d > q.reach) continue;
      const t = this.tiles.get(`${x}/${y}`);
      if (t) t.used = this.frame; else want.push({ x, y, d });
    }
    want.sort((p, r) => p.d - r.d);
    this.busy = want.length + loading;
    for (const w of want) {
      if (loading >= this.workers.length * 2) break;
      const big = cover(w.x >> 2, w.y >> 2);
      if (!big) continue;
      loading++;
      this.load(w.x, w.y, big);
    }
    for (const [k, t] of this.tiles) if (t.state !== 'loading' && this.frame - t.used > 500) { this.drop(t); this.tiles.delete(k); }
  }

  private load(x: number, y: number, big: Uint8Array) {
    const { geo, terrain } = this, o = geo.tileOrigin(Z, x, y), size = geo.tileSize(Z), key = `${x}/${y}`;
    const t: Tile = { key, state: 'loading', x, y, ox: o.x, oz: o.z, size, data: null, chunks: [], res: Infinity, used: this.frame };
    this.tiles.set(key, t);
    const n = COVER_N / 4, cover = new Uint8Array(n * n), cx = (x & 3) * n, cy = (y & 3) * n;
    for (let j = 0; j < n; j++) cover.set(big.subarray((cy + j) * COVER_N + cx, (cy + j) * COVER_N + cx + n), j * n);
    const id = this.nextId++;
    this.byId.set(id, t);
    const m: ForestRequest = {
      id, x, y, size, photoUrl: this.imagery.url, photoMax: this.imagery.maxZoom, lidar: this.swiss, coarse: !!this.imagery.paint, flora: this.kind, larch: this.larch, cover, coverN: n, density: this.q.density,
      alt: [terrain.heightAt(o.x, o.z), terrain.heightAt(o.x + size, o.z), terrain.heightAt(o.x, o.z + size), terrain.heightAt(o.x + size, o.z + size)],
    };
    this.workers[(x + y * 3) % this.workers.length].postMessage(m);
  }

  private cleared(x: number, z: number) {
    for (const c of this.clear) {
      const dx = c.bx - c.ax, dz = c.bz - c.az, t = clamp(((x - c.ax) * dx + (z - c.az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      if (Math.hypot(x - c.ax - dx * t, z - c.az - dz * t) < c.r) return true;
    }
    return false;
  }

  private plant(t: Tile) {
    const d = t.data!, S = FOREST_SPLIT, near = this.clear.some((c) => Math.abs(c.ax - t.ox - t.size / 2) < t.size + 200 && Math.abs(c.az - t.oz - t.size / 2) < t.size + 200);
    if (near) for (let i = 0; i < d.pos.length; i += 4) if (this.cleared(t.ox + d.pos[i], t.oz + d.pos[i + 2])) d.pos[i + 3] = 0;
    this.heights(t);
    t.state = 'planted';
    for (let k = 0; k < S * S; k++) {
      const from = d.start[k], n = d.start[k + 1] - from;
      if (!n) continue;
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('corner', this.flora.corner);
      g.setIndex(this.flora.index);
      g.setAttribute('iPos', new THREE.InstancedBufferAttribute(d.pos.subarray(from * 4, (from + n) * 4), 4));
      g.setAttribute('iTint', new THREE.InstancedBufferAttribute(d.tint.subarray(from * 4, (from + n) * 4), 4, true));
      g.setAttribute('iMore', new THREE.InstancedBufferAttribute(d.more.subarray(from * 4, (from + n) * 4), 4, true));
      g.instanceCount = n;
      const mesh = new THREE.Mesh(g, this.flora.farMaterial);
      mesh.position.set(t.ox, 0, t.oz);
      const x = t.ox + (((k % S) + 0.5) * t.size) / S, z = t.oz + ((((k / S) | 0) + 0.5) * t.size) / S;
      let caster: THREE.Mesh | null = null;
      if (this.casterMaterial) {
        caster = new THREE.Mesh(g, this.casterMaterial);
        caster.position.copy(mesh.position);
        caster.frustumCulled = false;
        caster.userData = { x, z, r: t.size / S };
        this.shadows!.scene.add(caster);
      }
      const c: Chunk = { from, n, geometry: g, mesh, caster, x, z };
      this.bound(t, c, d.pos);
      this.group.add(mesh);
      t.chunks.push(c);
      this.trees += n;
    }
  }

  private heights(t: Tile) {
    const p = t.data!.pos, T = this.terrain;
    for (let i = 0; i < p.length; i += 4) {
      p[i + 1] = T.heightAt(t.ox + p[i], t.oz + p[i + 2]) - 0.15;
      if (p[i + 1] < 0.4) p[i + 3] = 0;
    }
    t.res = T.resolutionAt(t.ox + t.size / 2, t.oz + t.size / 2);
  }

  private seat(t: Tile) {
    this.heights(t);
    for (const c of t.chunks) {
      c.geometry.attributes.iPos.needsUpdate = true;
      this.bound(t, c, t.data!.pos);
    }
  }

  private bound(t: Tile, c: Chunk, p: Float32Array) {
    let lo = Infinity, hi = -Infinity;
    for (let i = c.from * 4; i < (c.from + c.n) * 4; i += 4) { lo = Math.min(lo, p[i + 1]); hi = Math.max(hi, p[i + 1] + p[i + 3]); }
    c.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(c.x - t.ox, (lo + hi) / 2, c.z - t.oz), Math.hypot((t.size / FOREST_SPLIT) * 0.72, (hi - lo) / 2) + 8);
  }

  /** Fewer trees further out; the shader fades the same ones. */
  private thin(cam: THREE.Vector3) {
    const R = this.q.reach, half = this.geo.tileSize(Z) / FOREST_SPLIT * 0.72;
    for (const t of this.tiles.values()) for (const c of t.chunks) {
      const d = Math.max(0, Math.hypot(c.x - cam.x, c.z - cam.z) - half), keep = 1 - smoothstep(R * 0.55, R, d);
      c.geometry.instanceCount = Math.ceil(c.n * Math.min(1, keep + 0.01));
      c.mesh.visible = keep > 0;
    }
  }

  /** Collect the trees close enough to be drawn as full models. */
  private closeUp(cam: THREE.Vector3) {
    const R = this.q.near, u = this.flora.farMaterial.uniforms.uNearAt.value as THREE.Vector4;
    if (!this.nearDirty && this.nearAt.distanceTo(cam) < Math.max(3, R * 0.06)) return;
    this.nearDirty = false;
    this.nearAt.copy(cam);
    u.set(cam.x, cam.y, cam.z, R);
    for (const s of this.nearSets) s.n = 0;
    const m = this.nearSets[0].mesh.position;
    m.set(Math.round(cam.x), 0, Math.round(cam.z));
    for (const t of this.tiles.values()) {
      if (t.state !== 'planted' || this.distance(t, cam) > R * 1.15) continue;
      const { pos, tint, more } = t.data!;
      for (const c of t.chunks) {
        if (Math.hypot(c.x - cam.x, c.z - cam.z) > R * 1.15 + t.size / FOREST_SPLIT) continue;
        for (let i = c.from; i < c.from + c.n; i++) {
          const o = i * 4, x = t.ox + pos[o], z = t.oz + pos[o + 2], rnd = tint[o + 3] / 255;
          if (Math.abs(x - cam.x) > R * 1.15 || Math.abs(z - cam.z) > R * 1.15 || pos[o + 3] <= 0) continue;
          if (Math.hypot(x - cam.x, pos[o + 1] - cam.y, z - cam.z) >= R * (0.85 + 0.3 * rnd)) continue;
          const s = this.nearSets[more[o + 2]];
          if (s.n >= this.cap) continue;
          const k = s.n++ * 4;
          s.pos[k] = x - m.x; s.pos[k + 1] = pos[o + 1]; s.pos[k + 2] = z - m.z; s.pos[k + 3] = pos[o + 3];
          for (let q = 0; q < 4; q++) { s.tint[k + q] = tint[o + q]; s.more[k + q] = more[o + q]; }
        }
      }
    }
    for (const s of this.nearSets) {
      const g = s.mesh.geometry as THREE.InstancedBufferGeometry;
      s.mesh.position.copy(m);
      s.mesh.visible = s.n > 0;
      g.instanceCount = s.n;
      if (!s.n) continue;
      for (const n of ['iPos', 'iTint', 'iMore']) {
        const a = g.attributes[n] as THREE.InstancedBufferAttribute;
        a.clearUpdateRanges();
        a.addUpdateRange(0, s.n * 4);
        a.needsUpdate = true;
      }
    }
  }

  /** Calls `f` with position, ground, height and crown radius of every tree near a point. */
  each(x: number, z: number, R: number, f: (x: number, y: number, z: number, h: number, r: number) => void) {
    for (const t of this.tiles.values()) {
      if (t.state !== 'planted' || x < t.ox - R || z < t.oz - R || x > t.ox + t.size + R || z > t.oz + t.size + R) continue;
      const { pos, more } = t.data!;
      for (let o = 0; o < pos.length; o += 4) {
        const px = t.ox + pos[o], pz = t.oz + pos[o + 2];
        if (Math.abs(px - x) < R && Math.abs(pz - z) < R && pos[o + 3] > 0) f(px, pos[o + 1], pz, pos[o + 3], this.flora.radii[more[o + 2]] * pos[o + 3] * (more[o] / 127.5));
      }
    }
  }

  private drop(t: Tile) {
    for (const c of t.chunks) {
      this.group.remove(c.mesh);
      if (c.caster) this.shadows!.scene.remove(c.caster);
      c.geometry.deleteAttribute('corner');
      c.geometry.setIndex(null);
      c.geometry.dispose();
      this.trees -= c.n;
    }
    t.chunks = [];
    t.data = null;
    this.nearDirty = true;
  }

  dispose() {
    for (const w of this.workers) w.terminate();
    for (const t of this.tiles.values()) this.drop(t);
    for (const s of this.nearSets) {
      const g = s.mesh.geometry;
      for (const n of ['position', 'normal', 'uv', 'look']) g.deleteAttribute(n);
      g.setIndex(null);
      g.dispose();
    }
    this.flora.dispose();
    this.group.removeFromParent();
  }
}
void lerp;
