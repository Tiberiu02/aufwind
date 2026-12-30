/**
 * A course of rings close along the mountain. The way is searched on the real elevation data: a
 * glide that follows the slope around its spurs, with room for trees, that still leaves enough
 * height for the landing field. While flying, the rings further ahead rise and sink with the
 * glider's own height, so the course can always be flown.
 */
import * as THREE from 'three';
import { DEG, clamp, damp, wrapPi } from '../core/math';
import { sharedMaterial } from '../render/shared';
import { ringCount, soaring } from './challenges';
import type { Session } from './session';
import type { World } from './world';

const RADIUS = 12, STEP = 40, APART = 3; // steps from ring to ring

export interface Ring {
  x: number;
  y: number;
  z: number;
  /** Direction of flight. */
  heading: number;
  slope: number;
  /** Height the plan gave it, and what it stands on. */
  plan: number;
  ground: number;
  state: 'ahead' | 'hit' | 'missed';
}

interface Grid { n: number; cell: number; ox: number; oz: number; h: Float32Array }

export function gridHeight(g: Grid, x: number, z: number) {
  const u = clamp((x - g.ox) / g.cell, 0, g.n - 1.001), v = clamp((z - g.oz) / g.cell, 0, g.n - 1.001), i = u | 0, j = v | 0, a = u - i, b = v - j, o = j * g.n + i;
  return (g.h[o] * (1 - a) + g.h[o + 1] * a) * (1 - b) + (g.h[o + g.n] * (1 - a) + g.h[o + g.n + 1] * a) * b;
}

export interface CourseSetup {
  grid: Grid;
  launch: { x: number; z: number };
  /** Direction of take-off, radians. */
  heading: number;
  landing: { x: number; z: number };
  /** Height of the landing field, which may lie outside the grid. */
  floor?: number;
  /** Rising air at a point, for courses in ridge lift; null for a glide down. */
  lift: ((x: number, y: number, z: number) => number) | null;
  count: number;
}

interface State { x: number; y: number; z: number; a: number; da: number; cost: number; from: State | null }

/** Finds the way. Returns fewer rings where the mountain ends early. */
export function layRings(c: CourseSetup): Omit<Ring, 'state'>[] {
  const way = search(c, 0);
  if (c.lift || way.length > c.count / 2) return way;
  // A launch on a gentle shoulder: glide along low until the ground falls away.
  const later = search(c, 14);
  return later.length > way.length ? later : way;
}

/** `calm` steps at the start may pass closer to the ground, and carry no rings while they do. */
function search(c: CourseSetup, calm: number): Omit<Ring, 'state'>[] {
  const { grid, launch: L, landing: T, lift } = c, H = (x: number, z: number) => gridHeight(grid, x, z);
  const glide = lift ? 1e9 : 8, best = lift ? 34 : 58;
  let low = lift ? 14 : 44, side = lift ? 22 : 34;
  const h0 = H(L.x, L.z), first = lift ? 90 : 170, hT = c.floor ?? H(T.x, T.z);
  let beam: State[] = [{ x: L.x + Math.sin(c.heading) * first, z: L.z - Math.cos(c.heading) * first, y: h0 + (lift ? 14 : 8) - first / 7.5, a: c.heading, da: 0, cost: 0, from: null }];
  /** Distance to the ground below or beside a point. */
  const room = (x: number, y: number, z: number, a: number) => {
    const v = y - H(x, z);
    if (v < low) return -1;
    let r = v;
    for (const d of [30, 60, 100, 150]) { if (d >= r) break; for (const k of [-1.57, 1.57, -0.6, 0.6, 0]) if (H(x + Math.sin(a + k) * d, z - Math.cos(a + k) * d) > y - 12) r = Math.min(r, d); }
    return r < side ? -1 : r;
  };
  const steps = c.count * APART + calm;
  let done = beam, reached = 0;
  for (let s = 1; s <= steps; s++) {
    if (calm) { const f = Math.min(1, 0.12 + s / calm); low = 44 * f; side = 34 * f; }
    const next = new Map<string, State>();
    for (const q of beam) for (let k = -4; k <= 4; k++) {
      const da = k * (lift ? 0.14 : 0.075), a = wrapPi(q.a + da), x = q.x + Math.sin(a) * STEP, z = q.z - Math.cos(a) * STEP;
      let y = q.y - STEP / glide - Math.abs(da) * 2.2;
      let cost = q.cost + 5 * (da - q.da) ** 2 + 1.2 * da * da;
      if (lift) {
        const up = lift(x, y, z);
        y = clamp(y + (up - 1.15) * 1.2, h0 + 4, h0 + 60);
        cost += Math.max(0, 2.1 - up) * 2.6;
      } else {
        const left = Math.hypot(T.x - x, T.z - z);
        if (y - hT < left / 7 + 60) continue; // the field must stay in reach
      }
      const r = room(x, y, z, a);
      if (r < 0) continue;
      cost += Math.min(3, ((r - best) / 45) ** 2);
      // no circles on the spot: come back to a place only much later
      let p: State | null = q, n = 0;
      while (p && n < 60) { if (n > 5 && !lift && Math.hypot(p.x - x, p.z - z) < 130) cost += 0.5; p = p.from; n++; }
      const key = `${Math.round(x / 50)},${Math.round(z / 50)},${Math.round(a * 2.2)}`, o = next.get(key);
      if (!o || cost < o.cost) next.set(key, { x, y, z, a, da, cost, from: q });
    }
    if (!next.size) break;
    beam = [...next.values()].sort((p, q) => p.cost - q.cost).slice(0, 260);
    done = beam;
    reached = s;
  }
  const way: State[] = [];
  for (let q: State | null = done[0]; q; q = q.from) way.unshift(q);
  const rings: Omit<Ring, 'state'>[] = [];
  let start = APART;
  if (calm) while (start < reached && way[start].y - H(way[start].x, way[start].z) < 34) start++;
  for (let i = start; i <= reached && rings.length < c.count; i += APART) {
    const q = way[i], p = way[i - 1], n = way[Math.min(reached, i + 1)];
    rings.push({ x: q.x, y: q.y, z: q.z, plan: q.y, ground: H(q.x, q.z), heading: Math.atan2(n.x - p.x, -(n.z - p.z)), slope: Math.atan2(n.y - p.y, Math.hypot(n.x - p.x, n.z - p.z)) });
  }
  return rings;
}

