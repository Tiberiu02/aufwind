/** Things a pilot looks for on the ground: windsocks, the landing target and, on the alps, cows. */
import * as THREE from 'three';
import { DEG, clamp01, damp, noise3, rng } from '../core/math';
import type { World } from '../game/world';
import { solidMaterial } from './objects';
import { ball, box, ellipsoid, limb, lin, merge, mesh, tint, union, type V3 } from './sdf';
import { shared } from './shared';

const RINGS = 7, SIDES = 12;

class Windsock {
  readonly group = new THREE.Group();
  private readonly geo = new THREE.BufferGeometry();
  private readonly pos: Float32Array;
  private readonly nor: Float32Array;
  private readonly wind = new Float64Array(3);
  private speed = 2;
  private dir = 0;
  private timer = 0;
  private y = NaN;

  constructor(private readonly world: World, readonly x: number, readonly z: number, private readonly height: number, private readonly size: number, mat: THREE.Material) {
    const n = RINGS * SIDES;
    this.pos = new Float32Array(n * 3); this.nor = new Float32Array(n * 3);
    // Each band has its own ring pair so that red and white meet in a sharp line.
    const col = new Uint8Array((RINGS - 1) * 2 * SIDES * 4), idx: number[] = [];
    const red = lin('#e2401f').map((c) => c * 255), white = [235, 235, 230];
    for (let r = 0; r < RINGS - 1; r++) {
      const c = r % 2 ? white : red;
      for (let k = 0; k < 2; k++) for (let i = 0; i < SIDES; i++) col.set([c[0], c[1], c[2], 0], ((r * 2 + k) * SIDES + i) * 4);
      for (let i = 0; i < SIDES; i++) { const a = r * 2 * SIDES + i, b = r * 2 * SIDES + ((i + 1) % SIDES); idx.push(a, b, a + SIDES, b, b + SIDES, a + SIDES); }
    }
    const m = (RINGS - 1) * 2 * SIDES * 3;
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(m), 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(m), 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(col, 4, true));
    this.geo.setIndex(idx);
    const sock = new THREE.Mesh(this.geo, mat);
    sock.frustumCulled = false;
    const pole = new THREE.Mesh(merge([
      tint(new THREE.CylinderGeometry(0.035, 0.05, height + 1.5, 8).translate(0, height / 2 - 0.75, 0), 0.75, 0.77, 0.78, 0.4),
      tint(new THREE.TorusGeometry(0.17 * size, 0.018, 6, 16).rotateY(Math.PI / 2).translate(0, height, 0), 0.5, 0.5, 0.5, 0.4),
    ]), mat);
    this.group.add(pole, sock);
  }

  update(dt: number, time: number, cam: THREE.Vector3) {
    const d = Math.hypot(cam.x - this.x, cam.z - this.z);
    this.group.visible = d < 1600;
    if (!this.group.visible) return;
    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = 0.5;
      this.y = this.world.heightAt(this.x, this.z);
      this.world.weather.windAt(this.x, this.y + this.height, this.z, this.wind, false);
    }
    this.group.position.set(this.x, this.y, this.z);
    const gust = 1 + 0.25 * noise3(time * 0.35, this.x, 0) + 0.12 * noise3(time * 1.7, 3, this.z);
    const v = Math.hypot(this.wind[0], this.wind[2]) * gust;
    this.speed = damp(this.speed, v, 1.6, dt);
    const want = Math.atan2(this.wind[0], this.wind[2]) + 0.22 * noise3(time * 0.5, 9, this.x);
    this.dir += Math.atan2(Math.sin(want - this.dir), Math.cos(want - this.dir)) * (1 - Math.exp(-2.5 * dt));

    // ---- shape: the further from the ring, the more it hangs
    const S = this.size, fill = clamp01(this.speed / 6.5), P = this.pos, N = this.nor;
    let cy = this.height, cr = 0;
    const sx = Math.sin(this.dir), sz = Math.cos(this.dir);
    for (let r = 0; r < RINGS; r++) {
      const t = r / (RINGS - 1);
      const droop = (1 - fill) * (0.55 + 0.95 * Math.min(1, t * 2.2)) + (0.05 + 0.1 * fill) * Math.sin(time * (3 + this.speed) - r * 1.1) * t;
      const a = Math.min(1.5, droop), len = (0.36 * S);
      if (r) { cr += Math.cos(a) * len; cy -= Math.sin(a) * len; }
      const rad = S * (0.17 - 0.085 * t) * (r > 1 ? 0.62 + 0.38 * fill : 1), ux = Math.sin(a), uy = Math.cos(a);
      for (let i = 0; i < SIDES; i++) {
        const q = (i / SIDES) * 2 * Math.PI, c = Math.cos(q), s = Math.sin(q), o = (r * SIDES + i) * 3;
        const f = c * ux, x = f * sx + s * sz, y = c * uy, z = f * sz - s * sx;
        P[o] = sx * cr + x * rad; P[o + 1] = cy + y * rad; P[o + 2] = sz * cr + z * rad;
        N[o] = x; N[o + 1] = y; N[o + 2] = z;
      }
    }
    const gp = this.geo.attributes.position as THREE.BufferAttribute, gn = this.geo.attributes.normal as THREE.BufferAttribute;
    for (let r = 0; r < RINGS - 1; r++) {
      gp.array.set(P.subarray(r * SIDES * 3, (r + 2) * SIDES * 3), r * 2 * SIDES * 3);
      gn.array.set(N.subarray(r * SIDES * 3, (r + 2) * SIDES * 3), r * 2 * SIDES * 3);
    }
    gp.needsUpdate = gn.needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    (this.group.children[0] as THREE.Mesh).geometry.dispose();
  }
}

