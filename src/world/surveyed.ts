/**
 * The buildings of Switzerland as swisstopo has surveyed them, roof by roof, around the player.
 * Further away, and until they arrive, houses stand there that are guessed from their outlines.
 */
import * as THREE from 'three';
import { download } from '../core/net';
import type { SunShadows } from '../render/shadows';
import type { BuildingReply, BuildingRequest } from '../workers/buildings.worker';
import { CHIMNEY, KIND, boards, dress, roofing } from '../workers/houses';
import { INFO, MASK, type SolidMesh } from '../workers/solids';
import type { GeoFrame } from './geo';
import type { Terrain } from './terrain';

const HOME = 'https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/';
/**
 * The new survey, which does not cover the whole country yet, and the one before it. Pieces are cells of a grid:
 * the new one has large cells where few houses stand and sixteenths of them elsewhere, the old one only large ones.
 */
const EDITIONS = ['sb3', 'sb2'] as const, LARGE = 9, SMALL = 11;
interface Grid { url: string; w: number; s: number; /** Size of the whole, degrees. */ dx: number; dy: number }

interface Piece {
  state: 'asked' | 'here' | 'none';
  ox: number;
  oz: number;
  /** Until when a failed one is left alone, seconds. */
  rest: number;
  mesh: THREE.Mesh | null;
  caster: THREE.Mesh | null;
  data: SolidMesh | null;
  /** Per building: is there one on the map as well? */
  known: Uint8Array;
}
/** What is known about the house of the map that stands in a place. */
export interface Known { seed: number; colour: number }

interface Tileset { root: { boundingVolume: { region?: number[] }; content?: { uri: string }; children?: Tileset['root'][] } }

export class Surveyed {
  readonly group = new THREE.Group();
  private readonly worker: Worker;
  private readonly pieces = new Map<string, Piece>();
  private readonly waits = new Map<number, Piece>();
  /** Small cells with houses according to the map; the others need not be asked for. */
  private readonly worth = new Set<string>();
  private grids: Record<(typeof EDITIONS)[number], Grid> | null = null;
  private nextId = 1;
  private time = 0;
  private frame = 0;
  private closed = false;
  /** Pieces that will be asked for as soon as there is room. */
  private wanted = 0;
  /** Called when houses have come or gone between these local x and z. */
  onChange: (x0: number, z0: number, x1: number, z1: number) => void = () => {};

