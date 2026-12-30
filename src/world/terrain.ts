/**
 * Streaming terrain. A quadtree of square nodes, each a grid of real heights with its own
 * aerial picture. Nodes are refined until one picture pixel covers about one screen pixel, so
 * the cost on screen is roughly constant whatever the altitude, and only what is needed is
 * downloaded.
 */
import * as THREE from 'three';
import { clamp } from '../core/math';
import { Batch, type Part } from '../render/batch';
import { groundMaterials, paintGround } from '../render/ground';
import { sharedMaterial } from '../render/shared';
import { makeWaves, water } from '../render/water';
import type { GeoFrame } from './geo';
import { coarser, makeGrid } from './grid';
import { ELEVATION, type ImagerySource } from './sources';
import type { FromWorker, NodeResult, ToWorker } from '../workers/protocol';
import { TERRAIN_FRAG, TERRAIN_VERT } from './terrain.glsl';

export interface TerrainOptions {
  geo: GeoFrame;
  imagery: ImagerySource;
  elevationMax: number;
  tint: [number, number, number];
  /** Cells per node side: 128 for desktops, 64 for phones. */
  cells: number;
  workers: number;
  /** Picture pixels per screen pixel at which a node is split; lower is sharper. */
  detail: number;
  /** Nodes kept on the GPU. */
  budget: number;
  maxAnisotropy: number;
  /** Pixels a side of the relief and cover pictures. */
  relief: number;
  /** Pixels a side of the close-up surfaces. */
  surface: number;
  /** Laser-measured vegetation exists here. */
  lidar: boolean;
  /** How far trees stand in three dimensions; from there on the photo shows them. */
  trees: number;
  /** Snow or autumn, and fog, right from the start? */
  season: boolean;
  fog: boolean;
  /** Steps to look for mountains that mirror in water; 0 leaves them out. */
  mirror: number;
  /** A dune: open ground is sand. */
  dune?: boolean;
  renderer: THREE.WebGLRenderer;
}

const ROOT_Z = 9;
const enum S { New, Loading, Loaded, Ready, Failed }

class Node {
  state: S = S.New;
  id = 0;
  part: Part | null = null;
  /** Its photo or that of the closest parent that has one, and which part of it. */
  map: THREE.Texture | null = null;
  readonly uv = [0, 0, 1];
  /** Photo, relief, cover and bare ground on the graphics card. */
  gl: (WebGLTexture | null)[] = [];
  /** Distance and size on the screen when last seen. */
  d = 0;
  px = 0;
  /** Last picture it was in view, itself or through its quarters. */
  seen = -9;
  /** How far its four quarters have taken its place, 0..1, and how much this one still looks like the piece it came from. */
  open = 0;
  like = 0;
  /** Largest difference in height to that piece, m. */
  span = 0;
  tex: THREE.Texture | null = null;
  data: NodeResult | null = null;
  heights: Float32Array | null = null;
  surface: Int8Array | null = null;
  colors: Uint8Array | null = null;
  bare: Uint8Array | null = null;
  maps: THREE.Texture[] = [];
  min: number;
  max: number;
  kids: Node[] | null = null;
  used = 0;
  priority = 0;
  /** Lowest and highest point are known, at least roughly. */
  sure = false;
  tries = 0;
  readonly ox: number;
  readonly oz: number;
  readonly size: number;
  constructor(readonly z: number, readonly x: number, readonly y: number, readonly parent: Node | null, geo: GeoFrame) {
    const o = geo.tileOrigin(z, x, y);
    this.ox = o.x; this.oz = o.z;
    this.size = geo.tileSize(z);
    this.min = parent?.min ?? -50;
    this.max = parent?.max ?? 4800;
  }
}

export class Terrain {
  readonly group = new THREE.Group();
  private readonly roots: Node[] = [];
  private readonly workers: Worker[] = [];
  private readonly byId = new Map<number, Node>();
  private readonly gpu = new Set<Node>();
  private readonly uploads: Node[] = [];
  private readonly grid: { position: Float32Array; index: Uint16Array; full: number; half: number };
  private readonly batch: Batch;
  /** Ground so far away that nothing stands on it: a much shorter shader. */
  private readonly beyond: Batch;
  private readonly farFrom: number;
  private shared: WebGLBuffer[] = [];
  private readonly show: Node[] = [];
  /** Triangles drawn last, for statistics. */
  tris = 0;
  readonly uniforms: Record<string, THREE.IUniform>;
  private readonly source: { vertexShader: string; fragmentShader: string };
  /** Reads along the view for one pixel of the photo, at most. */
  private readonly sharp: number;
  private season = true;
  private fog = true;
  private readonly frustum = new THREE.Frustum();
  private readonly box = new THREE.Box3();
  private readonly m4 = new THREE.Matrix4();
  private readonly want: Node[] = [];
  private started = false;
  private nextId = 1;
  private inflight = 0;
  private frame = 0;
  private readonly maxZ: number;
  private readonly gridWaits = new Map<number, { ask: ToWorker; done(h: Float32Array): void }>();
  /** Pieces that did not arrive after several tries, and when to try again. */
  private readonly lame = new Map<Node, number>();
  /** Nodes drawn in the last frame, for statistics. */
  drawn = 0;
  /** Pending work, for the loading screen. */
  pending = 0;
  failures = 0;
  disposed = false;