const COWS = 46;
const COATS = ['#ffffff', '#ead2bb', '#b59a86', '#f1dcc6', '#8d7a6c'].map(lin);
interface Cow { /** On the pasture and drawn. */ out?: boolean; x: number; z: number; a: number; s: number; near: { x: number; z: number }; pose: 0 | 1 | 2; coat: V3 }

export class Props {
  readonly group = new THREE.Group();
  private readonly socks: Windsock[];
  private readonly mat = solidMaterial({ side: THREE.DoubleSide });
  /** Grazing, standing and lying cows. */
  private readonly cows: THREE.InstancedMesh[] = [];
  private readonly casts: (() => void)[] = [];
  private readonly spots: Cow[] = [];
  /** When to look around for places again, s. */
  timer = 0;
  private time = 0;

  constructor(private readonly world: World) {
    const { launch: L, landing: T, site } = world, hd = site.launch.heading * DEG;
    // Beside the take-off run, and at the edge of the landing field.
    const a = Math.atan2(L.x - T.x, -(L.z - T.z)) + 1.2;
    this.socks = [
      new Windsock(world, L.x + Math.sin(hd) * 9 + Math.cos(hd) * 13, L.z - Math.cos(hd) * 9 + Math.sin(hd) * 13, 3.1, 1, this.mat),
      new Windsock(world, T.x + Math.sin(a) * 27, T.z - Math.cos(a) * 27, 5, 1.5, this.mat),
    ];
    for (const s of this.socks) this.group.add(s.group);
    shared.uPad.value.set(T.x, T.z, 10, 1);
    if (site.cows) {
      const mat = solidMaterial({ instanced: true });
      for (const pose of [0, 1, 2] as const) {
        const g = cowGeometry(pose);
        g.setAttribute('aTint', new THREE.InstancedBufferAttribute(new Float32Array(COWS * 4).fill(1), 4));
        const m = new THREE.InstancedMesh(g, mat, COWS);
        m.count = 0;
        m.frustumCulled = false;
        this.cows.push(m);
        this.group.add(m);
        this.casts.push(world.shadows.cast(m));
      }
    }
  }

