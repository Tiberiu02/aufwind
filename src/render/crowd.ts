/** Life at launch and landing: pilots beside their laid-out wings, and people who watch. */
import * as THREE from 'three';
import { DEG, clamp, noise3, rng } from '../core/math';
import type { World } from '../game/world';
import { solidMaterial } from './objects';
import { ball, box, ellipsoid, limb, lin, merge, mesh, union, type Sdf, type V3 } from './sdf';

interface Clothes { jacket: string; trousers: string; head: string; helmet: boolean }

/** A person about 1.78 m tall, facing -z. pose 0: arms down, 1: hands on the hips, 2: shading the eyes, 3: harness on the back, 4: arms up. */
function person(pose: 0 | 1 | 2 | 3 | 4, c: Clothes): THREE.BufferGeometry {
  const L: Sdf[] = [], arm = (s: number, elbow: V3, hand: V3) => L.push(limb([s * 0.2, 1.4, 0], elbow, 0.06, 0.05), limb(elbow, hand, 0.048, 0.036), ball(hand, 0.045));
  const down = (s: number) => arm(s, [s * 0.27, 1.13, 0.03], [s * 0.26, 0.87, -0.05]);
  if (pose === 1) { arm(-1, [-0.42, 1.16, 0.07], [-0.19, 1.0, -0.06]); arm(1, [0.42, 1.16, 0.07], [0.19, 1.0, -0.06]); }
  else if (pose === 2) { down(-1); arm(1, [0.36, 1.38, -0.2], [0.09, 1.71, -0.16]); }
  else if (pose === 4) { arm(-1, [-0.38, 1.58, 0], [-0.31, 1.86, -0.04]); arm(1, [0.36, 1.6, -0.02], [0.27, 1.88, -0.06]); }
  else { down(-1); down(1); }
  const body = union(0.05,
    limb([-0.09, 0.95, 0], [-0.13, 0.1, 0.02], 0.095, 0.058), limb([0.09, 0.95, 0], [0.14, 0.1, -0.01], 0.095, 0.058),
    ellipsoid([-0.13, 0.055, -0.05], [0.055, 0.06, 0.14]), ellipsoid([0.14, 0.055, -0.08], [0.055, 0.06, 0.14]),
    ellipsoid([0, 1.0, 0], [0.17, 0.16, 0.13]), ellipsoid([0, 1.22, 0], [0.19, 0.27, 0.125]), ellipsoid([0, 1.41, 0.01], [0.215, 0.075, 0.095]), ...L);
  const head = union(0.03, limb([0, 1.45, 0.01], [0, 1.58, 0], 0.06, 0.055), ellipsoid([0, 1.665, -0.01], c.helmet ? [0.125, 0.14, 0.145] : [0.088, 0.118, 0.103]));
  const f = pose === 3 ? union(0.02, body, head, box([0, 1.17, 0.27], [0.21, 0.36, 0.17], 0.1)) : union(0.02, body, head);
  const jacket = lin(c.jacket), trousers = lin(c.trousers), top = lin(c.head), skin = lin('#c98f6e'), dark = lin('#23252a');
  return mesh(f, [-0.55, -0.02, -0.4], [0.55, pose === 4 ? 1.98 : 1.86, 0.56], 0.045, (x, y, z) => {
    const reach = Math.min(L[0](x, y, z), L[1](x, y, z), L[3](x, y, z), L[4](x, y, z)), hand = Math.min(L[2](x, y, z), L[5](x, y, z)) < 0.012;
    const face = z < -0.045 && y < 1.7 && Math.abs(x) < 0.075, skull = y > 1.53 && Math.abs(x) < 0.16 && head(x, y, z) < reach;
    const p: V3 = y < 0.13 ? dark : hand ? skin : skull ? (face ? skin : top) : y > 1.4 && Math.abs(x) < 0.07 && z < 0.05 && head(x, y, z) < 0.02 && y > 1.47 ? skin : pose === 3 && z > 0.11 ? dark : y < 0.98 && Math.abs(x) < 0.235 ? trousers : jacket;
    return [p[0], p[1], p[2], c.helmet && p === top ? 0.4 : 0.04];
  });
}