  constructor(readonly opt: TerrainOptions) {
    const { geo, imagery, cells } = opt;
    const paint = !!(imagery as ImagerySource).paint;
    this.maxZ = paint ? 17 : Math.min(18, Math.max(imagery.maxZoom - 1, Math.min(opt.elevationMax + Math.log2(512 / cells), imagery.maxZoom + 2)));
    this.grid = makeGrid(cells);
    this.screenTint = opt.tint.map((v) => v ** (1 / 2.2));
    const photoSun: [number, number, number] = [0.27, 0.766, geo.origin.lat < 0 ? -0.58 : 0.58];
    this.source = { vertexShader: TERRAIN_VERT, fragmentShader: `#define MIRROR ${opt.mirror}\n#define GROW ${(170 ** (1 / Math.max(1, opt.mirror - 1))).toFixed(4)}\n` + TERRAIN_FRAG };
    this.uniforms = {
        uRel: { value: new THREE.Vector4() },
        uLike: { value: new THREE.Vector4() },
        uSkirt: { value: 10 },
        uMap: { value: null },
        uUv: { value: new THREE.Vector3(0, 0, 1) },
        uGrade: { value: new THREE.Vector3(...imagery.grade) }, uTint: { value: new THREE.Vector3(...opt.tint) },
        uTexel: { value: 1 },
        uGeo: { value: null },
        uMask: { value: null },
        uGround: { value: null },
        uWrap: { value: new THREE.Vector2() },
        uDepthOfMap: { value: 0 },
        uReliefN: { value: Math.log2(opt.relief) },
        uFirn: { value: 1900 + (46 - Math.abs(geo.origin.lat)) * 110 }, uDune: { value: opt.dune ? 1 : 0 }, uSpace: { value: imagery.paint ? 1 : 0 },
        uClear: { value: [new THREE.Vector4(1e6, 0, 1e6, 1), new THREE.Vector4(1e6, 0, 1e6, 1)] }, uClearR: { value: new THREE.Vector2(1, 1) },
        uTrees: { value: new THREE.Vector2(opt.trees * 0.55, opt.trees) },
        // Surveys are flown around noon, with the sun in the south, or in the north below the equator.
        uPhotoSun: { value: new THREE.Vector3(...photoSun) },
        ...groundMaterials,
        ...water,
    };
    this.season = opt.season; this.fog = opt.fog;
    // Sharp ground at low angles costs a phone more than anything else in the picture.
    this.sharp = Math.min(cells > 32 ? 8 : 4, opt.maxAnisotropy);
    // Everything that stands on the ground is drawn before it, so what it hides need not be painted.
    this.batch = new Batch(opt.renderer, this.look(false), 2, (b, cam) => this.paint(b, cam, false));
    this.beyond = new Batch(opt.renderer, this.look(true), 2.5, (b, cam) => this.paint(b, cam, true));
    this.farFrom = Math.max(1000, opt.trees + 60);
    this.lend();
    this.group.add(this.batch.mesh, this.beyond.mesh);
    paintGround(opt.surface);
    makeWaves(this.sharp);
    for (let i = 0; i < opt.workers; i++) {
      const w = new Worker(new URL('../workers/terrain.worker.ts', import.meta.url), { type: 'module' });
      w.onmessage = (e: MessageEvent<FromWorker>) => this.receive(e.data);
      const init: ToWorker = { type: 'init', imageryUrl: imagery.url, imageryMax: imagery.maxZoom, paint, elevationUrl: ELEVATION.url, elevationMax: opt.elevationMax, cells, relief: opt.relief, lidar: opt.lidar, grade: imagery.grade, photoSun, tint: opt.tint, veil: imagery.veil, space: imagery.space };
      w.postMessage(init);
      this.workers.push(w);
    }
    const c = geo.tileAt(ROOT_Z, 0, 0);
    const cx = Math.floor(c.x - 0.5), cy = Math.floor(c.y - 0.5);
    // Two or three roots per axis, so at least half a root lies on every side of the site.
    for (let y = cy; y <= cy + 1; y++) for (let x = cx; x <= cx + 1; x++) this.roots.push(new Node(ROOT_Z, x, y, null, geo));
    // the workers start on the base while the page still builds everything else
    for (const r of this.roots) this.request(r);
  }

