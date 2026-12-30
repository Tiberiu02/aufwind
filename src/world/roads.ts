/**
 * Life on the ground: cars, buses and trains that follow the real roads and railways around the
 * player, and parked cars by the houses. Vehicles only exist near the camera; new ones appear
 * where nobody is looking closely.
 */
import * as THREE from 'three';
import { clamp, damp, smoothstep, wrapPi } from '../core/math';
import { solidMaterial } from '../render/objects';
import { sharedMaterial } from '../render/shared';
import { HALF_WIDTH, Way, type RoadSet } from '../workers/roads';
import type { Terrain } from './terrain';
import { bus, car, van, wagon } from './vehicles';

interface Line { kind: number; flags: number; n: number; p: Float32Array; s: Float32Array; tile: string; y0: number; y1: number; heightsAt: number }
interface Mover {
  line: Line;
  dir: 1 | -1;
  s: number;
  v: number;
  pace: number;
  shape: number;
  tint: [number, number, number];
  heading: number;
  pitch: number;
  /** Trains remember where they have been: x, y, z, hidden. */
  trail: number[] | null;
  cars: number;
  gone: boolean;
  /** Where to go at the end of the line, chosen while it is still some way off; null: back again. */
  plan?: Turn | null;
  /** Speed that keeps a distance to the car in front. */
  room: number;
  /** Place last drawn, and how far it is still off its new lane: roads that meet differ in width. */
  at: number[];
  off: number[];
  /** Has just come onto another line. */
  hop: boolean;
}
interface Turn { line: Line; dir: 1 | -1; s: number; turn: number }

const SPEED = [30, 23, 18.5, 16.5, 13.5, 7.5, 4.5, 15];
/** Metres of road per vehicle. */
const ROOM = [55, 90, 170, 260, 480, 1500, 1e9, 0];
const PAINTS: [number, number, number][] = [[0.80, 0.80, 0.80], [0.74, 0.75, 0.76], [0.40, 0.42, 0.44], [0.16, 0.17, 0.18], [0.035, 0.037, 0.04], [0.02, 0.02, 0.022], [0.03, 0.09, 0.26], [0.42, 0.02, 0.02], [0.05, 0.16, 0.12], [0.45, 0.36, 0.22]];
/** The parked cars are chosen again after this many metres. */
const STEP = 45;
const CAR = 0, VAN = 1, BUS = 2, WAGON = 3, GAP = 0.9;

const SHADE_VERT = /* glsl */ `
in vec3 position;
in mat4 instanceMatrix;
uniform mat4 modelViewMatrix;
out vec2 vQ;
out float vFar;
void main() {
  vQ = position.xz;
  vec3 rel = (modelViewMatrix * (instanceMatrix * vec4(position, 1.0))).xyz * mat3(viewMatrix);
  vFar = 1.0 - smoothstep(250.0, 420.0, length(rel));
  gl_Position = project(rel);
}
`;
const SHADE_FRAG = /* glsl */ `
in vec2 vQ;
in float vFar;
out vec4 c;
void main() {
  vec2 q = abs(vQ) * 2.0;
  float a = (1.0 - smoothstep(0.55, 1.0, q.x)) * (1.0 - smoothstep(0.78, 1.0, q.y));
  c = vec4(0.0, 0.0, 0.0, a * 0.62 * vFar);
}
`;

export interface RoadOptions {
  /** Moving and parked vehicles at most, and how far away they are drawn. */
  moving: number;
  parked: number;
  reach: number;
  leftHand: boolean;
  /** Colours of the trains: upper and lower; none where no passenger trains run. */
  train: [number, number, number] | null;
  /** The yellow buses of the Swiss post. */
  postbus: boolean;
}