/** A wing laid out for take-off: a crescent on the grass, its lines leading to the harness in front (-z). */
function laidOut(): THREE.BufferGeometry {
  const N = 30, rows = [0, 0.05, 0.2, 0.5, 0.8, 1], pos: number[] = [], col: number[] = [], idx: number[] = [];
  const at = (s: number, c: number): V3 => {
    const chord = 2.75 * Math.sqrt(Math.max(0.03, 1 - 0.92 * Math.abs(s) ** 2.5)), x = s * 5.1, z = 5.6 + (c - 0.5) * chord - 1.5 * s * s;
    const puff = 0.16 * Math.sin(Math.PI * clamp(c * 1.15, 0, 1)) + 0.10 * (noise3(x * 1.3, c * 3, 4.2) + 0.6 * noise3(x * 3.1, c * 5, 1.1)) + (c < 0.06 ? 0.12 : 0);
    return [x + 0.12 * noise3(x * 0.9, c * 2, 8), 0.07 + Math.max(0, puff), z + 0.12 * noise3(x * 1.1, c * 2, 2)];
  };
  for (let i = 0; i <= N; i++) for (const c of rows) {
    const s = (i / N) * 2 - 1, a = Math.abs(s);
    pos.push(...at(s, c));
    // the underside is up: a dark nose, pale panels and coloured tips; folds are darker
    const fold = 0.86 + 0.24 * noise3(s * 7, c * 4, 3), v = (c < 0.08 ? 0.07 : a > 0.6 && a < 0.7 ? 0.1 : 0.62) * fold;
    col.push(v * 255, v * 255, v * 255, 0.05 * 255);
  }
  const M = rows.length;
  for (let i = 0; i < N; i++) for (let j = 0; j + 1 < M; j++) { const a = i * M + j; idx.push(a, a + M, a + 1, a + 1, a + M, a + M + 1); }
  const wing = new THREE.BufferGeometry();
  wing.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  wing.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(col), 4, true));
  wing.setIndex(idx);
  wing.computeVertexNormals();
  const lp: number[] = [], ln: number[] = [], lc: number[] = [], li: number[] = [];
  for (const s of [-0.85, -0.6, -0.36, -0.14, 0.14, 0.36, 0.6, 0.85]) {
    const a = at(s, 0.15), b: V3 = [Math.sign(s) * 0.25, 0.12, 0.35], o = lp.length / 3, w = 0.014;
    lp.push(a[0] - w, a[1], a[2], a[0] + w, a[1], a[2], b[0] - w, b[1], b[2], b[0] + w, b[1], b[2]);
    for (let k = 0; k < 4; k++) { ln.push(0, 1, 0); lc.push(40, 34, 32, 5); }
    li.push(o, o + 2, o + 1, o + 1, o + 2, o + 3);
  }
  const lines = new THREE.BufferGeometry();
  lines.setAttribute('position', new THREE.BufferAttribute(new Float32Array(lp), 3));
  lines.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(ln), 3));
  lines.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(lc), 4, true));
  lines.setIndex(li);
  return merge([wing, lines]);
}

const WINGS = ['#c2443c', '#4a7aa8', '#e9e8e2', '#6b9668', '#d9974a', '#836a96', '#5a9698'];
const PEOPLE: [0 | 1 | 2 | 3, Clothes][] = [
  [3, { jacket: '#44668c', trousers: '#2a2c31', head: '#f2f2f0', helmet: true }],
  [3, { jacket: '#a8483a', trousers: '#4a4e55', head: '#26282c', helmet: true }],
  [1, { jacket: '#cfa84a', trousers: '#5a5346', head: '#5a3b22', helmet: false }],
  [2, { jacket: '#5d7a62', trousers: '#39435a', head: '#2a1d14', helmet: false }],
  [0, { jacket: '#86667f', trousers: '#6a6e75', head: '#a77b3e', helmet: false }],
];
const WING = PEOPLE.length;
/** From this one on they are onlookers: they turn after you, and have a second shape with their arms up. */
const ONLOOKER = 2;
let models: { people: THREE.BufferGeometry[]; wing: THREE.BufferGeometry } | null = null;