  /** The grid that all pieces have in common. */
  private lend() {
    this.shared = this.batch.free(() => [this.batch.buffer(this.grid.position), this.batch.buffer(this.grid.index, true)]);
  }

  /** The graphics card has forgotten everything: all pieces are fetched again, while their heights stay known. */
  renew() {
    this.batch.renew(); this.beyond.renew();
    this.lend();
    for (const n of this.gpu) {
      n.part = null; n.map = null; n.gl = []; n.tex = null; n.maps = [];
      n.state = S.New;
    }
    this.gpu.clear();
  }

  /** The first grid asked for: the country around the site in outline, long before its pieces are there. */
  private survey: { z: number; x0: number; y0: number; nx: number; ny: number; h: Float32Array } | null = null;

  /** Raw coarse elevation around the site for the weather model. */
  requestGrid(z: number, x0: number, y0: number, nx: number, ny: number): Promise<Float32Array> {
    const id = this.nextId++;
    return new Promise((res) => {
      const ask: ToWorker = { type: 'grid', id, z, x0, y0, nx, ny };
      this.gridWaits.set(id, { ask, done: (h) => { this.survey ??= { z, x0, y0, nx, ny, h: h.slice() }; res(h); } });
      this.workers[0].postMessage(ask);
    });
  }

  private receive(m: FromWorker) {
    if (this.disposed) return;
    if (m.type === 'grid') {
      this.gridWaits.get(m.id)?.done(m.heights);
      this.gridWaits.delete(m.id);
      return;
    }
    const grid = this.gridWaits.get(m.id);
    if (grid) { this.failures++; setTimeout(() => { if (!this.disposed) this.workers[0].postMessage(grid.ask); }, 4000); return; }
    const n = this.byId.get(m.id);
    this.byId.delete(m.id);
    if (!n) return;
    this.inflight--;
    if (m.type === 'error') {
      n.tries++;
      n.state = n.tries > 3 && m.message !== 'cancelled' ? S.Failed : S.New;
      if (n.state === S.Failed) this.lame.set(n, performance.now() + 12000);
      this.failures++;
      return;
    }
    n.data = m;
    n.min = m.min; n.max = m.max; n.sure = true;
    n.heights = m.heights;
    n.surface = m.surface;
    n.colors = m.colors;
    n.bare = m.groundColors;
    n.state = S.Loaded;
    this.last = null;
    this.uploads.push(n);
  }

  /** Were new pictures sent to the graphics card in the last update? */
  sent = false;

  /**
   * Pick nodes for this view, issue downloads, and hand finished nodes to the GPU.
   * @param hidden nobody sees the picture yet
   */
  update(cam: THREE.PerspectiveCamera, viewportHeight: number, uploadsPerFrame = 2, hidden = false) {
    this.frame++;
    this.sent = this.uploads.length > 0;
    const p = cam.position;
    const focal = viewportHeight / (2 * Math.tan((cam.fov * Math.PI) / 360));
    // The frustum is tested in camera-relative space without curvature, with some slack.
    this.frustum.setFromProjectionMatrix(this.m4.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    for (let i = 0; i < uploadsPerFrame && this.uploads.length; i++) {
      this.uploads.sort((a, b) => b.priority - a.priority);
      this.upload(this.uploads.shift()!);
    }
    this.show.length = 0;
    this.want.length = 0;
    this.drawn = 0;
    if (this.frame % 40 === 0) this.grow(p.x, p.z);
    // Finer pieces take over within half a second. After a cut there is nothing to hide.
    const now = performance.now();
    this.step = hidden || this.eye.distanceTo(p) > 60 ? 1 : (now - this.before) / 500;
    this.eye.copy(p);
    // Behind the curtain the finest pieces are fetched straight away, without the coarser ones that they would cover.
    // On a slow line that does not come to an end, so after a while it goes from coarse to fine again.
    this.hidden = hidden ? this.hidden + Math.min(200, now - this.before) : 0; // a page in the background does not wait for anything
    this.before = now;
    this.joins = 0;
    if (hidden && this.hidden < 8000) for (const r of this.roots) this.plan(r, p, focal);
    else for (const r of this.roots) this.visit(r, p, focal, 0, false);
    this.blurred = 0;
    if (this.coming) this.prepare(this.coming, viewportHeight);
    this.show.sort((a, b) => a.d - b.d); // what is in front hides the rest before it costs anything
    this.want.sort((a, b) => b.priority - a.priority);
    this.pending = this.want.length + this.inflight + this.uploads.length + this.joins;
    const limit = this.workers.length * 4 + 2;
    for (const n of this.want) {
      if (this.inflight >= limit) break;
      this.request(n);
    }
    if (this.frame % 30 === 0) {
      this.evict();
      for (const [n, at] of this.lame) if (now > at) { this.lame.delete(n); if (n.state === S.Failed) { n.state = S.New; n.tries = 3; } }
    }
  }

  /** The world has no edge: new roots are added when the camera gets within 24 km of a missing one. */
  private grow(x: number, z: number) {
    const { geo } = this.opt, c = geo.tileAt(ROOT_Z, x, z), s = geo.tileSize(ROOT_Z);
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const tx = Math.floor(c.x) + i, ty = Math.floor(c.y) + j, o = geo.tileOrigin(ROOT_Z, tx, ty);
      if (this.roots.some((r) => r.x === tx && r.y === ty)) continue;
      if (Math.hypot(Math.max(o.x - x, 0, x - o.x - s), Math.max(o.z - z, 0, z - o.z - s)) < 24000) this.roots.push(new Node(ROOT_Z, tx, ty, null, geo));
    }
  }