const VERT = /* glsl */ `
in vec3 position;
in vec3 normal;
uniform mat4 modelMatrix;
uniform vec4 uLook; // size, thickness, fade, time since it was flown through
out vec3 vN;
out vec3 vV;
out float vNear;
out vec3 vExt;
out vec3 vIns;
void main() {
  vec3 mid = normalize(vec3(position.xy, 0.0)) * ${RADIUS.toFixed(1)} * uLook.x; // middle of the tube
  vec3 at = (modelMatrix * vec4(mid, 1.0)).xyz - uCam;
  // never thinner than about a pixel and a half
  float thick = max(0.30, length(at) * 0.0017) * uLook.y;
  vN = normalize(mat3(modelMatrix) * normal);
  vec3 rel = at + vN * thick;
  vV = normalize(rel);
  vNear = smoothstep(7.0, 24.0, length(rel)); // out of the way when the camera follows through
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;
const FRAG = /* glsl */ `
in vec3 vN;
in vec3 vV;
in float vNear;
in vec3 vExt;
in vec3 vIns;
uniform vec3 uTone;
uniform vec4 uLook;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vN);
  float rim = pow(1.0 - abs(dot(n, vV)), 2.0), lit = 0.55 + 0.45 * max(dot(n, uSunDir), 0.0);
  float day = dot(uSunLight + uAmbient, vec3(0.33));
  vec3 c = uTone * (lit + 0.5 * rim) * (0.35 + 0.85 * day);
  fragColor = vec4(finish(c * mix(vec3(1.0), vExt, 0.7) + vIns * 0.7), uLook.z * vNear);
}
`;

const NEXT = new THREE.Color(1.5, 0.82, 0.06), LATER = new THREE.Color(0.95, 1.0, 1.05), HIT = new THREE.Color(0.25, 1.25, 0.35), MISSED = new THREE.Color(0.9, 0.16, 0.08);

export class RingCourse {
  rings: Ring[] = [];
  index = 0;
  hits = 0;
  chain = 0;
  ready = false;
  failed = false;
  readonly group = new THREE.Group();
  private readonly geo = new THREE.TorusGeometry(RADIUS, 1, 10, 72);
  private readonly meshes: { mesh: THREE.Mesh; mat: THREE.RawShaderMaterial; age: number }[] = [];
  private before = -1;
  private shift = 0;
  private disposed = false;

  constructor(private readonly world: World) {
    void this.plan().catch(() => { this.failed = true; });
  }

  private async plan() {
    const { world } = this, { geo, launch: L, landing: T, site } = world, soar = soaring(site), z = Math.min(site.elevationMax, soar ? 14 : 12), n = 480;
    const hd = site.launch.heading * DEG, mid = { x: L.x + (soar ? 0 : Math.sin(hd) * 1000) , z: L.z - (soar ? 0 : Math.cos(hd) * 1000) };
    const cell = geo.tileSize(z) / 512, c = geo.tileAt(z, mid.x, mid.z), x0 = Math.round(c.x * 512) - n / 2, y0 = Math.round(c.y * 512) - n / 2;
    const h = await world.terrain.requestGrid(z, x0, y0, n, n), o = geo.tileOrigin(z, 0, 0);
    if (this.disposed) return;
    const grid: Grid = { n, cell, ox: o.x + (x0 + 0.5) * cell, oz: o.z + (y0 + 0.5) * cell, h }, w = new Float64Array(3);
    const lift = soar ? (x: number, y: number, zz: number) => world.weather.windAt(x, y, zz, w, false)[1] : null;
    this.rings = layRings({ grid, launch: L, heading: hd, landing: T, floor: site.landing.altitude, lift, count: ringCount(site) }).map((r) => ({ ...r, state: 'ahead' as const }));
    for (const r of this.rings) {
      const mat = sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: true, uniforms: { uTone: { value: LATER.clone() }, uLook: { value: new THREE.Vector4(1, 1, 1, 0) } } });
      const mesh = new THREE.Mesh(this.geo, mat);
      mesh.position.set(r.x, r.y, r.z);
      mesh.rotation.set(r.slope, -r.heading, 0, 'YXZ');
      mesh.frustumCulled = false;
      mesh.renderOrder = 13;
      this.group.add(mesh);
      this.meshes.push({ mesh, mat, age: 0 });
    }
    this.ready = true;
  }

  get next(): Ring | null {
    return this.rings[this.index] ?? null;
  }
  get finished() {
    return this.ready && this.index >= this.rings.length;
  }
  get left() {
    return this.rings.length - this.index;
  }

  /** Returns what happened at a ring just now. */
  update(dt: number, s: Session): 'hit' | 'missed' | null {
    let out: 'hit' | 'missed' | null = null;
    const g = s.g, r = this.next, px = g.pos[0], py = g.pos[1] + 1.5, pz = g.pos[2];
    if (r && s.phase === 'fly') {
      const cs = Math.cos(r.slope), nx = Math.sin(r.heading) * cs, ny = Math.sin(r.slope), nz = -Math.cos(r.heading) * cs;
      const dx = px - r.x, dy = py - r.y, dz = pz - r.z, along = dx * nx + dy * ny + dz * nz, off = Math.sqrt(Math.max(0, dx * dx + dy * dy + dz * dz - along * along));
      if (along >= 0 && this.before < 0 && off < RADIUS + 2) out = 'hit';
      else if (along > 12 || (along > 0 && off > 90)) out = 'missed';
      this.before = along;
      if (out) {
        r.state = out;
        if (out === 'hit') { this.hits++; this.chain++; } else this.chain = 0;
        this.index++;
        this.before = -1;
      }
    }
    const n = this.next;
    // The course goes along with the height the glider really has: more in good air, less in bad.
    if (n && s.phase === 'fly') this.shift = clamp(py - n.plan - Math.hypot(n.x - px, n.z - pz) / (soaring(this.world.site) ? 60 : 9), -90, 400);
    this.rings.forEach((q, i) => {
      const m = this.meshes[i], ahead = i - this.index, far = Math.hypot(q.x - px, q.z - pz);
      if (q.state === 'ahead' && far > (ahead ? 60 : 105)) {
        const want = Math.max(q.ground + (soaring(this.world.site) ? 16 : 40), q.plan + this.shift);
        q.y = damp(q.y, want, ahead ? 0.9 : 0.35, dt);
        m.mesh.position.y = q.y;
      }
      const look = m.mat.uniforms.uLook.value as THREE.Vector4, tone = m.mat.uniforms.uTone.value as THREE.Color;
      if (q.state === 'ahead') {
        m.mesh.visible = ahead < 7;
        tone.lerp(ahead === 0 ? NEXT : LATER, 1 - Math.exp(-6 * dt));
        look.set(1, ahead === 0 ? 1.5 : 1, ahead === 0 ? 1 : 0.92 - ahead * 0.1, 0);
      } else {
        m.age += dt;
        m.mesh.visible = m.age < 1.4;
        tone.copy(q.state === 'hit' ? HIT : MISSED);
        look.set(1 + (q.state === 'hit' ? m.age * 0.5 : 0), 1.5, Math.max(0, 1 - m.age / 1.3), m.age);
      }
    });
    return out;
  }

  dispose() {
    this.disposed = true;
    this.geo.dispose();
    for (const m of this.meshes) m.mat.dispose();
  }
}
