/**
 * Other pilots and birds. They fly through the same computed air as the player, so when they
 * circle and climb there really is lift where they are.
 */
import * as THREE from 'three';
import { DEG, G, clamp, clamp01, damp, rng, wrapPi } from '../core/math';
import { solidMaterial } from '../render/objects';
import { ball, ellipsoid, limb, lin, merge, mesh, union, type V3 } from '../render/sdf';
import type { Thermal } from '../sim/weather';
import type { World } from './world';

interface Flier {
  bird: boolean;
  x: number; y: number; z: number;
  heading: number; bank: number;
  speed: number; sink: number; circleBank: number;
  thermal: Thermal | null;
  tx: number; tz: number;
  side: number;
  climb: number; poor: number;
  wx: number; wy: number; wz: number;
  think: number;
  dodge: number; dodgeBank: number;
  /** Radius of the circle compared to the usual one. */
  wide: number;
  /** Rising air along the slope that carries one who has sunk too low, m/s. */
  hold: number;
  scale: number;
}

const COLORS = ['#e0342b', '#1f7fd1', '#f2f2ee', '#2f9e4f', '#f08a1d', '#8c3fb0', '#f5c400', '#e85a9b', '#14a3a8', '#c7d92e'];

export class Traffic {
  readonly group = new THREE.Group();
  readonly fliers: Flier[] = [];
  private readonly wings: THREE.InstancedMesh;
  private readonly birds: THREE.InstancedMesh;
  private readonly tmp = new Float64Array(3);
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly s = new THREE.Vector3();
  private readonly p = new THREE.Vector3();
  private readonly R: () => number;
  private started = false;
  /** Friends fly here: pilots made by the computer would be in different places for each of them. */
  birdsOnly = false;
  private time = 0;
  /** Everybody in a thermal circles the same way round, as those who came first. */
  private readonly ways = new WeakMap<Thermal, number>();
  private home: { x: number; z: number };