  /** For how long nobody has seen the picture, ms, and when it was made last. */
  private hidden = 0;
  private before = 0;
  /** Coarser pieces put together from their quarters in this picture. */
  private joins = 0;

  /** Lowest and highest ground of a piece that is not there yet, from the outline. */
  private guess(n: Node) {
    const s = this.survey;
    if (!s) return false;
    const k = 512 * 2 ** (s.z - n.z), x0 = Math.max(0, Math.floor(n.x * k - s.x0) - 1), x1 = Math.min(s.nx - 1, Math.ceil((n.x + 1) * k - s.x0) + 1), y0 = Math.max(0, Math.floor(n.y * k - s.y0) - 1), y1 = Math.min(s.ny - 1, Math.ceil((n.y + 1) * k - s.y0) + 1);
    if (x0 >= x1 || y0 >= y1) return false;
    n.min = Infinity; n.max = -Infinity;
    for (let j = y0; j <= y1; j++) for (let i = x0; i <= x1; i++) { const v = s.h[j * s.nx + i]; if (v < n.min) n.min = v; if (v > n.max) n.max = v; }
    return (n.sure = true);
  }

  /** Like `visit`, but asks for whole branches at once. @returns whether the piece is there */
  private plan(n: Node, p: THREE.Vector3, focal: number): boolean {
    n.used = this.frame;
    if (!n.sure) this.guess(n);
    const d = (n.d = Math.max(1, Math.hypot(Math.max(n.ox - p.x, 0, p.x - n.ox - n.size), Math.max(n.min - p.y, 0, p.y - n.max), Math.max(n.oz - p.z, 0, p.z - n.oz - n.size))));
    this.box.min.set(n.ox, n.min - 60, n.oz);
    this.box.max.set(n.ox + n.size, n.max + 20, n.oz + n.size);
    const seen = this.frustum.intersectsBox(this.box), px = (n.px = ((n.size / 512) * focal) / d), base = !n.parent;
    n.like = 0;
    n.priority = px * (seen ? 1 : 0.3) + (base ? 1e6 : 0);
    let all = false, own = true;
    if (n.sure && px > this.opt.detail * (seen ? 1 : 2.2) && n.z < this.maxZ) {
      all = true; own = base;
      if (!n.kids) { n.kids = []; for (let k = 0; k < 4; k++) n.kids.push(new Node(n.z + 1, n.x * 2 + (k & 1), n.y * 2 + (k >> 1), n, this.opt.geo)); }
      for (const k of n.kids) {
        if (!this.plan(k, p, focal)) all = false;
        own ||= k.state === S.Failed || (k.state === S.Ready && !k.tex); // it has to stand in for its quarter, or lend it its photo
      }
    }
    if (n.state === S.New) {
      if (own) this.want.push(n); else if (all && this.joins++ < 6) this.join(n);
    }
    if (n.state !== S.Ready) return false;
    n.open = all ? 1 : 0;
    if (!all && seen) { this.show.push(n); this.drawn++; }
    return true;
  }