export class Roads {
  readonly group = new THREE.Group();
  private readonly mat = solidMaterial({ instanced: true });
  private readonly shadeMat = sharedMaterial({ vertexShader: SHADE_VERT, fragmentShader: SHADE_FRAG, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6 });
  private readonly shapes: THREE.InstancedMesh[];
  private readonly still: THREE.InstancedMesh[];
  private readonly shade: THREE.InstancedMesh;
  private readonly stillShade: THREE.InstancedMesh;
  private readonly tiles = new Map<string, { lines: Line[]; parked: Float32Array; bridges: THREE.Mesh | null }>();
  private readonly nodes = new Map<string, { line: Line; i: number }[]>();
  private movers: Mover[] = [];
  private readonly base = new THREE.Vector3(1e9, 0, 0);
  private readonly stillAt = new THREE.Vector3(1e9, 0, 0);
  private dirty = false;
  private stillAge = 0;
  /** Parked cars: mesh, place in it, place among the shadows (-1: none), x, z; how far they are seen, and from where they were last sized. */
  private readonly rows: number[] = [];
  private seen = 0;
  private readonly sizedAt = new THREE.Vector3(1e9, 0, 0);
  private think = 0;
  private first = true;
  private readonly rgb: [number, number, number] = [0, 0, 0];
  private readonly M = new THREE.Matrix4();
  private readonly E = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly Q = new THREE.Quaternion();
  private readonly P = new THREE.Vector3();
  private readonly S = new THREE.Vector3(1, 1, 1);
  private readonly bridgeMat = solidMaterial({ side: THREE.DoubleSide });