  /** Find pasture near launch and landing once the terrain there is sharp, then keep hooves on the ground. */
  private herd(cam: THREE.Vector3) {
    const { world } = this, t = world.terrain, rgb: [number, number, number] = [0, 0, 0];
    for (const c of [world.launch, world.landing]) {
      if (this.spots.some((s) => s.near === c) || t.resolutionAt(c.x, c.z) > 3 || Math.hypot(cam.x - c.x, cam.z - c.z) > 1500) continue;
      const R = rng(Math.round(c.x * 3 + c.z * 7) >>> 0);
      let left = COWS / 2;
      for (let g = 0; g < 14 && left > 0; g++) {
        // small groups that face roughly the same way
        const ga = R() * 6.28, gd = 55 + R() * 260, gx = c.x + Math.cos(ga) * gd, gz = c.z + Math.sin(ga) * gd, face = R() * 6.28;
        for (let i = 0; i < 6 && left > 0; i++) {
          const x = gx + (R() - 0.5) * 38, z = gz + (R() - 0.5) * 38;
          if (Math.hypot(x - c.x, z - c.z) < 38 || world.forest.cleared(x, z) || t.normalAt(x, z, 4).y < 0.87 || !t.colorAt(x, z, rgb)) continue;
          const [r, gg, b] = rgb;
          if (gg < r * 1.01 || gg < b * 1.18 || gg < 78 || gg > 205 || world.isWater(x, z) || world.obstacle(x, t.heightAt(x, z) + 1, z, 2)) continue;
          if (this.spots.some((s) => Math.hypot(s.x - x, s.z - z) < 2.6)) continue;
          // most of them graze, some look up, a few have lain down to chew
          const u = R(), flat = t.normalAt(x, z, 4).y > 0.95;
          this.spots.push({ x, z, a: face + (R() - 0.5) * 2, s: 0.92 + R() * 0.16, near: c, pose: u < 0.58 ? 0 : u < 0.82 || !flat ? 1 : 2, coat: COATS[Math.floor(R() * COATS.length)] });
          left--;
        }
      }
      if (!this.spots.some((s) => s.near === c)) this.spots.push({ x: c.x, z: c.z, a: 0, s: 0, near: c, pose: 0, coat: COATS[0] });
    }
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), yaw = new THREE.Quaternion();
    const n = [0, 0, 0], before = this.cows.reduce((a, o) => a + o.count, 0);
    for (const s of this.spots) {
      s.out = false;
      if (!s.s || Math.hypot(s.x - cam.x, s.z - cam.z) > 900) continue;
      if (world.season.bare > 0.5 || (world.season.amount > 0.3 && t.heightAt(s.x, s.z) > world.season.line - 250)) continue; // in the barn
      s.out = true;
      const nrm = t.normalAt(s.x, s.z, 1.5), o = this.cows[s.pose], k = n[s.pose]++;
      q.setFromUnitVectors(up, nrm).multiply(yaw.setFromAxisAngle(up, s.a));
      m.compose(new THREE.Vector3(s.x, t.heightAt(s.x, s.z) - 0.03, s.z), q, new THREE.Vector3(s.s, s.s, s.s));
      o.setMatrixAt(k, m);
      (o.geometry.attributes.aTint as THREE.InstancedBufferAttribute).setXYZ(k, ...s.coat);
    }
    this.cows.forEach((o, i) => { o.count = n[i]; o.instanceMatrix.needsUpdate = o.geometry.attributes.aTint.needsUpdate = true; this.casts[i](); });
    if (before !== n[0] + n[1] + n[2]) world.shadows.touch();
  }

  /** The six nearest cows on the pasture. */
  grazing(x: number, z: number, reach: number) {
    return this.spots.map((s, id) => ({ x: s.x, z: s.z, id, d: s.out ? Math.hypot(s.x - x, s.z - z) : Infinity })).filter((s) => s.d < reach).sort((a, b) => a.d - b.d).slice(0, 6);
  }

  update(dt: number, cam: THREE.Vector3) {
    this.time += dt;
    for (const s of this.socks) s.update(dt, this.time, cam);
    this.timer -= dt;
    if (this.cows.length && this.timer <= 0) { this.timer = 1.7; this.herd(cam); }
  }

  dispose() {
    for (const s of this.socks) s.dispose();
    this.mat.dispose();
    for (const o of this.cows) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); o.dispose(); }
    shared.uPad.value.w = 0;
  }
}