  /** Puts a piece together from its quarters, which are all there: it is needed when the view moves away. */
  private join(n: Node) {
    const N = this.opt.cells, V = N + 1, q = n.kids!, s = q[0].surface!.length / (V * V), heights = new Float32Array(V * V), surface = new Int8Array(V * V * s);
    for (let j = 0; j < V; j++) for (let i = 0; i < V; i++) {
      const a = +(i > N / 2), b = +(j > N / 2), k = q[b * 2 + a], from = (j * 2 - b * N) * V + i * 2 - a * N, to = j * V + i;
      heights[to] = k.heights![from];
      for (let c = 0; c < s; c++) surface[to * s + c] = k.surface![from * s + c];
    }
    const [geo, mask, ground] = [0, 1, 2].map((m) => halved(q.map((k) => k.maps[m].image as { data: Uint8Array; width: number })));
    n.min = Math.min(...q.map((k) => k.min)); n.max = Math.max(...q.map((k) => k.max));
    n.heights = heights; n.surface = surface;
    n.colors = halved(q.map((k) => ({ data: k.colors!, width: 64 }))); n.bare = halved(q.map((k) => ({ data: k.bare!, width: 64 })));
    n.data = { type: 'node', id: 0, heights, surface, min: n.min, max: n.max, image: null, colors: n.colors, geo, mask, ground, groundColors: n.bare };
    this.upload(n);
    // the photo is halved where it lies, on the graphics card
    const t = photo({ width: 512, height: 512 }), half = new THREE.Box2(new THREE.Vector2(), new THREE.Vector2(256, 256));
    t.source.dataReady = false;
    t.anisotropy = q[0].tex!.anisotropy;
    q.forEach((k, i) => { t.mipmapsAutoUpdate = i === 3; this.opt.renderer.copyTextureToTexture(k.tex!, t, half, new THREE.Vector2((i & 1) * 256, (i >> 1) * 256), 1); });
    n.tex = n.map = t;
    n.uv[0] = n.uv[1] = 0; n.uv[2] = 1;
    n.gl[0] = this.batch.handle(t);
  }

  private readonly eye = new THREE.Vector3(1e9, 0, 0);
  private step = 1;

  /** @param like how much of the coarser piece still shows; @param close it wants its place back */
  private visit(n: Node, p: THREE.Vector3, focal: number, like: number, close: boolean) {
    n.used = this.frame;
    const dx = Math.max(n.ox - p.x, 0, p.x - n.ox - n.size);
    const dz = Math.max(n.oz - p.z, 0, p.z - n.oz - n.size);
    const dy = Math.max(n.min - p.y, 0, p.y - n.max);
    const d = Math.max(1, Math.hypot(dx, dy, dz));
    this.box.min.set(n.ox, n.min - 60, n.oz);
    this.box.max.set(n.ox + n.size, n.max + 20, n.oz + n.size);
    const seen = this.frustum.intersectsBox(this.box);
    const px = ((n.size / 512) * focal) / d;
    // the base comes before everything else: nothing can start without it
    n.priority = px * (seen ? 1 : 0.3) + (!n.parent && n.state !== S.Ready ? 1e6 : 0);
    n.d = d; n.px = px; n.like = like;
    const smooth = seen && n.seen === this.frame - 1;
    if (seen) n.seen = this.frame;
    if (n.state === S.New) {
      this.want.push(n);
      return false;
    }
    if (n.state !== S.Ready) return false;
    // Behind the camera a coarser level will do until the view turns there.
    let split = !close && px > this.opt.detail * (seen ? 1 : 2.2) && n.z < this.maxZ;
    if (split) {
      if (!n.kids) {
        n.kids = [];
        for (let k = 0; k < 4; k++) n.kids.push(new Node(n.z + 1, n.x * 2 + (k & 1), n.y * 2 + (k >> 1), n, this.opt.geo));
      }
      for (const k of n.kids) {
        k.used = this.frame;
        if (k.state === S.Ready) continue;
        split = false;
        if (k.state === S.New) {
          k.priority = px * (seen ? 1 : 0.3);
          this.want.push(k);
        }
      }
    }
    if (split && smooth && like > 0 && n.open === 0) split = false; // one step after the other
    if (split) n.open = smooth ? Math.min(1, n.open + this.step) : 1;
    else if (n.open > 0) {
      const whole = n.kids!.every((k) => k.state === S.Ready);
      // the quarters of the quarters go first
      if (!smooth || !whole) n.open = 0; else if (!n.kids!.some((k) => k.open > 0)) n.open = Math.max(0, n.open - this.step);
    }
    if (n.open > 0) {
      for (const k of n.kids!) this.visit(k, p, focal, 1 - n.open, !split);
      return true;
    }
    if (seen) {
      this.show.push(n);
      this.drawn++;
    }
    return true;
  }

