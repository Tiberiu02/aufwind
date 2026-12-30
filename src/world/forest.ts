/** The trees around the viewer: which map tiles are planted, and how each tree is drawn. */
import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import { Batch, type Part } from '../render/batch';
import type { SunShadows } from '../render/shadows';
import { COVER_N } from '../workers/cover';
import type { ForestReply, ForestRequest } from '../workers/forest.worker';
import { FLORA_SPECIES, FOREST_SPLIT } from '../workers/layout';
import { Flora } from './flora/flora';
import type { Species } from './flora/leaves';
import type { GeoFrame } from './geo';
import type { ImagerySource } from './sources';
import type { Terrain } from './terrain';

const Z = 16;

interface MapOf {
  coverOf(x: number, y: number): Uint8Array | null;
  roadsIn(x: number, y: number, ox: number, oz: number, size: number): Float32Array;
  housesIn(x: number, y: number, ox: number, oz: number, size: number): Float32Array;
}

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
  /** How many of them are drawn at this distance. */
  show: number;
  part: Part;
  tile: Tile;
  x: number;
  z: number;
  /** Middle height and radius of what stands here, and the distance when last looked at. */
  y: number;
  r: number;
  d: number;
  /** Ground resolution the trees were last set on. */
  res: number;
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
  /** Positions, colours and the rest on the graphics card. */
  buffers: WebGLBuffer[];
  /** How far the trees have come into view, 0..1. */
  shown: number;
  /** Out of view when it was asked for. */
  aside: boolean;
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
  private readonly nearDir = new THREE.Vector3();
  private nearHalf = 0;
  private nearDirty = true;
  private squeeze = 1;
  private readonly cap: number;
  /** Counts up whenever trees appear, move or go. */
  version = 0;
  /** Patches that stand on coarser ground than there is by now. */
  private rough = 0;
  /** Tiles still on their way, for the loading screen. */
  busy = 1;
  trees = 0;
  /** Strips without trees: take-off and landing. */
  readonly clear: { ax: number; az: number; bx: number; bz: number; r: number }[];

  constructor(
    private readonly renderer: THREE.WebGLRenderer, private readonly geo: GeoFrame, private readonly terrain: Terrain, private readonly q: ForestQuality,
    private readonly kind: FloraName, private readonly imagery: ImagerySource, private readonly swiss: boolean, private readonly larch: number,
    private readonly shadows: SunShadows | null, clear: Forest['clear'], private readonly tint: [number, number, number] = [1, 1, 1],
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
    const B = (this.batch = new Batch(renderer, this.flora.farMaterial, 1, (b, cam) => this.paint(b, cam)));
    this.lend();
    this.group.add(B.mesh);
    this.caster = shadows ? new Batch(renderer, shadows.treeMaterial(this.flora.albedo.texture, this.flora.radii), 0, (b) => this.cast(b)) : null;
    if (this.caster) shadows!.scene.add(this.caster.mesh);
  }
  private readonly batch: Batch;
  private readonly caster: Batch | null;
  private common: WebGLBuffer[] = [];
  /** The square that every picture of a tree is drawn on. */
  private lend() {
    const B = this.batch;
    this.common = B.free(() => [B.buffer(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])), B.buffer(new Uint16Array([0, 1, 2, 2, 1, 3]), true)]);
  }

  /** The graphics card has forgotten everything: the trees are planted again, and their pictures taken anew. */
  renew() {
    this.batch.renew(); this.caster?.renew();
    this.lend();
    this.flora.renew();
    for (const t of this.tiles.values()) if (t.state === 'planted') { for (const c of t.chunks) this.trees -= c.n; t.chunks = []; t.buffers = []; t.state = 'arrived'; }
    this.nearDirty = true;
  }

  private readonly frustum = new THREE.Frustum();
  private readonly sphere = new THREE.Sphere();
  private readonly seen: Chunk[] = [];
  /** Trees drawn as pictures in the last picture. */
  drawn = 0;

  /** Every patch of forest in view, nearest first. */
  private paint(b: Batch, cam: THREE.Camera) {
    const { gl } = b, c = cam.position, base = b.at('uBase');
    this.frustum.setFromProjectionMatrix(this.m4.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    this.seen.length = 0;
    this.drawn = 0;
    for (const t of this.tiles.values()) for (const k of t.chunks) {
      if (!k.show) continue;
      this.sphere.center.set(k.x, k.y, k.z);
      this.sphere.radius = k.r;
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      k.d = Math.hypot(k.x - c.x, k.z - c.z);
      this.seen.push(k);
    }
    this.seen.sort((p, q) => p.d - q.d);
    let last: Tile | null = null;
    for (const k of this.seen) {
      if (k.tile !== last) { last = k.tile; gl.uniform4f(base, last.ox - c.x, -c.y, last.oz - c.z, last.shown); }
      gl.bindVertexArray(k.part.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, k.show);
      this.drawn += k.show;
    }
  }
  private readonly m4 = new THREE.Matrix4();

  /** The same trees as the sun sees them. */
  private cast(b: Batch) {
    const { gl } = b, { x, z, reach } = this.shadows!.now, base = b.at('uBase');
    for (const t of this.tiles.values()) {
      if (!t.chunks.length) continue;
      gl.uniform3f(base, t.ox, 0, t.oz);
      for (const k of t.chunks) {
        if (!k.show || Math.hypot(k.x - x, k.z - z) > reach + k.r) continue;
        gl.bindVertexArray(k.part.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0, k.show);
      }
    }
  }

  private arrive(r: ForestReply) {
    const t = this.byId.get(r.id);
    this.byId.delete(r.id);
    if (!t) return;
    t.data = r;
    t.state = r.pos.length ? 'arrived' : 'empty';
    if (!r.ok) setTimeout(() => { if (this.tiles.get(t.key) === t) this.tiles.delete(t.key); }, 12000); // no line: once more later
    this.due = true;
  }
  /** A worker has nothing to do: look for the next tile right away. */
  private due = true;

  /**
   * @param map cover of level 14 tiles, null while they are not there yet, and their roads
   * @param seen the viewer can see the woods, so new trees come into view gently; if not, more is done at once
   * @param view where the viewer looks, and half the angle of the picture from corner to corner
   */
  update(dt: number, cam: THREE.Vector3, map: MapOf, seen: boolean, view: { dir: THREE.Vector3; half: number }) {
    const f = this.frame++;
    if (f % 10 === 0 || this.due) this.choose(cam, map);
    if (this.flora.update(this.renderer)) { this.shadows?.touch(); return; }
    for (let k = seen ? 1 : 4; k > 0 && this.settle(cam, seen); k--);
    for (const t of this.tiles.values()) if (t.shown < 1 && t.state === 'planted') { t.shown = seen ? Math.min(1, t.shown + dt / 1.4) : 1; if (this.distance(t, cam) < this.q.near * 1.2) this.nearDirty = true; }
    if (f % 6 === 0) this.thin(cam);
    this.closeUp(cam, view);
  }

  /** Plants the closest tile that waits for it, or sets a few patches on finer ground. False if there is nothing to do. */
  private settle(cam: THREE.Vector3, seen: boolean) {
    let work: Tile | null = null, best = Infinity, turn = this.frame;
    const rough: { c: Chunk; d: number; res: number }[] = [];
    for (const t of this.tiles.values()) {
      if (t.state !== 'arrived' && t.state !== 'planted') continue;
      const d = this.distance(t, cam);
      if (t.state === 'arrived') { if (d < best && this.terrain.resolutionAt(t.ox + t.size / 2, t.oz + t.size / 2) <= 12) { best = d; work = t; } continue; }
      if (d < 900) for (const c of t.chunks) {
        if (seen && ++turn % 8 !== 0) continue; // the ground does not change that fast
        const res = this.ground(t, c);
        if (res < c.res * 0.93) rough.push({ c, d: Math.hypot(c.x - cam.x, c.z - cam.z), res });
      }
    }
    this.rough = 0;
    if (work) { this.plant(work); work.shown = seen ? 0 : 1; }
    else {
      const n = seen ? 1 : 8;
      rough.sort((p, q) => p.d - q.d).slice(0, n).forEach((r) => this.seat(r.c, r.res));
      this.rough = Math.max(0, rough.length - n);
    }
    if (!work && !rough.length) return false;
    this.version++;
    this.nearDirty = true;
    this.shadows?.touch();
    return true;
  }

  /** Pieces around the eye that are still on their way. */
  todo(cam: THREE.Vector3) {
    let n = this.busy + Math.ceil(this.rough / 8);
    for (const t of this.tiles.values()) if (t.state === 'arrived' && this.distance(t, cam) < this.q.reach) n++;
    return n;
  }

  private distance(t: Tile, p: THREE.Vector3) {
    return Math.hypot(Math.max(t.ox - p.x, 0, p.x - t.ox - t.size), Math.max(t.oz - p.z, 0, p.z - t.oz - t.size));
  }

  /** Where the viewer looks. */
  readonly facing = new THREE.Vector3(0, 0, -1);

  /** Woods in view come first, and the curtain does not wait for the others: they grow in gently anyway. */
  private choose(cam: THREE.Vector3, map: MapOf) {
    const { geo, q, facing: v } = this, size = geo.tileSize(Z), flat = Math.hypot(v.x, v.z) || 1;
    const a = geo.tileAt(Z, cam.x - q.reach, cam.z - q.reach), b = geo.tileAt(Z, cam.x + q.reach, cam.z + q.reach);
    const want: { x: number; y: number; d: number; aside: boolean }[] = [];
    let loading = this.byId.size;
    for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) {
      const o = geo.tileOrigin(Z, x, y), d = Math.hypot(Math.max(o.x - cam.x, 0, cam.x - o.x - size), Math.max(o.z - cam.z, 0, cam.z - o.z - size));
      if (d > q.reach) continue;
      const t = this.tiles.get(`${x}/${y}`);
      if (t) { t.used = this.frame; continue; }
      const mx = o.x + size / 2 - cam.x, mz = o.z + size / 2 - cam.z, aside = d > 200 && (mx * v.x + mz * v.z) / flat < 0.35 * Math.hypot(mx, mz);
      want.push({ x, y, d: aside ? d + q.reach : d, aside });
    }
    want.sort((p, r) => p.d - r.d);
    this.due = false;
    this.busy = want.filter((w) => !w.aside).length + [...this.byId.values()].filter((t) => !t.aside).length + this.flora.pending;
    for (const w of want) {
      // two are drawn while others are still on the line
      if (loading >= this.workers.length + 2) break;
      const big = map.coverOf(w.x >> 2, w.y >> 2);
      if (!big) { this.due = true; continue; }
      loading++;
      this.load(w.x, w.y, big, map, w.aside);
    }
    for (const [k, t] of this.tiles) if (t.state !== 'loading' && this.frame - t.used > 500) { this.drop(t); this.tiles.delete(k); }
  }

  private load(x: number, y: number, big: Uint8Array, map: MapOf, aside: boolean) {
    const { geo, terrain } = this, o = geo.tileOrigin(Z, x, y), size = geo.tileSize(Z), key = `${x}/${y}`;
    const t: Tile = { key, state: 'loading', x, y, ox: o.x, oz: o.z, size, data: null, chunks: [], buffers: [], shown: 1, aside, used: this.frame };
    this.tiles.set(key, t);
    const n = COVER_N / 4, cover = new Uint8Array(n * n), cx = (x & 3) * n, cy = (y & 3) * n;
    for (let j = 0; j < n; j++) cover.set(big.subarray((cy + j) * COVER_N + cx, (cy + j) * COVER_N + cx + n), j * n);
    const id = this.nextId++;
    this.byId.set(id, t);
    const m: ForestRequest = {
      id, x, y, size, photoUrl: this.imagery.url, photoMax: this.imagery.maxZoom, lidar: this.swiss, coarse: !!this.imagery.paint, flora: this.kind, larch: this.larch, cover, coverN: n, density: this.q.density, tint: this.tint, veil: this.imagery.veil, roads: map.roadsIn(x >> 2, y >> 2, o.x, o.z, size), houses: map.housesIn(x >> 2, y >> 2, o.x, o.z, size),
      alt: [terrain.heightAt(o.x, o.z), terrain.heightAt(o.x + size, o.z), terrain.heightAt(o.x, o.z + size), terrain.heightAt(o.x + size, o.z + size)],
    };
    this.workers[(x + y * 3) % this.workers.length].postMessage(m);
  }

  /** Kept free of trees, at launch and landing. */
  cleared(x: number, z: number) {
    for (const c of this.clear) {
      const dx = c.bx - c.ax, dz = c.bz - c.az, t = clamp(((x - c.ax) * dx + (z - c.az) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      if (Math.hypot(x - c.ax - dx * t, z - c.az - dz * t) < c.r) return true;
    }
    return false;
  }

  private plant(t: Tile) {
    const d = t.data!, S = FOREST_SPLIT, near = this.clear.some((c) => Math.abs(c.ax - t.ox - t.size / 2) < t.size + 200 && Math.abs(c.az - t.oz - t.size / 2) < t.size + 200);
    if (near) for (let i = 0; i < d.pos.length; i += 4) if (this.cleared(t.ox + d.pos[i], t.oz + d.pos[i + 2])) d.pos[i + 3] = 0;
    this.heights(t, 0, d.pos.length / 4);
    t.state = 'planted';
    const B = this.batch;
    B.free(() => {
      const [pos, tint, more] = (t.buffers = [B.buffer(d.pos, false, true), B.buffer(d.tint), B.buffer(d.more)]);
      for (let k = 0; k < S * S; k++) {
        const from = d.start[k], n = d.start[k + 1] - from;
        if (!n) continue;
        const part = B.part([
          [this.common[0], { location: 0, size: 2, type: 'float' }],
          [pos, { location: 1, size: 4, type: 'float', instanced: true, offset: from * 16 }],
          [tint, { location: 2, size: 4, type: 'ubyte', normalized: true, instanced: true, offset: from * 4 }],
          [more, { location: 3, size: 4, type: 'ubyte', normalized: true, instanced: true, offset: from * 4 }],
        ], this.common[1], []);
        const c: Chunk = { from, n, show: n, part, tile: t, x: t.ox + (((k % S) + 0.5) * t.size) / S, z: t.oz + ((((k / S) | 0) + 0.5) * t.size) / S, y: 0, r: 0, d: 0, res: 0 };
        c.res = this.ground(t, c);
        this.bound(t, c, d.pos);
        t.chunks.push(c);
        this.trees += n;
      }
    });
  }

  private heights(t: Tile, from: number, n: number) {
    const p = t.data!.pos, T = this.terrain;
    for (let i = from * 4; i < (from + n) * 4; i += 4) {
      p[i + 1] = T.heightAt(t.ox + p[i], t.oz + p[i + 2]) - 0.15;
      if (p[i + 1] < 0.4) p[i + 3] = 0;
    }
  }

  /** How fine the ground is under a patch, on average: it arrives in pieces smaller than the patch. */
  private ground(t: Tile, c: Chunk) {
    const h = t.size / FOREST_SPLIT * 0.36, T = this.terrain;
    return (T.resolutionAt(c.x, c.z) + T.resolutionAt(c.x - h, c.z - h) + T.resolutionAt(c.x + h, c.z - h) + T.resolutionAt(c.x - h, c.z + h) + T.resolutionAt(c.x + h, c.z + h)) / 5;
  }

  private seat(c: Chunk, res: number) {
    const t = c.tile, p = t.data!.pos, { gl } = this.batch;
    this.heights(t, c.from, c.n);
    c.res = res;
    gl.bindBuffer(gl.ARRAY_BUFFER, t.buffers[0]);
    gl.bufferSubData(gl.ARRAY_BUFFER, c.from * 16, p, c.from * 4, c.n * 4);
    this.bound(t, c, p);
  }

  private bound(t: Tile, c: Chunk, p: Float32Array) {
    let lo = Infinity, hi = -Infinity;
    for (let i = c.from * 4; i < (c.from + c.n) * 4; i += 4) { lo = Math.min(lo, p[i + 1]); hi = Math.max(hi, p[i + 1] + p[i + 3]); }
    c.y = (lo + hi) / 2;
    c.r = Math.hypot((t.size / FOREST_SPLIT) * 0.72, (hi - lo) / 2) + 8;
  }

  /** Fewer trees further out; the shader fades the same ones. */
  private thin(cam: THREE.Vector3) {
    const R = this.q.reach, half = this.geo.tileSize(Z) / FOREST_SPLIT * 0.72;
    for (const t of this.tiles.values()) for (const c of t.chunks) {
      const d = Math.max(0, Math.hypot(c.x - cam.x, c.z - cam.z) - half), keep = 1 - smoothstep(R * 0.55, R, d);
      c.show = keep > 0 ? Math.ceil(c.n * Math.min(1, keep + 0.01)) : 0;
    }
  }

  /** Collect the trees close enough to be drawn as full models. */
  private closeUp(cam: THREE.Vector3, view: { dir: THREE.Vector3; half: number }) {
    const R = this.q.near * this.squeeze, step = Math.max(3, R * 0.06);
    // what lies well outside the picture is left out, until the view has turned half of that margin
    if (!this.nearDirty && this.nearAt.distanceTo(cam) < step && this.nearDir.dot(view.dir) > 0.97 && view.half < this.nearHalf + 0.05) return;
    this.nearDirty = false;
    this.nearAt.copy(cam);
    this.nearDir.copy(view.dir);
    this.nearHalf = view.half;
    const { x: vx, y: vy, z: vz } = view.dir, wide = view.half + 0.35;
    this.flora.near.value.set(R, step, R * 0.16);
    let over = 0, most = 0;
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
          const dy = pos[o + 1] + pos[o + 3] / 2 - cam.y, d = Math.hypot(x - cam.x, pos[o + 1] - cam.y, z - cam.z);
          if (d >= R * (0.85 + 0.3 * rnd)) continue;
          if (d > 25 && Math.acos(clamp(((x - cam.x) * vx + dy * vy + (z - cam.z) * vz) / d, -1, 1)) > wide + pos[o + 3] / d) continue;
          const s = this.nearSets[more[o + 2]];
          if (s.n >= this.cap) { over++; continue; }
          const k = s.n++ * 4;
          most = Math.max(most, s.n);
          s.pos[k] = x - m.x; s.pos[k + 1] = pos[o + 1]; s.pos[k + 2] = z - m.z; s.pos[k + 3] = pos[o + 3];
          for (let q = 0; q < 4; q++) { s.tint[k + q] = tint[o + q]; s.more[k + q] = q < 3 ? more[o + q] : t.shown * 255; }
        }
      }
    }
    // a thicket holds more than there is room for: models reach less far, rather than leave gaps
    if (over) { this.squeeze *= Math.sqrt(this.cap / (this.cap + over)) * 0.96; this.nearDirty = true; this.closeUp(cam, view); return; }
    if (this.squeeze < 1 && most < this.cap * 0.8) this.squeeze = Math.min(1, this.squeeze * 1.05);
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
    for (const c of t.chunks) { this.batch.drop(c.part); this.trees -= c.n; }
    for (const b of t.buffers) this.batch.gl.deleteBuffer(b);
    t.buffers = [];
    t.chunks = [];
    t.data = null;
    this.nearDirty = true;
  }

  dispose() {
    for (const w of this.workers) w.terminate();
    for (const t of this.tiles.values()) this.drop(t);
    for (const b of this.common) this.batch.gl.deleteBuffer(b);
    this.batch.dispose();
    this.caster?.dispose();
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