  constructor(private readonly world: World, pilots: number, birds: number) {
    this.R = rng(world.site.id.length * 7919 + 17);
    this.home = world.launch;
    const tint4 = (n: number, f: (i: number) => [number, number, number, number]) => {
      const a = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) a.set(f(i), i * 4);
      return new THREE.InstancedBufferAttribute(a, 4);
    };
    const wg = gliderGeometry(), bg = birdGeometry();
    wg.setAttribute('aTint', tint4(pilots, (i) => { const c = lin(COLORS[(i * 7 + 3) % COLORS.length]); return [...c, 1]; }));
    bg.setAttribute('aTint', tint4(birds, () => { const v = 0.75 + this.R() * 0.5; return [v, v, v, 1]; }));
    const mat = solidMaterial({ instanced: true, side: THREE.DoubleSide });
    this.wings = new THREE.InstancedMesh(wg, mat, pilots);
    this.birds = new THREE.InstancedMesh(bg, mat, birds);
    for (const o of [this.wings, this.birds]) { o.frustumCulled = false; o.count = 0; this.group.add(o); }
    for (let i = 0; i < pilots + birds; i++) {
      const bird = i >= pilots;
      this.fliers.push({
        bird, x: 0, y: 0, z: 0, heading: this.R() * 6.28, bank: 0, speed: bird ? 8.6 : 10.1 + this.R() * 0.7, sink: bird ? 0.75 : 1.08 + this.R() * 0.12,
        circleBank: (bird ? 24 + this.R() * 8 : 20 + this.R() * 9) * DEG, thermal: null, tx: 0, tz: 0, side: this.R() < 0.5 ? -1 : 1, climb: 1, poor: 0,
        wx: 0, wy: 0, wz: 0, think: this.R(), dodge: 0, dodgeBank: 0, hold: 0, wide: 1, scale: bird ? 0.95 + this.R() * 0.15 : 0.95 + this.R() * 0.1,
      });
    }
  }

  /** Pilots in the air, for the map. */
  get positions() {
    return this.started && !this.birdsOnly ? this.fliers.filter((f) => !f.bird) : [];
  }

  private usable() {
    return this.world.weather.thermals.filter((t) => t.active > 0.3);
  }

  private join(f: Flier, t: Thermal | null) {
    f.thermal = t;
    if (!t || f.bird) return;
    if (!this.ways.has(t)) this.ways.set(t, f.side);
    f.side = this.ways.get(t)!;
  }

  /** Put a flier somewhere sensible, out of sight of `cam` if it is given. */
  private place(f: Flier, cam?: THREE.Vector3) {
    const { world, R } = this, L = this.home, w = world.weather;
    const list = this.usable().filter((t) => Math.hypot(t.x - L.x, t.z - L.z) < 9000 && (!cam || Math.hypot(t.x - cam.x, t.z - cam.z) > 1300));
    list.sort((a, b) => Math.hypot(a.x - L.x, a.z - L.z) - Math.hypot(b.x - L.x, b.z - L.z));
    const t = list[Math.floor(R() ** 1.6 * Math.min(list.length, 14))];
    this.join(f, t ?? null);
    if (t) {
      f.y = t.ground + (0.2 + 0.65 * R()) * Math.max(250, world.cond.base - t.ground);
      const l = w.lean(t, f.y), a = R() * 6.28, r = 25 + R() * 20;
      f.x = t.x + l.x + Math.cos(a) * r; f.z = t.z + l.z + Math.sin(a) * r;
    } else {
      // No thermals: patrol the slope in front of launch.
      const hd = world.site.launch.heading * DEG, d = 80 + R() * 250, o = (R() - 0.5) * 1400;
      f.x = L.x + Math.sin(hd) * d + Math.cos(hd) * o; f.z = L.z - Math.cos(hd) * d + Math.sin(hd) * o;
      f.y = Math.max(world.heightAt(L.x, L.z), world.heightAt(f.x, f.z)) + 30 + R() * 120;
      this.patrol(f);
    }
    f.climb = 1; f.poor = f.hold = f.dodge = 0;
  }

  private patrol(f: Flier) {
    const { world, R } = this, L = world.launch, hd = world.site.launch.heading * DEG;
    const now = (f.x - L.x) * Math.cos(hd) + (f.z - L.z) * Math.sin(hd), o = -Math.sign(now || 1) * (250 + R() * 500), d = 60 + R() * 160;
    f.tx = L.x + Math.sin(hd) * d + Math.cos(hd) * o; f.tz = L.z - Math.cos(hd) * d + Math.sin(hd) * o;
  }

  private decide(f: Flier) {
    const { world, R } = this;
    const reach = (f.y - world.heightAt(f.x, f.z) - 120) * 6.5;
    const list = this.usable().filter((t) => t !== f.thermal).map((t) => ({ t, d: Math.hypot(t.x - f.x, t.z - f.z) })).filter((q) => q.d < reach);
    list.sort((a, b) => a.d / a.t.strength - b.d / b.t.strength);
    this.join(f, list[Math.floor(R() ** 2 * Math.min(4, list.length))]?.t ?? null);
    f.poor = 0; f.climb = 1;
    if (!f.thermal) this.patrol(f);
  }

  update(dt: number, cam: THREE.Vector3, player: { x: number; y: number; z: number } | null) {
    const { world } = this, w = world.weather;
    if (!w.ready || !world.terrain.rootsReady) return;
    if (!this.started) { this.started = true; for (const f of this.fliers) this.place(f); }
    dt = Math.min(dt, 0.1);
    this.time += dt;
    // On a long flight the others are where the player is, not back at launch.
    if (player && Math.hypot(player.x - this.home.x, player.z - this.home.z) > 6000) this.home = { x: player.x, z: player.z };
    let nw = 0, nb = 0;
    for (const f of this.fliers) {
      if (this.birdsOnly && !f.bird) continue;
      f.think -= dt;
      if (f.think <= 0) {
        f.think = 0.28;
        w.windAt(f.x, f.y, f.z, this.tmp, false);
        f.wx = this.tmp[0]; f.wy = this.tmp[1]; f.wz = this.tmp[2];
        f.climb += (f.wy - f.sink - f.climb) * 0.05;
        if (f.thermal) {
          const l = w.lean(f.thermal, f.y), d = Math.hypot(f.x - f.thermal.x - l.x, f.z - f.thermal.z - l.z);
          // a wider circle for whoever is on the heels of another
          const tail = this.fliers.some((o) => o !== f && o.thermal === f.thermal && Math.abs(o.y - f.y) < 14 && Math.hypot(o.x - f.x, o.z - f.z) < 34 && (o.x - f.x) * Math.sin(f.heading) - (o.z - f.z) * Math.cos(f.heading) > 0);
          f.wide += clamp((tail ? 1.5 : 1) - f.wide, -0.02, 0.05);
          if (d < 160) f.poor = f.climb < 0.15 ? f.poor + 0.28 : 0;
          if (f.poor > 14 || f.y > world.cond.base - 90 || f.thermal.active < 0.08) this.decide(f);
        } else if (Math.hypot(f.tx - f.x, f.tz - f.z) < 90) this.decide(f);
        // Look ahead for terrain, and turn to the side where there is more room.
        let worst = 1e9, left = 1e9, right = 1e9;
        for (const a of [-0.8, -0.4, 0, 0.4, 0.8]) for (const d of [50, 110]) {
          const c = f.y - 4 - world.heightAt(f.x + Math.sin(f.heading + a) * d, f.z - Math.cos(f.heading + a) * d);
          worst = Math.min(worst, c);
          if (a <= 0) left = Math.min(left, c);
          if (a >= 0) right = Math.min(right, c);
        }
        if (worst < 28) { if (f.dodge <= 0) f.dodgeBank = left > right ? -0.7 : 0.7; f.dodge = 1.1; }
        if (player && !f.bird) {
          const dx = player.x - f.x, dz = player.z - f.z, d = Math.hypot(dx, dz);
          if (d < 55 && Math.abs(player.y - f.y) < 25) { const rel = wrapPi(Math.atan2(dx, -dz) - f.heading); if (Math.abs(rel) < 1.9) { f.dodge = 0.5; f.dodgeBank = rel > 0 ? -0.55 : 0.55; } }
        }
        // Whoever is low finds the lift along the slope while somebody looks, and starts anew elsewhere when nobody does.
        const agl = f.y - world.heightAt(f.x, f.z), seen = Math.hypot(f.x - cam.x, f.z - cam.z) < (f.bird ? 700 : 3000);
        f.hold = clamp((55 - Math.min(agl, worst + 20)) / 25, 0, 2) * 1.6;
        if (Math.hypot(f.x - this.home.x, f.z - this.home.z) > 16000 || agl < -30 || (!seen && agl < 35)) this.place(f, cam);
      }
      let want: number;
      if (f.dodge > 0) { f.dodge -= dt; want = f.dodgeBank; }
      else if (f.thermal) {
        const l = w.lean(f.thermal, f.y), dx = f.x - f.thermal.x - l.x, dz = f.z - f.thermal.z - l.z, d = Math.hypot(dx, dz);
        const R = ((f.speed * f.speed) / (G * Math.tan(f.circleBank))) * f.wide, out = Math.atan2(dx, -dz);
        const aim = out + f.side * (Math.PI / 2 + clamp((d - R) / (1.6 * R), -0.7, 1) * (Math.PI / 2));
        const err = wrapPi(aim - f.heading);
        want = d < R * 2.6 ? f.side * Math.atan(Math.tan(f.circleBank) / f.wide) + clamp(err * 0.9, -0.35, 0.35) : clamp(err * 0.9, -0.42, 0.42);
      } else want = clamp(wrapPi(Math.atan2(f.tx - f.x, -(f.tz - f.z)) - f.heading) * 0.8, -0.45, 0.45);
      f.bank = damp(f.bank, want, 1.5, dt);
      f.heading = wrapPi(f.heading + ((G * Math.tan(f.bank)) / f.speed) * dt);
      f.x += (Math.sin(f.heading) * f.speed + f.wx) * dt;
      f.z += (-Math.cos(f.heading) * f.speed + f.wz) * dt;
      f.y += (Math.max(f.wy, f.hold) - f.sink / Math.pow(Math.cos(f.bank), 1.5)) * dt;

      const d = Math.hypot(f.x - cam.x, f.y - cam.y, f.z - cam.z);
      if (d > (f.bird ? 700 : 9000)) continue;
      this.e.set(0, -f.heading, -f.bank, 'YXZ');
      this.q.setFromEuler(this.e);
      // Far gliders are drawn a little larger, or they would vanish between pixels long before the eye loses them.
      const s = f.scale * (1 + clamp01((d - 700) / 4000) * 0.9);
      this.s.setScalar(s);
      // a kite glides most of the time and beats its wings now and then: they are all that stands out of its flat shape
      if (f.bird) this.s.y *= 1 + 1.7 * clamp01(3 * Math.sin(this.time * 0.6 + f.scale * 99) - 2.1 + (f.climb < -0.4 ? 0.5 : 0)) * Math.sin(this.time * 12 + f.scale * 50);
      this.m.compose(this.p.set(f.x, f.y, f.z), this.q, this.s);
      if (f.bird) this.birds.setMatrixAt(nb++, this.m); else this.wings.setMatrixAt(nw++, this.m);
    }
    this.wings.count = nw; this.birds.count = nb;
    this.wings.instanceMatrix.needsUpdate = this.birds.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.wings.geometry.dispose();
    this.birds.geometry.dispose();
    (this.wings.material as THREE.Material).dispose();
    this.wings.dispose();
    this.birds.dispose();
  }
}