  /** The view after the next cut of a film: what it needs is fetched in time. */
  coming: THREE.PerspectiveCamera | null = null;
  /** Pieces near that view which still have to come. */
  blurred = 0;
  private prepare(cam: THREE.PerspectiveCamera, viewportHeight: number) {
    const p = cam.position, focal = viewportHeight / (2 * Math.tan((cam.fov * Math.PI) / 360));
    this.frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const go = (n: Node) => {
      this.box.min.set(n.ox, n.min - 60, n.oz);
      this.box.max.set(n.ox + n.size, n.max + 20, n.oz + n.size);
      const px = ((n.size / 512) * focal) / Math.max(1, this.box.distanceToPoint(p));
      if (n.state !== S.Ready || px < this.opt.detail || n.z >= this.maxZ || !this.frustum.intersectsBox(this.box)) return;
      n.kids ??= [0, 1, 2, 3].map((k) => new Node(n.z + 1, n.x * 2 + (k & 1), n.y * 2 + (k >> 1), n, this.opt.geo));
      for (const k of n.kids) {
        k.used = this.frame;
        if (k.state !== S.Ready && k.state !== S.Failed && px > this.opt.detail * 2) this.blurred++;
        if (k.state === S.New && !this.want.includes(k)) { k.priority = px * 0.5; this.want.push(k); }
        go(k);
      }
    };
    this.roots.forEach(go);
  }

  private request(n: Node) {
    n.state = S.Loading;
    n.id = this.nextId++;
    this.byId.set(n.id, n);
    this.inflight++;
    // Neighbours that share an elevation tile go to the same worker, which has it cached.
    const s = Math.log2(512 / this.opt.cells);
    const h = Math.imul(n.x >> s, 73856093) ^ Math.imul(n.y >> s, 19349663) ^ n.z;
    const w = this.workers[(h >>> 0) % this.workers.length];
    w.postMessage({ type: 'node', id: n.id, z: n.z, x: n.x, y: n.y, size: n.size } satisfies ToWorker);
  }

  private upload(n: Node) {
    const d = n.data;
    if (!d) return;
    n.data = null;
    const N = this.opt.cells, V = N + 1;
    const count = V * V + 4 * V;
    const h = new Float32Array(count);
    const s = new Int8Array(count * 4);
    h.set(d.heights);
    const { parent, half, span } = coarser(d.heights, n.parent?.heights ?? null, N, n.x & 1, n.y & 1);
    n.span = span;
    for (let k = 0; k < V * V; k++) { s[k * 4] = Math.round((parent[k] / span) * 127); s[k * 4 + 1] = Math.round((half[k] / span) * 127); s[k * 4 + 2] = d.surface[k * 2]; s[k * 4 + 3] = d.surface[k * 2 + 1]; }
    let o = V * V;
    for (let e = 0; e < 4; e++) for (let i = 0; i < V; i++, o++) {
      const k = e === 0 ? i : e === 1 ? N * V + i : e === 2 ? i * V : i * V + N;
      h[o] = d.heights[k];
      s.copyWithin(o * 4, k * 4, k * 4 + 4);
    }
    const B = this.batch;
    n.part = B.free(() => {
      const ha = B.buffer(h), sa = B.buffer(s);
      return B.part([[this.shared[0], { location: 0, size: 3, type: 'float' }], [ha, { location: 1, size: 1, type: 'float' }], [sa, { location: 2, size: 4, type: 'byte', normalized: true }]], this.shared[1], [ha, sa]);
    });

    // Where the survey has no finer picture, borrow the parent's.
    let tex: THREE.Texture | null = null;
    if (d.image) {
      tex = photo(d.image);
      tex.anisotropy = this.sharp;
      tex.onUpdate = () => { (d.image as ImageBitmap).close(); tex!.onUpdate = null; };
    }
    n.tex = tex;
    const R = this.opt.relief;
    n.maps = [picture(d.geo, R), picture(d.mask, R), picture(d.ground, 128, true)];
    n.uv[0] = n.uv[1] = 0; n.uv[2] = 1;
    let a: Node = n;
    while (!a.tex && a.parent) {
      n.uv[0] = (n.uv[0] + (a.x & 1)) / 2;
      n.uv[1] = (n.uv[1] + (a.y & 1)) / 2;
      n.uv[2] /= 2;
      a = a.parent;
    }
    n.map = a.tex;
    // Send the pictures now, one piece at a time, and not all at once when the piece is first drawn.
    n.gl = [n.map, ...n.maps].map((t) => (t ? B.handle(t) : null));
    this.gpu.add(n);
    n.state = S.Ready;
  }

  private look(far: boolean) {
    const defines: Record<string, number> = {};
    if (far) defines.FAR = 1;
    if (!this.season) defines.NO_SEASON = 1;
    if (!this.fog) defines.NO_FOG = 1;
    return lasting(sharedMaterial({ ...this.source, defines, uniforms: this.uniforms }));
  }