interface Spot { x: number; z: number; heading: number; kind: number; lift: number; turning?: boolean }

export class Crowd {
  readonly group = new THREE.Group();
  private meshes: THREE.InstancedMesh[] = [];
  private readonly casters: (() => void)[] = [];
  private readonly spots: Spot[] = [];
  private readonly found = [false, false];
  /** When to look around for places again, s. */
  timer = 0;
  private time = 0;
  private joy = 0;
  private readonly e = new THREE.Euler();
  /** Where friends of the player lay out their wings: nobody else stands there. */
  taken: { x: number; z: number }[] = [];

  constructor(private readonly world: World) {}

  /** It takes a while to model the people, so that happens only when the ground they will stand on is on its way. */
  private gather() {
    const { world } = this;
    models ??= { people: [...PEOPLE.map(([p, c]) => person(p, c)), ...PEOPLE.slice(ONLOOKER).map(([, c]) => person(4, c))], wing: laidOut() };
    const mat = solidMaterial({ instanced: true, side: THREE.DoubleSide }), R = rng(world.site.id.length * 77 + 5), white = lin('#ffffff');
    this.meshes = [...models.people.slice(0, WING), models.wing, ...models.people.slice(WING)].map((g, i) => {
      const own = g.clone(), n = 8, t = new Float32Array(n * 4);
      for (let k = 0; k < n; k++) { const v = 0.75 + 0.45 * R(), c = i !== WING ? white.map((x) => x * v) : lin(WINGS[(k * 3 + Math.floor(R() * 2)) % WINGS.length]); t.set([...c, 1], k * 4); }
      own.setAttribute('aTint', new THREE.InstancedBufferAttribute(t, 4));
      const m = new THREE.InstancedMesh(own, mat, n);
      m.count = 0; m.frustumCulled = false;
      this.group.add(m);
      if (i !== WING) this.casters.push(world.shadows.cast(m));
      return m;
    });
  }

  /** Is this a place to stand, or for a wing to lie: open, not too steep and even? */
  private free(x: number, z: number, wide: number) {
    const { world: w } = this, y = w.heightAt(x, z), n = w.terrain.normalAt(x, z, Math.max(1.5, wide));
    if (n.y < 0.8 || w.isWater(x, z)) return false;
    for (let k = 0; k < (wide > 2 ? 8 : 1); k++) {
      const a = k * 0.785, px = x + Math.cos(a) * wide, pz = z + Math.sin(a) * wide, h = w.heightAt(px, pz), flat = y - (n.x * (px - x) + n.z * (pz - z)) / n.y;
      if (wide > 2 && Math.abs(h - flat) > 0.4) return false;
      if (w.obstacle(px, h + 1.4, pz, 0.8)) return false;
    }
    return true;
  }

  private apart(x: number, z: number) {
    return this.spots.every((s) => Math.hypot(s.x - x, s.z - z) > 1.5);
  }

  /** How far the ground swells through a flat cloth lying here. */
  private bulge(x: number, z: number, heading: number) {
    const { world: w } = this, y = w.heightAt(x, z), n = w.terrain.normalAt(x, z, 4), f = Math.sin(heading), g = -Math.cos(heading);
    let top = 0;
    for (let s = -5; s <= 5; s += 1.25) for (const b of [-1.6, -0.6, 0.4, 1.4]) {
      const back = b - 1.5 * (s / 5.1) ** 2, dx = -g * s - f * back, dz = f * s - g * back;
      top = Math.max(top, w.heightAt(x + dx, z + dz) - (y - (n.x * dx + n.z * dz) / n.y));
    }
    return top;
  }

  /** Would somebody stand right in front of a camera at this place? */
  before(p: { x: number; y: number; z: number }, r: number) {
    return this.spots.some((s) => Math.hypot(s.x - p.x, s.z - p.z) < r && p.y < this.world.heightAt(s.x, s.z) + 4);
  }