  constructor(private readonly geo: GeoFrame, private readonly terrain: Terrain, private readonly reach: number, private readonly material: THREE.Material, private readonly shadows: SunShadows, private readonly free: BuildingRequest['free'], private readonly known: (x: number, z: number) => Known | null) {
    this.worker = new Worker(new URL('../workers/buildings.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<BuildingReply>) => void this.arrive(e.data);
    void this.find().catch(() => { /* the guessed houses stay */ });
  }

  /** The newest edition, and the grid it is cut into. */
  private async find() {
    const read = async (u: string) => (await download(u, (r) => r.json() as Promise<Tileset>, undefined, 4, true))!, all = await read(`${HOME}tileset.json`);
    const [sb3, sb2] = await Promise.all(EDITIONS.map(async (e): Promise<Grid> => {
      const uri = (all.root.children ?? []).map((c) => c.content?.uri ?? '').find((u) => u.includes(e))!, box = (await read(HOME + uri)).root.boundingVolume.region!.map((v) => (v * 180) / Math.PI);
      return { url: HOME + uri.replace(/[^/]*$/, ''), w: box[0], s: box[1], dx: box[2] - box[0], dy: box[3] - box[1] };
    }));
    this.grids = { sb3, sb2 };
  }

  private cell(x: number, z: number, e: (typeof EDITIONS)[number] = 'sb3', level = SMALL): [number, number] {
    const g = this.grids![e], p = this.geo.toLatLon(x, z);
    return [Math.floor(((p.lon - g.w) / g.dx) * 2 ** level), Math.floor(((p.lat - g.s) / g.dy) * 2 ** level)];
  }

  /** What to ask for next so that houses appear in a small cell: the new survey, large and small, then the old one. */
  private next(x: number, y: number): string[] {
    const open = (k: string) => { const p = this.pieces.get(k); return !p || (p.state === 'none' && this.time > p.rest); }, none = (k: string) => this.pieces.get(k)?.state === 'none';
    for (const k of [`sb3/${LARGE}/${x >> 2}/${y >> 2}`, `sb3/${SMALL}/${x}/${y}`]) { if (open(k)) return [k]; if (!none(k)) return []; }
    const m = this.middle(`sb3/${SMALL}/${x}/${y}`), r = m.r * 0.6;
    return [...new Set([[-r, -r], [r, -r], [-r, r], [r, r]].map(([u, v]) => `sb2/${LARGE}/${this.cell(m.x + u, m.z + v, 'sb2', LARGE).join('/')}`))].filter(open);
  }

  /** Houses the map knows, x, z, for the search. */
  private readonly later: Float32Array[] = [];
  expect(middles: Float32Array) {
    this.later.push(middles);
  }

  /** Pieces near the eye that are still on their way. */
  get todo() {
    let n = Math.max(this.waits.size, this.wanted);
    if (this.grids) for (const l of this.later) n += l.length ? 1 : 0;
    return n;
  }

  /** @param hidden nobody sees the picture yet, and waits for it */
  update(dt: number, cam: THREE.Vector3, hidden = false) {
    this.time += dt;
    if (!this.grids || this.frame++ % (hidden ? 3 : 15)) return;
    for (const l of this.later.splice(0)) for (let i = 0; i < l.length; i += 2) this.worth.add(this.cell(l[i], l[i + 1]).join('/'));
    const up = cam.y - this.terrain.heightAt(cam.x, cam.z), R = Math.sqrt(Math.max(0, this.reach ** 2 - up * up));
    for (const [k, p] of this.pieces) if (p.state !== 'asked' && this.away(p, k, cam) > this.reach * 1.35) { this.drop(p); this.pieces.delete(k); }
    this.wanted = 0;
    if (R < 60) return;
    const [a, b] = this.cell(cam.x - R, cam.z + R), [c, d] = this.cell(cam.x + R, cam.z - R), want: { k: string; far: number }[] = [];
    for (let y = b; y <= d; y++) for (let x = a; x <= c; x++) {
      if (!this.worth.has(`${x}/${y}`)) continue;
      const m = this.middle(`sb3/${SMALL}/${x}/${y}`), far = Math.hypot(m.x - cam.x, m.z - cam.z);
      if (far < R + m.r * 0.6) for (const k of this.next(x, y)) if (!want.some((w) => w.k === k)) want.push({ k, far });
    }
    want.sort((p, q) => p.far - q.far);
    this.wanted = want.length;
    for (const w of want.slice(0, Math.max(0, 3 - this.waits.size))) this.ask(w.k);
  }

  private middle(k: string) {
    const [e, ...at] = k.split('/'), g = this.grids![e as (typeof EDITIONS)[number]], [z, x, y] = at.map(Number), n = 2 ** -z, a = this.geo.toLocal({ lon: g.w + x * n * g.dx, lat: g.s + y * n * g.dy }), b = this.geo.toLocal({ lon: g.w + (x + 1) * n * g.dx, lat: g.s + (y + 1) * n * g.dy });
    return { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, r: Math.hypot(b.x - a.x, b.z - a.z) / 2 };
  }

  private away(_: Piece, k: string, cam: THREE.Vector3) {
    const m = this.middle(k);
    return Math.max(0, Math.hypot(m.x - cam.x, m.z - cam.z) - m.r);
  }

  private ask(k: string) {
    const m = this.middle(k), n = 32, heights = new Float32Array(n * n), p: Piece = { state: 'asked', ox: Math.round(m.x), oz: Math.round(m.z), rest: Infinity, mesh: null, caster: null, data: null, known: new Uint8Array(0) }, id = this.nextId++;
    this.pieces.set(k, p);
    this.waits.set(id, p);
    for (let i = 0; i < n * n; i++) heights[i] = this.terrain.heightAt(p.ox + ((i % n) / (n - 1) - 0.5) * 2 * m.r, p.oz + (Math.floor(i / n) / (n - 1) - 0.5) * 2 * m.r);
    this.worker.postMessage({ id, url: `${this.grids![k.slice(0, 3) as (typeof EDITIONS)[number]].url}${k.slice(4)}.b3dm`, origin: this.geo.origin, ox: p.ox, oz: p.oz, half: m.r, n, heights, free: this.free } satisfies BuildingRequest, [heights.buffer]);
  }

  private async arrive(r: BuildingReply) {
    const p = this.waits.get(r.id), m = r.mesh;
    if (!p || this.closed) return;
    if (!m?.index.length) { this.waits.delete(r.id); p.state = 'none'; if (r.failed) p.rest = this.time + 60; return; }
    p.known = new Uint8Array(m.info.length / INFO);
    await this.paint(p, m);
    this.waits.delete(r.id);
    if (this.closed) return;
    p.state = 'here';
    p.data = m;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 4, true));
    g.setAttribute('wall', new THREE.BufferAttribute(m.wall, 4));
    g.setAttribute('color', new THREE.BufferAttribute(m.color, 4, true));
    g.setIndex(new THREE.BufferAttribute(m.index, 1));
    g.computeBoundingSphere();
    p.mesh = new THREE.Mesh(g, this.material);
    p.mesh.position.set(p.ox, 0, p.oz);
    p.caster = new THREE.Mesh(g, this.shadows.solid);
    p.caster.position.copy(p.mesh.position);
    p.caster.frustumCulled = false;
    const s = g.boundingSphere!;
    p.caster.userData = { x: p.ox + s.center.x, z: p.oz + s.center.z, r: s.radius };
    this.group.add(p.mesh);
    this.shadows.scene.add(p.caster);
    this.shadows.touch();
    this.tell(p);
  }