  /** Snow, golden or bare trees, and fog are only part of the shader when there are any. The new one is built in the background. */
  async setLook(season: boolean, fog: boolean, camera: THREE.Camera) {
    if (season === this.season && fog === this.fog) return;
    this.season = season; this.fog = fog;
    const near = this.look(false), far = this.look(true), stage = new THREE.Scene();
    stage.add(new THREE.Mesh(this.batch.mesh.geometry, near), new THREE.Mesh(this.batch.mesh.geometry, far));
    await this.opt.renderer.compileAsync(stage, camera).catch(() => {});
    if (this.disposed || this.season !== season || this.fog !== fog) return;
    this.batch.mesh.material = near;
    this.beyond.mesh.material = far;
  }

  /** Pieces in view, nearest first: those where things stand, or those beyond. */
  private paint(b: Batch, cam: THREE.Camera, beyond: boolean) {
    const { gl } = b, c = cam.position, N = this.opt.cells, { full, half } = this.grid;
    const rel = b.at('uRel'), like = b.at('uLike'), uv = b.at('uUv'), skirt = b.at('uSkirt'), texel = b.at('uTexel'), wrap = b.at('uWrap'), depth = b.at('uDepthOfMap');
    const units = [b.unit('uMap'), b.unit('uGeo'), b.unit('uMask'), b.unit('uGround')], mod = (v: number) => ((v % 4096) + 4096) % 4096;
    if (!beyond) this.tris = 0;
    for (const n of this.show) {
      if (n.d > this.farFrom !== beyond) continue;
      // Where a cell would only be a few pixels wide, every other point of the grid is enough.
      const cell = (n.px * 512) / N, coarse = cell < 9.5;
      gl.uniform4f(rel, n.ox - c.x, n.oz - c.z, n.size, -c.y);
      // the other points of the grid come and go on the lines between their neighbours
      gl.uniform4f(like, n.like, coarse ? 0 : Math.max(0, 1 - (cell - 9.5) / 3), n.span, n.uv[2] === 1 ? n.like * clamp(1 + Math.log2(n.px), 0, 1) : 0);
      gl.uniform3f(uv, n.uv[0], n.uv[1], n.uv[2]);
      gl.uniform1f(skirt, (n.size / N) * (coarse ? 4 : 2) + (n.max - n.min) * 0.06);
      gl.uniform1f(texel, n.size / 512 / n.uv[2]);
      gl.uniform2f(wrap, mod(n.ox), mod(n.oz));
      gl.uniform1f(depth, n.z);
      for (let k = 0; k < 4; k++) { gl.activeTexture(units[k]); gl.bindTexture(gl.TEXTURE_2D, n.gl[k]); }
      gl.bindVertexArray(n.part!.vao);
      gl.drawElements(gl.TRIANGLES, coarse ? half : full, gl.UNSIGNED_SHORT, coarse ? full * 2 : 0);
      this.tris += (coarse ? half : full) / 3;
    }
  }

  private evict() {
    if (this.gpu.size <= this.opt.budget) return;
    const old = [...this.gpu].filter((n) => n.used < this.frame - 60 && n.parent && !n.kids?.some((k) => k.state === S.Ready || k.state === S.Loading));
    old.sort((a, b) => a.used - b.used);
    for (const n of old) {
      if (this.gpu.size <= this.opt.budget) break;
      this.drop(n);
    }
  }

  private drop(n: Node) {
    if (n.part) this.batch.drop(n.part);
    n.tex?.dispose();
    for (const t of n.maps) t.dispose();
    n.part = null; n.map = null; n.gl = []; n.tex = null; n.maps = []; n.heights = null; n.surface = null; n.colors = null; n.bare = null; n.kids = null;
    n.state = S.New; n.open = 0;
    this.last = null;
    this.gpu.delete(n);
  }

  /** The piece found last, if nothing finer lies on any part of it: the next question is mostly about the same one. */
  private last: Node | null = null;

  private find(x: number, z: number): Node | null {
    const l = this.last;
    if (l && x >= l.ox && z >= l.oz && x < l.ox + l.size && z < l.oz + l.size) return l;
    let best: Node | null = null;
    for (const r of this.roots) {
      if (x < r.ox || z < r.oz || x >= r.ox + r.size || z >= r.oz + r.size) continue;
      let n: Node | undefined = r;
      while (n) {
        if (n.heights) best = n;
        if (!n.kids) break;
        const i: number = x >= n.ox + n.size / 2 ? 1 : 0, j: number = z >= n.oz + n.size / 2 ? 2 : 0;
        n = n.kids[i + j];
      }
    }
    this.last = best && !best.kids?.some((k) => k.heights || k.kids) ? best : null;
    return best;
  }