  /** Does a wing lie here? Nothing grows through it. */
  covers(x: number, z: number) {
    // where the player's own lies at first
    const L = this.world.launch, h = this.world.site.launch.heading * DEG, u = x - L.x, v = z - L.z, across = u * Math.cos(h) + v * Math.sin(h), behind = v * Math.cos(h) - u * Math.sin(h);
    if (Math.abs(across) < 5.6 && Math.abs(behind - 6.6 + 1.6 * (across / 5) ** 2) < 1.9) return true;
    for (const s of this.spots) {
      if (s.kind !== WING) continue;
      const dx = x - s.x, dz = z - s.z, f = Math.sin(s.heading), g = -Math.cos(s.heading), side = dx * -g + dz * f, back = -(dx * f + dz * g);
      if (Math.abs(side) < 5.3 && Math.abs(back - 5.6 + 1.5 * (side / 5.1) ** 2) < 1.5) return true;
    }
    return false;
  }

  private settle(at: 0 | 1) {
    const { world: w } = this, L = w.launch, T = w.landing, hd = w.site.launch.heading * DEG, R = rng(Math.round(L.x * 5 + T.z * 3) >>> 0), put = (x: number, z: number, heading: number, kind: number, lift = 0) => this.spots.push({ x, z, heading, kind, lift });
    if (at === 0) {
      const fx = Math.sin(hd), fz = -Math.cos(hd), taken: { x: number; z: number }[] = [];
      let wings = 0;
      for (const [side, along] of [[-17, 14], [22, 15], [20, -6], [-20, -9], [-32, 5], [36, 3], [24, -22], [-25, -24], [-47, -8]]) {
        if (wings >= 4) break;
        const s = side + (R() - 0.5) * 3, a = along + (R() - 0.5) * 5, x = L.x + fx * a - fz * s, z = L.z + fz * a + fx * s, turn = hd + (R() - 0.5) * 0.25;
        // the middle of the cloth lies behind the harness
        const cx = x - Math.sin(turn) * 5, cz = z + Math.cos(turn) * 5;
        if (taken.some((q) => Math.hypot(q.x - cx, q.z - cz) < 13) || !this.free(cx, cz, 4.4) || !this.free(x, z, 1)) continue;
        const lift = this.bulge(cx, cz, turn);
        if (lift > 0.3) continue;
        taken.push({ x: cx, z: cz });
        put(x, z, turn, WING, lift);
        // the pilot waits in front of it, or sorts lines, looking back at the cloth
        put(x + fx * 0.35, z + fz * 0.35, turn + (R() < 0.45 ? Math.PI : 0) + (R() - 0.5) * 0.9, wings % 2);
        wings++;
      }
      const s = R() < 0.5 ? 1 : -1;
      for (let i = 0, k = 2; i < 9 && k < 5; i++) { const o = s * (8.5 + R() * 2.5), a = 9 - R() * 8, x = L.x + fx * a - fz * o, z = L.z + fz * a + fx * o; if (this.free(x, z, 1) && this.apart(x, z)) put(x, z, hd - s * 0.5 + (R() - 0.5) * 0.9, k++); }
    } else {
      const a0 = R() * 6.28;
      for (let i = 0, k = 1; i < 14 && k < 5; i++) { const a = a0 + i * 0.09, d = 30 + R() * 4 + Math.floor(i / 5) * 7, x = T.x + Math.sin(a) * d, z = T.z - Math.cos(a) * d; if (this.free(x, z, 1) && this.apart(x, z)) put(x, z, Math.atan2(T.x - x, -(T.z - z)) + (R() - 0.5) * 1.3, k++); }
    }
  }

  /** How many onlookers stand within `reach` of a point. */
  near(x: number, z: number, reach: number) {
    return this.group.visible ? this.spots.filter((s) => s.kind >= ONLOOKER && s.kind !== WING && Math.hypot(s.x - x, s.z - z) < reach).length : 0;
  }

  /** Arms up and a few hops. */
  cheer() { this.joy = 5; }