  constructor(private readonly terrain: Terrain, private readonly o: RoadOptions) {
    const geo = [car(), van(), bus(), wagon()], cap = [o.moving, Math.ceil(o.moving / 4), 12, 40];
    const make = (g: THREE.BufferGeometry, n: number) => {
      const c = new THREE.BufferGeometry();
      for (const a of ['position', 'normal', 'color']) c.setAttribute(a, g.attributes[a]);
      c.setIndex(g.index);
      c.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(n * 4).fill(1), 4).setUsage(THREE.DynamicDrawUsage));
      const m = new THREE.InstancedMesh(c, this.mat, n);
      m.count = 0;
      m.frustumCulled = false;
      this.group.add(m);
      return m;
    };
    this.shapes = geo.map((g, i) => make(g, Math.max(1, cap[i])));
    this.still = [make(geo[CAR], Math.max(1, o.parked)), make(geo[VAN], Math.max(1, Math.ceil(o.parked / 6)))];
    const quad = new THREE.PlaneGeometry(1, 1);
    quad.rotateX(-Math.PI / 2);
    const flat = (n: number) => { const m = new THREE.InstancedMesh(quad, this.shadeMat, n); m.count = 0; m.frustumCulled = false; m.renderOrder = 4; this.group.add(m); return m; };
    this.shade = flat(o.moving + 60);
    this.stillShade = flat(Math.max(1, o.parked));
  }

  // ------------------------------------------------------------------ the network

  add(key: string, r: RoadSet) {
    if (this.tiles.has(key)) return;
    const lines: Line[] = [];
    for (let l = 0; l + 1 < r.at.length; l++) {
      const a = r.at[l], n = r.at[l + 1] - a, kind = r.info[l * 2];
      if (n < 2) continue;
      const p = r.pts.slice(a * 2, (a + n) * 2), s = new Float32Array(n);
      for (let i = 1; i < n; i++) s[i] = s[i - 1] + Math.hypot(p[i * 2] - p[i * 2 - 2], p[i * 2 + 1] - p[i * 2 - 1]);
      const line: Line = { kind, flags: r.info[l * 2 + 1], n, p, s, tile: key, y0: 0, y1: 0, heightsAt: 0 };
      lines.push(line);
      if (kind !== 6) for (let i = 0; i < n; i++) this.link(line, i);
    }
    this.tiles.set(key, { lines, parked: r.parked, bridges: null });
    this.dirty = true;
  }

  private static node(x: number, z: number, rail: boolean) {
    return `${Math.round(x / 2.5)},${Math.round(z / 2.5)}${rail ? 'r' : ''}`;
  }
  private link(line: Line, i: number) {
    const k = Roads.node(line.p[i * 2], line.p[i * 2 + 1], line.kind === 7), q = this.nodes.get(k);
    if (q) q.push({ line, i }); else this.nodes.set(k, [{ line, i }]);
  }

  remove(key: string) {
    const t = this.tiles.get(key);
    if (!t) return;
    this.tiles.delete(key);
    for (const l of t.lines) for (let i = 0; i < l.n; i++) {
      const k = Roads.node(l.p[i * 2], l.p[i * 2 + 1], l.kind === 7), q = this.nodes.get(k)?.filter((e) => e.line !== l);
      if (q?.length) this.nodes.set(k, q); else this.nodes.delete(k);
    }
    if (t.bridges) { this.group.remove(t.bridges); t.bridges.geometry.dispose(); }
    for (const m of this.movers) if (m.line.tile === key) m.gone = true; else if (m.plan?.line.tile === key) m.plan = undefined;
    this.dirty = true;
  }

  /** Where the line lies: on the ground, or straight across for a bridge. */
  private height(l: Line, s: number, x: number, z: number) {
    if (!(l.flags & Way.Bridge)) return this.terrain.heightAt(x, z);
    const res = this.terrain.resolutionAt(l.p[0], l.p[1]);
    if (!l.heightsAt || res < l.heightsAt * 0.6) {
      l.heightsAt = res;
      l.y0 = this.terrain.heightAt(l.p[0], l.p[1]);
      l.y1 = this.terrain.heightAt(l.p[l.n * 2 - 2], l.p[l.n * 2 - 1]);
    }
    return Math.max(this.terrain.heightAt(x, z), l.y0 + ((l.y1 - l.y0) * s) / l.s[l.n - 1]);
  }

  private at(l: Line, s: number, out: { x: number; z: number; a: number }) {
    let i = 1;
    while (i < l.n - 1 && l.s[i] < s) i++;
    const t = clamp((s - l.s[i - 1]) / Math.max(1e-3, l.s[i] - l.s[i - 1]), 0, 1), ax = l.p[i * 2 - 2], az = l.p[i * 2 - 1], dx = l.p[i * 2] - ax, dz = l.p[i * 2 + 1] - az;
    out.x = ax + dx * t; out.z = az + dz * t; out.a = Math.atan2(dx, -dz);
  }

  // ------------------------------------------------------------------ movement

  private readonly q = { x: 0, z: 0, a: 0 };
  private readonly q2 = { x: 0, z: 0, a: 0 };

  /** Straight on, or a random turn, at the end of a line. */
  private next(m: Mover): Turn | null {
    const l = m.line, e = m.dir > 0 ? l.n - 1 : 0, x = l.p[e * 2], z = l.p[e * 2 + 1];
    this.at(l, m.dir > 0 ? l.s[l.n - 1] : 0, this.q);
    const a = this.q.a + (m.dir > 0 ? 0 : Math.PI), rail = l.kind === 7;
    let best: Turn | null = null, score = Infinity;
    for (const c of this.nodes.get(Roads.node(x, z, rail)) ?? []) {
      if (c.line === l) continue;
      for (const dir of [1, -1] as const) {
        if (dir > 0 ? c.i >= c.line.n - 1 : c.i <= 0) continue;
        if (dir < 0 && c.line.flags & Way.OneWay && !rail) continue;
        const j = c.i + dir, b = Math.atan2(c.line.p[j * 2] - c.line.p[c.i * 2], -(c.line.p[j * 2 + 1] - c.line.p[c.i * 2 + 1])), turn = Math.abs(wrapPi(b - a));
        if (turn > (rail ? 0.6 : 2.2)) continue;
        const w = turn + (rail ? 0 : Math.abs(c.line.kind - l.kind) * 0.35 + Math.random() * 1.1);
        if (w < score) { score = w; best = { line: c.line, dir, s: c.line.s[c.i], turn }; }
      }
    }
    return best;
  }

  private spawn(cam: THREE.Vector3, near: number) {
    const R = this.o.reach, pool: { l: Line; w: number }[] = [];
    let sum = 0;
    for (const t of this.tiles.values()) for (const l of t.lines) {
      if (l.kind === 7 || l.flags & Way.Tunnel || !Number.isFinite(ROOM[l.kind])) continue;
      const m = (l.n >> 1) * 2, d = Math.hypot(l.p[m] - cam.x, l.p[m + 1] - cam.z);
      if (d > R + l.s[l.n - 1] / 2) continue;
      const w = l.s[l.n - 1] / ROOM[l.kind];
      pool.push({ l, w }); sum += w;
    }
    const want = Math.min(this.o.moving, Math.round(sum)), have = this.movers.reduce((n, m) => n + (m.trail ? 0 : 1), 0);
    for (let k = have, tries = 0; k < want && tries < 60; tries++) {
      let r = Math.random() * sum, i = 0;
      while (i < pool.length - 1 && (r -= pool[i].w) > 0) i++;
      const l = pool[i]?.l;
      if (!l) break;
      const s = Math.random() * l.s[l.n - 1];
      this.at(l, s, this.q);
      const d = Math.hypot(this.q.x - cam.x, this.q.z - cam.z);
      if (d > R || d < near) continue;
      const u = Math.random(), shape = this.o.postbus && u < 0.025 && l.kind > 1 && l.kind < 6 ? BUS : u < 0.16 ? VAN : CAR;
      if (this.movers.filter((m) => m.shape === shape).length >= this.shapes[shape].instanceMatrix.count) continue;
      const dir = l.flags & Way.OneWay || Math.random() < 0.5 ? 1 : -1;
      if (this.movers.some((m) => m.line === l && Math.abs(m.s - s) < 14)) continue;
      this.movers.push({ line: l, dir, s, v: SPEED[l.kind] * 0.8, room: Infinity, at: [], off: [0, 0], hop: false, pace: 0.88 + 0.24 * Math.random(), shape, tint: shape === BUS ? [0.85, 0.58, 0.0] : shape === VAN && Math.random() < 0.6 ? [0.8, 0.8, 0.8] : PAINTS[(Math.random() * PAINTS.length) | 0], heading: this.q.a + (dir > 0 ? 0 : Math.PI), pitch: 0, trail: null, cars: 1, gone: false });
      k++;
    }
    // ---- trains: a few, on lines long enough
    if (!this.o.train || this.movers.filter((m) => m.trail).length >= 3) return;
    const rails: Line[] = [];
    for (const t of this.tiles.values()) for (const l of t.lines) if (l.kind === 7 && !(l.flags & Way.Tunnel) && l.s[l.n - 1] > 60) rails.push(l);
    for (let tries = 0; rails.length && tries < 8; tries++) {
      const l = rails[(Math.random() * rails.length) | 0];
      this.at(l, l.s[l.n - 1] / 2, this.q);
      const d = Math.hypot(this.q.x - cam.x, this.q.z - cam.z);
      if (d > R * 1.4 || d < near) continue;
      if (this.movers.some((m) => m.trail && Math.hypot(m.trail[0] - this.q.x, m.trail[2] - this.q.z) < 900)) continue;
      const m: Mover = { line: l, dir: Math.random() < 0.5 ? 1 : -1, s: l.s[l.n - 1] / 2, v: SPEED[7], pace: 0.8 + 0.3 * Math.random(), shape: WAGON, tint: this.o.train, heading: 0, pitch: 0, room: Infinity, at: [], off: [0, 0], hop: false, trail: [], cars: 3 + ((Math.random() * 3) | 0), gone: false };
      // it must have come from somewhere: run it forward until all of it is on the rails
      for (let k = 0; k < 90 && !m.gone && m.trail!.length < (m.cars * 18.6 + 6) * 2; k++) this.advance(m, 0.1);
      if (!m.gone && m.trail!.length >= m.cars * 18.6 * 2) this.movers.push(m);
      break;
    }
  }

  private advance(m: Mover, dt: number) {
    const l = m.line, rail = m.trail !== null, L = l.s[l.n - 1], end = m.dir > 0 ? L - m.s : m.s;
    // slow down for bends, for the turn at the next crossing and for the end of a road
    this.at(l, m.s, this.q);
    this.at(l, clamp(m.s + m.dir * (rail ? 45 : clamp(m.v * 1.4, 10, 32)), 0, L), this.q2);
    const bend = Math.abs(wrapPi(this.q2.a - this.q.a)), top = SPEED[l.kind] * m.pace, target = top * (1 - 0.72 * Math.min(1, bend / (rail ? 1.4 : 1.0)));
    if (rail) m.v = damp(m.v, target, target < m.v ? 1.6 : 0.5, dt);
    else {
      if (m.plan === undefined && end < 45) m.plan = this.next(m);
      const corner = m.plan === undefined ? top : m.plan ? top * (1 - 0.72 * Math.min(1, m.plan.turn)) : 1.6;
      const turning = Math.abs(wrapPi(this.q.a + (m.dir > 0 ? 0 : Math.PI) - m.heading)) > 0.9 ? 2.4 : Infinity;
      m.v = Math.max(0, m.v + clamp(Math.min(target, Math.sqrt(corner * corner + 4.4 * end), m.room, turning) - m.v, -6 * dt, 1.9 * dt));
    }
    let left = m.v * dt;
    for (let hop = 0; hop < 6 && left > 0; hop++) {
      const L = m.line.s[m.line.n - 1], room = m.dir > 0 ? L - m.s : m.s, go = Math.min(left, room);
      m.s += go * m.dir;
      left -= go;
      if (left <= 1e-4) break;
      const t = m.plan === undefined ? this.next(m) : m.plan;
      m.plan = undefined;
      m.hop = true;
      if (t) { m.line = t.line; m.dir = t.dir; m.s = t.s; continue; }
      // the end of the road: turn round
      if (rail || m.line.flags & Way.OneWay) m.gone = true; else m.dir = m.dir > 0 ? -1 : 1;
      break;
    }
    if (rail) {
      this.at(m.line, m.s, this.q);
      const t = m.trail!, d = t.length ? Math.hypot(t[0] - this.q.x, t[2] - this.q.z) : 9;
      if (d > 1.9) t.unshift(this.q.x, this.height(m.line, m.s, this.q.x, this.q.z), this.q.z, m.line.flags & Way.Tunnel ? 1 : 0);
      const keep = Math.ceil((m.cars * 18.6 + 8) / 1.9) * 4;
      if (t.length > keep) t.length = keep;
    }
  }

  /** How loud the traffic is at a point `over` metres above the ground, 0..1, and on which side of a listener whose right hand points to rx, rz. */
  noise(x: number, z: number, over: number, rx: number, rz: number, out: { level: number; pan: number }) {
    let sum = 0, side = 0;
    if (over < 400) for (const m of this.movers) {
      if (m.gone || m.line.flags & Way.Tunnel) continue;
      if (m.trail) { if (m.trail.length < 3) continue; this.q.x = m.trail[0]; this.q.z = m.trail[2]; } else this.at(m.line, m.s, this.q);
      const dx = this.q.x - x, dz = this.q.z - z, d2 = dx * dx + dz * dz + over * over;
      if (d2 > 360000) continue;
      const w = (m.trail ? 5 : m.shape === CAR ? 1 : 2) * (m.v / 14) ** 3 / (1 + d2 / 400);
      sum += w; side += (w * (dx * rx + dz * rz)) / (Math.sqrt(d2) + 2);
    }
    out.level = Math.min(1, Math.sqrt(sum));
    out.pan = sum ? side / sum : 0;
  }

  update(dt: number, cam: THREE.Vector3) {
    const R = this.o.reach;
    if ((this.think -= dt) <= 0 && this.tiles.size) {
      this.think = 0.7;
      this.movers = this.movers.filter((m) => {
        if (m.gone) return false;
        const x = m.trail ? m.trail[0] : m.line.p[0], z = m.trail ? m.trail[2] : m.line.p[1];
        this.at(m.line, m.s, this.q);
        return Math.min(Math.hypot(this.q.x - cam.x, this.q.z - cam.z), m.trail ? Math.hypot(x - cam.x, z - cam.z) : Infinity) < R * (m.trail ? 1.9 : 1.25);
      });
      this.spawn(cam, this.first ? 0 : Math.max(420, R * 0.6));
      if (this.movers.length > 8) this.first = false;
      this.bridge();
    }
    if (this.base.distanceTo(cam) > 3000) { this.base.set(Math.round(cam.x / 100) * 100, 0, Math.round(cam.z / 100) * 100); this.dirty = true; }
    for (const m of [...this.shapes, ...this.still, this.shade, this.stillShade]) m.position.copy(this.base);
    // ---- keep a distance on the same lane
    if (dt > 0) {
      const lane = new Map<Line, Mover[]>();
      for (const m of this.movers) if (!m.trail) { const q = lane.get(m.line); if (q) q.push(m); else lane.set(m.line, [m]); }
      for (const m of this.movers) if (!m.trail) {
        m.room = Infinity;
        const see = (n: Mover, gap: number) => { if (gap > 0 && gap < 60) m.room = Math.min(m.room, Math.max(0, n.v + (gap - 8 - m.v * 0.5) * 0.7)); };
        for (const n of lane.get(m.line)!) if (n !== m && n.dir === m.dir) see(n, (n.s - m.s) * m.dir);
        const p = m.plan;
        if (p) for (const n of lane.get(p.line) ?? []) if (n.dir === p.dir) see(n, (m.dir > 0 ? m.line.s[m.line.n - 1] - m.s : m.s) + (n.s - p.s) * p.dir);
      }
      for (const m of this.movers) if (!m.gone) this.advance(m, dt);
    }
    const n = [0, 0, 0, 0], side = this.o.leftHand ? -1 : 1;
    let shades = 0;
    const put = (shape: number, x: number, y: number, z: number, heading: number, pitch: number, tint: [number, number, number], sx = 1, w = 2.3, len = 5.1) => {
      const mesh = this.shapes[shape];
      if (n[shape] >= mesh.instanceMatrix.count) return;
      this.E.set(pitch, -heading, 0);
      this.Q.setFromEuler(this.E);
      this.M.compose(this.P.set(x - this.base.x, y, z - this.base.z), this.Q, this.S.set(1, sx, 1));
      mesh.setMatrixAt(n[shape], this.M);
      (mesh.geometry.attributes.aTint as THREE.InstancedBufferAttribute).setXYZW(n[shape]++, tint[0], tint[1], tint[2], 1);
      if (shades < this.shade.instanceMatrix.count && Math.hypot(x - cam.x, z - cam.z) < 450) {
        this.M.compose(this.P.set(x - this.base.x, y + 0.05, z - this.base.z), this.Q, this.S.set(w, 1, len));
        this.shade.setMatrixAt(shades++, this.M);
      }
    };
    for (const m of this.movers) {
      if (m.gone) continue;
      if (m.trail) { this.train(m, put); continue; }
      this.at(m.line, m.s, this.q);
      const a = this.q.a + (m.dir > 0 ? 0 : Math.PI);
      m.heading += clamp(wrapPi(a - m.heading) * (1 - Math.exp(-5 * Math.max(dt, 0.001))), -1.9 * dt, 1.9 * dt);
      if (m.line.flags & Way.Tunnel) continue;
      const lane = m.line.flags & Way.OneWay ? (m.line.kind < 2 ? 1.9 * side : 0) : HALF_WIDTH[m.line.kind] * 0.48 * side;
      let x = this.q.x + Math.cos(m.heading) * lane, z = this.q.z + Math.sin(m.heading) * lane;
      if (m.hop) { m.hop = false; if (m.at.length && Math.hypot(m.at[0] - x, m.at[1] - z) < 9) { m.off[0] = m.at[0] - x; m.off[1] = m.at[1] - z; } }
      const ease = Math.exp(-1.8 * dt);
      x += m.off[0] *= ease; z += m.off[1] *= ease;
      m.at[0] = x; m.at[1] = z;
      const fx = Math.sin(m.heading) * 2, fz = -Math.cos(m.heading) * 2;
      const y0 = this.height(m.line, m.s + m.dir * 2, x + fx, z + fz), y1 = this.height(m.line, m.s - m.dir * 2, x - fx, z - fz);
      m.pitch = damp(m.pitch, Math.atan2(y0 - y1, 4), 8, Math.max(dt, 0.001));
      put(m.shape, x, (y0 + y1) / 2 + 0.02, z, m.heading, m.pitch, m.tint, 1, m.shape === BUS ? 3.2 : 2.35, m.shape === BUS ? 13 : 5.2);
    }
    for (let k = 0; k < 4; k++) { const m = this.shapes[k]; m.count = n[k]; if (n[k]) { m.instanceMatrix.needsUpdate = true; m.geometry.attributes.aTint.needsUpdate = true; } }
    this.shade.count = shades;
    this.shade.instanceMatrix.needsUpdate = true;
    this.stillAge += dt;
    if (this.dirty || this.stillAt.distanceTo(cam) > STEP || this.stillAge > 5) { this.dirty = false; this.stillAge = 0; this.stillAt.copy(cam); this.parkAll(cam); this.sizedAt.x = 1e9; }
    if (this.sizedAt.distanceTo(cam) > 2) { this.sizedAt.copy(cam); this.size(cam); }
  }

  private train(m: Mover, put: (shape: number, x: number, y: number, z: number, h: number, p: number, t: [number, number, number], sx?: number, w?: number, len?: number) => void) {
    const t = m.trail!, at = (d: number) => {
      // walk back along the trail
      let i = 0, left = d;
      while (i + 7 < t.length) { const l = Math.hypot(t[i] - t[i + 4], t[i + 2] - t[i + 6]); if (left <= l) { const u = left / Math.max(l, 1e-3); return [t[i] + (t[i + 4] - t[i]) * u, t[i + 1] + (t[i + 5] - t[i + 1]) * u, t[i + 2] + (t[i + 6] - t[i + 2]) * u, t[i + 3]]; } left -= l; i += 4; }
      return null;
    };
    for (let k = 0; k < m.cars; k++) {
      const a = at(k * (17.6 + GAP) + 2.6), b = at(k * (17.6 + GAP) + 14.8);
      if (!a || !b || a[3] || b[3]) continue;
      const dx = a[0] - b[0], dz = a[2] - b[2], L = Math.hypot(dx, dz) || 1;
      put(WAGON, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + 0.15, (a[2] + b[2]) / 2, Math.atan2(dx, -dz), Math.atan2(a[1] - b[1], L), m.tint, 1, 3.4, 18);
    }
  }

  // ------------------------------------------------------------------ what stands still

  private parkAll(cam: THREE.Vector3) {
    const R = Math.min(1100, this.o.reach * 0.7), list: { x: number; z: number; a: number; d: number }[] = [];
    for (const t of this.tiles.values()) for (let i = 0; i < t.parked.length; i += 3) {
      const x = t.parked[i], z = t.parked[i + 1], d = Math.hypot(x - cam.x, z - cam.z);
      if (d < R) list.push({ x, z, a: t.parked[i + 2], d });
    }
    list.sort((p, q) => p.d - q.d);
    const n = [0, 0];
    let shades = 0, edge = R;
    this.rows.length = 0;
    for (const c of list) {
      if (n[0] >= this.still[0].instanceMatrix.count) { edge = c.d; break; }
      // not on lawns
      if (this.terrain.colorAt(c.x, c.z, this.rgb)) { const [r, g, b] = this.rgb; if (g > r * 1.05 && g > b * 1.18) continue; }
      const id = Math.abs(Math.round(c.x * 13.7 + c.z * 71.3)), k = id % 11 === 0 && n[1] < this.still[1].instanceMatrix.count ? 1 : 0, fx = Math.sin(c.a) * 1.9, fz = -Math.cos(c.a) * 1.9, sx = Math.cos(c.a) * 0.8, sz = Math.sin(c.a) * 0.8;
      const f = this.terrain.heightAt(c.x + fx, c.z + fz), b = this.terrain.heightAt(c.x - fx, c.z - fz), r = this.terrain.heightAt(c.x + sx, c.z + sz), l = this.terrain.heightAt(c.x - sx, c.z - sz);
      const pitch = Math.atan2(f - b, 3.8), roll = Math.atan2(r - l, 1.6);
      if (Math.abs(pitch) > 0.24 || Math.abs(roll) > 0.24) continue;
      this.E.set(pitch, -c.a, roll);
      this.Q.setFromEuler(this.E);
      const y = (f + b + r + l) / 4 + 0.02, p = PAINTS[(id >> 2) % PAINTS.length];
      this.M.compose(this.P.set(c.x - this.base.x, y, c.z - this.base.z), this.Q, this.S.set(1, 0.95 + ((id >> 5) % 5) * 0.045, 0.94 + ((id >> 3) % 4) * 0.045));
      this.still[k].setMatrixAt(n[k], this.M);
      this.rows.push(k, n[k], -1, c.x, c.z);
      (this.still[k].geometry.attributes.aTint as THREE.InstancedBufferAttribute).setXYZW(n[k]++, p[0], p[1], p[2], 1);
      if (c.d < 450 && shades < this.stillShade.instanceMatrix.count) { this.M.compose(this.P.set(c.x - this.base.x, y + 0.05, c.z - this.base.z), this.Q, this.S.set(2.35, 1, 5.2)); this.rows[this.rows.length - 3] = shades; this.stillShade.setMatrixAt(shades++, this.M); }
    }
    // none that could come into view before the next choice is left out
    this.seen = Math.max(60, edge - STEP);
    this.still.forEach((m, k) => { m.count = n[k]; m.geometry.attributes.aTint.needsUpdate = true; });
    this.stillShade.count = shades;
  }

  /** Cars at the edge of what is drawn grow with every metre one comes closer. */
  private size(cam: THREE.Vector3) {
    const r = this.rows, from = this.seen * 0.75;
    for (let i = 0; i < r.length; i += 5) {
      const k = 1 - smoothstep(from, this.seen, Math.hypot(r[i + 3] - cam.x, r[i + 4] - cam.z));
      const a = this.still[r[i]].instanceMatrix.array as Float32Array, o = r[i + 1] * 16, was = Math.hypot(a[o], a[o + 1], a[o + 2]) || 1e-4;
      const f = Math.max(1e-3, k) / was;
      if (Math.abs(f - 1) < 1e-3) continue;
      for (const q of [0, 1, 2, 4, 5, 6, 8, 9, 10]) a[o + q] *= f;
      if (r[i + 2] >= 0) { const b = this.stillShade.instanceMatrix.array as Float32Array, u = r[i + 2] * 16; for (const q of [0, 1, 2, 8, 9, 10]) b[u + q] *= f; }
    }
    for (const m of [...this.still, this.stillShade]) m.instanceMatrix.needsUpdate = true;
  }

  /** Decks for road and railway bridges, once the ground at their ends is known well enough. */
  private bridge() {
    for (const t of this.tiles.values()) {
      if (t.bridges) continue;
      const list = t.lines.filter((l) => l.flags & Way.Bridge && l.s[l.n - 1] > 9 && l.kind !== 6);
      if (!list.length) continue;
      if (this.terrain.resolutionAt(list[0].p[0], list[0].p[1]) > 4) continue;
      const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [], ox = list[0].p[0], oz = list[0].p[1];
      const quad = (q: number[][], n: number[], c: number) => { const o = pos.length / 3; for (const p of q) { pos.push(p[0] - ox, p[1], p[2] - oz); nor.push(...n); col.push(c, c, c * 0.97, 20); } idx.push(o, o + 1, o + 2, o, o + 2, o + 3); };
      for (const l of list) {
        const w = HALF_WIDTH[l.kind] + 0.5, L = l.s[l.n - 1];
        this.height(l, 0, l.p[0], l.p[1]);
        for (let i = 0; i + 1 < l.n; i++) {
          const ax = l.p[i * 2], az = l.p[i * 2 + 1], bx = l.p[i * 2 + 2], bz = l.p[i * 2 + 3], d = l.s[i + 1] - l.s[i];
          if (d < 0.2) continue;
          const nx = (-(bz - az) / d) * w, nz = ((bx - ax) / d) * w, ya = l.y0 + ((l.y1 - l.y0) * l.s[i]) / L - 0.03, yb = l.y0 + ((l.y1 - l.y0) * l.s[i + 1]) / L - 0.03;
          quad([[ax - nx, ya, az - nz], [ax + nx, ya, az + nz], [bx + nx, yb, bz + nz], [bx - nx, yb, bz - nz]], [0, 1, 0], l.kind === 7 ? 62 : 58);
          quad([[ax - nx, ya - 1, az - nz], [ax + nx, ya - 1, az + nz], [bx + nx, yb - 1, bz + nz], [bx - nx, yb - 1, bz - nz]], [0, -1, 0], 92);
          for (const s of [1, -1]) quad([[ax + nx * s, ya - 1, az + nz * s], [ax + nx * s, ya + 0.75, az + nz * s], [bx + nx * s, yb + 0.75, bz + nz * s], [bx + nx * s, yb - 1, bz + nz * s]], [(nx / w) * s, 0, (nz / w) * s], 112);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
      g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(col), 4, true));
      g.setIndex(idx);
      g.computeBoundingSphere();
      t.bridges = new THREE.Mesh(g, this.bridgeMat);
      t.bridges.position.set(ox, 0, oz);
      this.group.add(t.bridges);
    }
  }

  get count() {
    return { moving: this.movers.length, trains: this.movers.filter((m) => m.trail).length, parked: this.still[0].count + this.still[1].count };
  }

  dispose() {
    for (const t of this.tiles.values()) t.bridges?.geometry.dispose();
    for (const m of [...this.shapes, ...this.still, this.shade, this.stillShade]) { m.geometry.dispose(); m.dispose(); }
    this.mat.dispose();
    this.shadeMat.dispose();
    this.bridgeMat.dispose();
    this.group.removeFromParent();
  }
}