  /** Ground height from the finest loaded data, on the same triangles that are drawn. */
  heightAt(x: number, z: number): number {
    const n = this.find(x, z);
    if (!n) return 0;
    const N = this.opt.cells, V = N + 1, h = n.heights!;
    const u = clamp(((x - n.ox) / n.size) * N, 0, N - 1e-6), v = clamp(((z - n.oz) / n.size) * N, 0, N - 1e-6);
    const i = u | 0, j = v | 0, fu = u - i, fv = v - j, k = j * V + i;
    const a = h[k], b = h[k + 1], c = h[k + V], d = h[k + V + 1];
    // cells are split along the b-c diagonal, see makeGrid
    return fu + fv <= 1 ? a + (b - a) * fu + (c - a) * fv : d + (c - d) * (1 - fu) + (b - d) * (1 - fv);
  }

  /** Upward ground normal, averaged over `r` metres. */
  normalAt(x: number, z: number, r = 4, out = new THREE.Vector3()): THREE.Vector3 {
    const hx = this.heightAt(x + r, z) - this.heightAt(x - r, z), hz = this.heightAt(x, z + r) - this.heightAt(x, z - r);
    return out.set(-hx / (2 * r), 1, -hz / (2 * r)).normalize();
  }

  /**
   * Average colour (sRGB 0..255) of the open ground near a point, without the trees and houses in
   * the photo; `raw` takes the photo as it is. False while nothing is loaded.
   */
  private readonly screenTint: number[];
  colorAt(x: number, z: number, out: [number, number, number], raw = false): boolean {
    for (let n = this.find(x, z); n; n = n.parent) {
      const c = raw ? n.colors : n.bare;
      if (!c || !n.colors) continue;
      const i = clamp((((x - n.ox) / n.size) * 64) | 0, 0, 63), j = clamp((((z - n.oz) / n.size) * 64) | 0, 0, 63);
      const k = (j * 64 + i) * 4;
      const t = this.screenTint;
      out[0] = Math.min(255, c[k] * t[0]); out[1] = Math.min(255, c[k + 1] * t[1]); out[2] = Math.min(255, c[k + 2] * t[2]);
      return true;
    }
    return false;
  }

  /** Size in metres of the finest loaded node at a point. */
  resolutionAt(x: number, z: number) {
    const n = this.find(x, z);
    return n ? n.size / 512 : Infinity;
  }

  /** The first pieces of terrain have arrived; stays true from then on. */
  get rootsReady() {
    if (!this.started && this.roots.every((r) => r.state === S.Ready)) { this.started = true; this.arrive(); }
    return this.started;
  }
  private arrive!: () => void;
  /** The same as a promise. */
  readonly arrival = new Promise<void>((r) => { this.arrive = r; });

  get gpuNodes() {
    return this.gpu.size;
  }

  dispose() {
    this.disposed = true;
    for (const w of this.workers) w.terminate();
    for (const n of [...this.gpu]) this.drop(n);
    for (const b of this.shared) this.opt.renderer.getContext().deleteBuffer(b);
    this.batch.dispose();
    this.beyond.dispose();
  }
}

/** Keeps one material of every kind for good, so that its shader is not built again at the next site. */
const kinds = new Map<string, THREE.Material>();
function lasting(m: THREE.RawShaderMaterial) {
  const key = JSON.stringify(m.defines) + m.fragmentShader;
  if (!kinds.has(key)) kinds.set(key, m);
  return m;
}

function photo(image: { width: number; height: number }) {
  const t = new THREE.Texture(image as HTMLImageElement);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.needsUpdate = true;
  return t;
}

/** Four pictures side by side at half their size. */
function halved(q: { data: Uint8Array; width: number }[]) {
  const W = q[0].width, H = W >> 1, out = new Uint8Array(W * W * 4);
  q.forEach(({ data: d }, k) => {
    for (let y = 0; y < H; y++) for (let x = 0; x < H; x++) {
      const o = (y * 2 * W + x * 2) * 4, to = ((y + (k >> 1) * H) * W + x + (k & 1) * H) * 4;
      for (let c = 0; c < 4; c++) out[to + c] = (d[o + c] + d[o + 4 + c] + d[o + W * 4 + c] + d[o + W * 4 + 4 + c] + 2) >> 2;
    }
  });
  return out;
}

function picture(d: Uint8Array, n: number, srgb = false) {
  const t = new THREE.DataTexture(d as Uint8Array<ArrayBuffer>, n, n, THREE.RGBAFormat);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