  update(dt: number, cam: THREE.Vector3, show: boolean, pilot: { x: number; z: number }) {
    this.time += dt;
    this.joy = Math.max(0, this.joy - dt);
    if (this.group.visible !== show) { this.group.visible = show; this.timer = 0; if (!show) { for (const m of this.meshes) m.count = 0; for (const c of this.casters) c(); this.world.shadows.touch(); } }
    this.timer -= dt;
    if (!show) return;
    if (!this.meshes.length) this.gather();
    let moving = this.joy > 0;
    for (const s of this.spots) {
      if (s.kind < ONLOOKER || s.kind === WING) continue;
      const dx = pilot.x - s.x, dz = pilot.z - s.z, d = Math.hypot(dx, dz);
      if (d > 260 || d < 1) continue;
      const off = ((Math.atan2(dx, -dz) - s.heading + 9 * Math.PI) % (2 * Math.PI)) - Math.PI;
      if (Math.abs(off) > (s.turning ? 0.05 : 0.45)) { s.turning = true; s.heading += clamp(off, -1.5 * dt, 1.5 * dt); moving = true; } else s.turning = false;
    }
    const due = this.timer <= 0;
    // close by nobody stands like a statue
    if (!due && !moving && !this.spots.some((s) => Math.hypot(s.x - cam.x, s.z - cam.z) < 120)) return;
    const { world: w } = this, t = w.terrain;
    if (due) this.timer = 1.3;
    if (due) [w.launch, w.landing].forEach((p, i) => {
      if (this.found[i] || t.resolutionAt(p.x, p.z) > 3 || Math.hypot(cam.x - p.x, cam.z - p.z) > 900) return;
      this.found[i] = true;
      this.settle(i as 0 | 1);
    });
    const n = this.meshes.map(() => 0), before = this.meshes.reduce((a, o) => a + o.count, 0), m = new THREE.Matrix4(), q = new THREE.Quaternion(), turn = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), size = new THREE.Vector3();
    for (const s of this.spots) {
      if (Math.hypot(s.x - cam.x, s.z - cam.z) > 700 || this.taken.some((p) => Math.hypot(p.x - s.x, p.z - s.z) < 11)) continue;
      turn.setFromAxisAngle(up, -s.heading);
      q.copy(turn);
      size.setScalar(1);
      let y = t.heightAt(s.x, s.z) - 0.02;
      if (s.kind !== WING) {
        // they shift their weight and look about; whoever turns does it in small steps
        const c = this.time, f = s.x * 1.7 + s.z, tall = 0.97 + 0.05 * Math.sin(f * 9), step = s.turning ? 1 : 0;
        q.setFromEuler(this.e.set(0.010 * Math.sin(c * 0.53 + f), -s.heading + 0.07 * Math.sin(c * 0.23 + f) * Math.sin(c * 0.61 + 2 * f), 0.012 * Math.sin(c * 0.37 + 2 * f) + 0.022 * step * Math.sin(c * 7), 'YXZ'));
        y += 0.018 * step * Math.abs(Math.sin(c * 7));
        size.setScalar(tall);
      }
      const glad = this.joy > 0 && s.kind >= ONLOOKER && s.kind !== WING && Math.hypot(s.x - pilot.x, s.z - pilot.z) < 120, k = glad ? s.kind - ONLOOKER + WING + 1 : s.kind;
      if (glad) y += 0.2 * Math.max(0, Math.sin(this.time * (8 + (s.kind % 3)) + s.x)) * Math.min(1, this.joy);
      if (s.kind === WING) {
        // the plane of the cloth touches the ground at its middle
        const dx = Math.sin(s.heading) * 5, dz = -Math.cos(s.heading) * 5, N = t.normalAt(s.x - dx, s.z - dz, 4);
        y = t.heightAt(s.x - dx, s.z - dz) - (N.x * dx + N.z * dz) / N.y + s.lift;
        q.setFromUnitVectors(up, N).multiply(turn);
      }
      m.compose(new THREE.Vector3(s.x, y, s.z), q, size);
      if (n[k] < 8) this.meshes[k].setMatrixAt(n[k]++, m);
    }
    this.meshes.forEach((o, i) => { o.count = n[i]; o.instanceMatrix.needsUpdate = true; });
    for (const c of this.casters) c();
    if (n.reduce((a, b) => a + b, 0) !== before || (moving && due)) this.world.shadows.touch();
  }

  dispose() {
    for (const m of this.meshes) { m.geometry.dispose(); m.dispose(); }
    (this.meshes[0]?.material as THREE.Material | undefined)?.dispose();
  }
}