// ------------------------------------------------------------------------ models

class Builder {
  p: number[] = []; n: number[] = []; c: number[] = []; i: number[] = [];
  v(p: V3, n: V3, c: V3, gloss = 0) {
    this.p.push(...p); this.n.push(...n); this.c.push(...c.map((x) => Math.round(clamp01(x) * 255)), gloss * 255);
    return this.p.length / 3 - 1;
  }
  tri(a: V3, b: V3, c: V3, col: V3) {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: V3 = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]], l = Math.hypot(...n) || 1;
    const m: V3 = [n[0] / l, n[1] / l, n[2] / l];
    this.i.push(this.v(a, m, col), this.v(b, m, col), this.v(c, m, col));
  }
  quad(a: V3, b: V3, c: V3, d: V3, col: V3) { this.tri(a, b, c, col); this.tri(a, c, d, col); }
  get geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.p), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.n), 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(this.c), 4, true));
    g.setIndex(this.i);
    return g;
  }
}

/** A complete glider in one light mesh. White cloth takes the instance colour. Origin at the pilot. */
export function gliderGeometry() {
  const b = new Builder(), A = 0.98, R = 5.9, TOP = 7.5, N = 22;
  const point = (s: number, c: number, up: number): V3 => {
    const ch = 2.85 * Math.sqrt(Math.max(0.02, 1 - 0.93 * Math.abs(s) ** 2.4)), a = s * A;
    const th = (up > 0 ? 0.17 : -0.03) * ch * Math.sqrt(Math.max(0, c)) * (1 - c) * 2.1, r = R + th;
    return [Math.sin(a) * r, TOP - R + Math.cos(a) * r, (c - 0.32) * ch + 0.45 * s * s];
  };
  const rows = [0, 0.06, 0.22, 0.55, 1], nor = (s: number, side: number): V3 => { const a = s * A; return [Math.sin(a) * side, Math.cos(a) * side, 0]; };
  for (const side of [1, -1]) {
    for (let i = 0; i <= N; i++) for (let j = 0; j < rows.length; j++) {
      const s = (i / N) * 2 - 1, n = nor(s, side), a = Math.abs(s), lean = side > 0 ? (0.3 - rows[j]) * 0.8 : 0;
      const l = Math.hypot(n[0], n[1], lean);
      const dark = (a > 0.6 && a < 0.72) || (j === 0 && side > 0), pale = a > 0.72;
      const col: V3 = dark ? [0.05, 0.06, 0.08] : pale ? [0.72, 0.72, 0.72] : [1, 1, 1];
      b.v(point(s, rows[j], side), [n[0] / l, n[1] / l, -lean / l], side > 0 ? col : (col.map((x) => x * 0.8) as V3), side > 0 ? 0.12 : 0);
    }
  }
  const M = rows.length, off = (N + 1) * M;
  for (const [o, flip] of [[0, false], [off, true]] as const) for (let i = 0; i < N; i++) for (let j = 0; j < M - 1; j++) {
    const a = o + i * M + j, q = [a, a + 1, a + M + 1, a + M];
    if (flip) b.i.push(q[0], q[2], q[1], q[0], q[3], q[2]); else b.i.push(q[0], q[1], q[2], q[0], q[2], q[3]);
  }
  // lines as thin blades
  const grey: V3 = [0.16, 0.13, 0.12];
  for (const side of [-1, 1]) for (const s of [0.1, 0.27, 0.44, 0.6, 0.76, 0.9]) for (const c of [0.12, 0.55]) {
    const t = point(side * s, c, -1), r: V3 = [side * 0.21, 0.62, 0.02], w = 0.011;
    b.quad([t[0] - w, t[1], t[2] - w], [t[0] + w, t[1], t[2] + w], [r[0] + w, r[1], r[2] + w], [r[0] - w, r[1], r[2] - w], grey);
  }
  const suit = lin('#2b3038'), pod = lin('#1a1c20'), helmet: V3 = [0.95, 0.95, 0.95];
  const person = union(0.06,
    ellipsoid([0, -0.13, -0.32], [0.2, 0.17, 0.72]), ellipsoid([0, 0.14, 0.12], [0.2, 0.33, 0.17]), ball([0, 0.52, 0.06], 0.135),
    limb([-0.2, 0.32, 0.08], [-0.25, 0.62, -0.02], 0.055, 0.04), limb([0.2, 0.32, 0.08], [0.25, 0.62, -0.02], 0.055, 0.04));
  const g = mesh(person, [-0.4, -0.4, -1.15], [0.4, 0.76, 0.42], 0.085, (_x, y, z) => { const c = y > 0.4 && Math.abs(_x) < 0.16 ? helmet : y > -0.02 && z > -0.1 ? suit : pod; return [c[0], c[1], c[2], y > 0.4 ? 0.5 : 0.05]; });
  return merge([b.geometry, g]);
}