  private tell(p: Piece) {
    const k = p.data!.mask;
    this.onChange(p.ox + k.x, p.oz + k.z, p.ox + k.x + k.w * MASK, p.oz + k.z + k.h * MASK);
  }

  /** Walls as the guessed house had them, roofs in the colour of the photo. A few milliseconds at a time: there may be hundreds. */
  private async paint(p: Piece, m: SolidMesh) {
    let since = performance.now();
    const { info, tips, color, normal } = m, rgb: [number, number, number] = [0, 0, 0], eaves = boards(true);
    for (let b = 0, n = info.length / INFO; b < n; b++) {
      if (performance.now() - since > 2.5) { await new Promise((r) => setTimeout(r, 0)); since = performance.now(); if (this.closed) return; }
      const at = (k: number) => info[b * INFO + k], x = p.ox + at(0), z = p.oz + at(1), seen: [number, number, number][] = [];
      let known = this.known(x, z);
      for (let k = 0; k < 4; k++) {
        const u = p.ox + tips[b * 8 + k * 2], v = p.oz + tips[b * 8 + k * 2 + 1];
        known ??= this.known(u, v);
        if (this.terrain.colorAt(u, v, rgb, true)) seen.push([...rgb]);
      }
      seen.sort((q, r) => q[0] + q[1] + q[2] - r[0] - r[1] - r[2]);
      const { colour, clay } = roofing(...(seen[seen.length >> 1] ?? [128, 92, 74]));
      let level = 0, all = 0;
      for (let i = at(6); i < at(7); i++) { const k = color[i * 4 + 3] / 20; if (k === KIND.flat) level++; if (k === KIND.flat || k === KIND.tiles) all++; }
      p.known[b] = known ? 1 : 0;
      const look = dress(known?.seed ?? Math.round(x) * 31 + Math.round(z), at(5), level > all * 0.6 || at(3) - at(2) > 12.5, known?.colour ?? -1, true);
      for (let i = at(6); i < at(7); i++) {
        const o = i * 4, k = color[o + 3] / 20;
        const c = k === KIND.plaster ? look.wall : k === KIND.planks ? eaves : k === KIND.stone ? CHIMNEY : colour;
        color[o] = c[0]; color[o + 1] = c[1]; color[o + 2] = c[2];
        if (k === KIND.plaster && look.timber) color[o + 3] = KIND.timber * 20;
        if (k === KIND.tiles && !clay) color[o + 3] = KIND.sheet * 20;
        normal[o + 3] = look.seed;
      }
    }
  }

  private drop(p: Piece) {
    if (!p.mesh) return;
    this.group.remove(p.mesh);
    this.shadows.scene.remove(p.caster!);
    p.mesh.geometry.dispose();
    p.mesh = p.caster = null;
    p.state = 'none';
    this.shadows.touch();
    this.tell(p);
    p.data = null;
  }

  /** Does a surveyed house stand where this outline is (corners `from` to `to` of x, z pairs)? */
  covers(pts: ArrayLike<number>, from: number, to: number, ox: number, oz: number): boolean {
    let cx = 0, cz = 0, on = 0;
    const n = to - from;
    for (let i = from; i < to; i++) { cx += pts[i * 2] / n; cz += pts[i * 2 + 1] / n; }
    // half-way and most of the way to every corner: maps rarely agree about the walls themselves
    for (let i = from; i < to; i++) for (const t of [0.45, 0.8]) {
      const x = cx + (pts[i * 2] - cx) * t + ox, z = cz + (pts[i * 2 + 1] - cz) * t + oz;
      for (const p of this.pieces.values()) {
        const k = p.mesh && p.data?.mask;
        if (!k) continue;
        const u = Math.round((x - p.ox - k.x) / MASK), v = Math.round((z - p.oz - k.z) / MASK);
        if (u >= 0 && v >= 0 && u < k.w && v < k.h && k.on[v * k.w + u]) { on++; break; }
      }
    }
    return on > n * 0.6; // of two per corner
  }

  /** Rectangles around the houses here that the map does not know, for collisions. */
  each(x: number, z: number, R: number, f: (cx: number, cz: number, hl: number, hw: number, a: number, y0: number, y1: number) => void) {
    for (const p of this.pieces.values()) {
      const m = p.mesh && p.data;
      if (!m) continue;
      for (let b = 0, n = m.info.length / INFO; b < n; b++) {
        const cx = p.ox + m.boxes[b * 5], cz = p.oz + m.boxes[b * 5 + 1];
        if (Math.abs(cx - x) < R + 30 && Math.abs(cz - z) < R + 30 && !p.known[b]) f(cx, cz, m.boxes[b * 5 + 2], m.boxes[b * 5 + 3], m.boxes[b * 5 + 4], m.info[b * INFO + 2], m.info[b * INFO + 3]);
      }
    }
  }

  dispose() {
    this.closed = true;
    this.worker.terminate();
    this.onChange = () => {};
    for (const p of this.pieces.values()) this.drop(p);
    this.pieces.clear();
    this.group.removeFromParent();
  }
}