/** One cow, head towards -z, about 1.45 m at the shoulder. pose 0: grazing, 1: looking up, 2: lying down. */
function cowGeometry(pose: 0 | 1 | 2) {
  const low = pose === 2 ? 0.62 : 0, legs = [[-0.21, -0.62], [0.21, -0.62], [-0.21, 0.62], [0.21, 0.62]] as const;
  // neck, and the head from poll to muzzle
  const poll: V3 = pose === 0 ? [0, 0.62, -1.5] : pose === 1 ? [0.05, 1.3, -1.3] : [-0.04, 1.36, -1.18], nose: V3 = pose === 0 ? [0.03, 0.14, -1.66] : pose === 1 ? [0.12, 1.08, -1.64] : [-0.16, 1.16, -1.5];
  const ear = (s: number) => limb([poll[0] + s * 0.12, poll[1] + 0.06, poll[2]], [poll[0] + s * 0.27, poll[1] + 0.08, poll[2] + 0.04], 0.045, 0.03);
  const f = union(0.12,
    ellipsoid([0, 1.02, -0.05], [pose === 2 ? 0.42 : 0.35, 0.4, 0.95]), box([0, 1.1, 0.25], [0.27, 0.25, 0.62], 0.16), ellipsoid([0, 1.16, -0.75], [0.24, 0.34, 0.38]),
    limb([0, 1.18, -0.85], poll, 0.2, 0.13), limb(poll, nose, 0.135, 0.085), ear(-1), ear(1),
    ball([0, 0.68, 0.52], 0.15), limb([0, 1.3, 0.88], [0.02, pose === 2 ? 0.8 : 0.62, 1.02], 0.035, 0.05));
  const g = pose === 2
    ? union(0.06, f, limb([-0.24, 0.8, -0.72], [-0.3, 0.72, -1.12], 0.1, 0.06), limb([0.24, 0.8, -0.72], [0.34, 0.7, -0.98], 0.1, 0.06), limb([0.28, 0.82, 0.6], [0.5, 0.71, 0.16], 0.16, 0.07), limb([-0.28, 0.82, 0.6], [-0.42, 0.71, 0.3], 0.16, 0.07))
    : union(0.05, f, ...legs.map(([x, z], i) => limb([x, 0.85, z], [x, 0.03, z - 0.02 + [0.1, -0.07, -0.06, 0.09][i] * (pose === 0 ? 1.4 : 0.6)], 0.115, 0.055)));
  const o = mesh(g, [-0.6, -0.04 + low, -1.84], [0.6, 1.62, 1.16], 0.075, (x, y, z) => {
    if (y < (low ? 0.66 : 0.1)) return [0.06, 0.05, 0.05, 0.1];
    if (Math.hypot(x - nose[0], y - nose[1], z - nose[2]) < 0.13 || (z > 0.3 && z < 0.8 && y < 0.64 && Math.abs(x) < 0.16)) return [0.75, 0.5, 0.42, 0.1];
    const patch = noise3(x * 1.9 + 4 + pose * 3.7, y * 2.2, z * 1.7 + 9 - pose * 5.1);
    return z < -1.25 || patch > 0.08 || (y < 0.45 && !low) ? [0.86, 0.83, 0.78, 0.05] : [0.33, 0.165, 0.085, 0.08];
  });
  o.translate(0, -low, 0);
  return o;
}