/** A kite soaring on stretched wings with fingered tips and a forked tail. */
function birdGeometry() {
  const b = new Builder(), brown: V3 = lin('#5a3a26'), dark: V3 = lin('#1f1712'), pale: V3 = lin('#cfc4b4'), rust: V3 = lin('#8a4a26');
  for (const s of [-1, 1]) {
    const root0: V3 = [s * 0.06, 0.02, -0.13], root1: V3 = [s * 0.06, 0.01, 0.12], mid0: V3 = [s * 0.42, 0.1, -0.2], mid1: V3 = [s * 0.42, 0.08, 0.06], tip0: V3 = [s * 0.68, 0.1, -0.13], tip1: V3 = [s * 0.66, 0.08, 0.05];
    b.quad(root0, mid0, mid1, root1, brown);
    b.quad(mid0, tip0, tip1, mid1, pale);
    for (let i = 0; i < 4; i++) {
      const t = i / 3, a: V3 = [s * 0.67, 0.09, -0.13 + 0.15 * t], w = 0.03;
      b.tri([a[0], a[1], a[2] - w * 0.5], [a[0], a[1], a[2] + w], [s * (0.87 - 0.06 * t), 0.13, -0.1 + 0.2 * t], dark);
    }
    b.tri([0, 0, 0.12], [s * 0.15, 0.01, 0.44], [s * 0.02, 0, 0.34], rust);
  }
  const body = mesh(union(0.04, ellipsoid([0, 0, -0.02], [0.065, 0.06, 0.24]), ball([0, 0.015, -0.25], 0.045)), [-0.12, -0.1, -0.34], [0.12, 0.1, 0.27], 0.035, (_x, _y, z) => { const c = z < -0.19 ? pale : rust; return [c[0], c[1], c[2], 0]; });
  return merge([b.geometry, body]);
}
