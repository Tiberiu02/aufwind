/** Camera positions: behind the glider, in the pilot's head, free orbit and a spectator on the hill. */
import * as THREE from 'three';
import { DEG, TAU, clamp, clamp01, damp, lerp, noise3, smoothstep, wrapPi } from '../core/math';
import { Spring, SpringTurn } from '../core/spring';
import type { GliderView } from '../render/gliderView';
import { gait } from '../render/pilot';
import type { Session } from './session';

export type CameraMode = 'chase' | 'pilot' | 'orbit' | 'spectator';
export const CAMERA_MODES: CameraMode[] = ['chase', 'pilot', 'orbit', 'spectator'];
export const CAMERA_NAMES: Record<CameraMode, string> = { chase: 'Follow', pilot: 'Pilot', orbit: 'Orbit', spectator: 'Spectator' };

/** Vertical field of view: tall pictures need a wider one to keep the horizon useful, very wide ones a narrower one or their sides look stretched. */
export const lens = (deg: number, aspect: number) => aspect >= 1 && aspect <= 1.8 ? deg : Math.min(92, (2 * Math.atan(Math.tan((deg * DEG) / 2) * (aspect < 1 ? Math.pow(aspect, -0.62) : Math.pow(1.8 / aspect, 0.45)))) / DEG);

const lerpAngle = (a: number, b: number, t: number) => a + wrapPi(b - a) * t;

/** The glider as somebody who films it follows it: a touch late when it speeds up or turns in, so that this can be seen, and blind to the small leaps between the phases of a flight. */
export class Subject {
  readonly at = new THREE.Vector3();
  heading = 0;
  /** 0 on foot, 1 in flight. */
  air = 0;
  /** 0 while the wing lies on the ground, 1 when it is overhead. */
  tall = 0;
  private readonly axes = [new Spring(4.5, 1), new Spring(4.5, 1), new Spring(4.5, 1)];
  private readonly last = [0, 0, 0];
  private way = 0;
  private flew = false;
  private readonly course = new Spring(3.4, 0.55);
  private readonly lifted = new Spring(2.4);
  private readonly raised = new Spring(3);
  /** Direction from the pilot to the wing: in a turn the middle of the glider lies to the side. */
  readonly up = new THREE.Vector3();
  private readonly stem = [new Spring(3.5, 0.5), new Spring(3.5, 0.5), new Spring(3.5, 0.5)];

  /** @param dt time that has passed for the glider */
  update(dt: number, s: Session, fresh: boolean) {
    const g = s.g, p = g.pos, v = g.vel, { axes, last } = this, flying = s.phase === 'fly';
    const off = (i: number) => p[i] - last[i] - v[i] * dt, leap = Math.hypot(off(0), off(1), off(2));
    if (leap > 1.5) fresh = true;
    for (let i = 0; i < 3; i++) {
      if (!fresh && leap > 0.015 + 15 * dt * dt) axes[i].shift(off(i));
      if (fresh) axes[i].set(p[i], v[i]); else axes[i].to(p[i], dt);
      last[i] = p[i];
    }
    this.at.set(axes[0].at, axes[1].at, axes[2].at);
    this.air = fresh ? this.lifted.set(flying ? 1 : 0) : this.lifted.to(flying ? 1 : 0, dt);
    const wing = flying ? 1 : smoothstep(1.2, 0.1, s.canopyPitch);
    this.tall = fresh ? this.raised.set(wing) : this.raised.to(wing, dt);
    const way = lerpAngle(g.heading, Math.atan2(v[0], -v[2]), 0.35 * smoothstep(2, 6, Math.hypot(v[0], v[2]))), c = lerpAngle(s.heading, way, clamp01(this.air)), turned = wrapPi(c - this.way);
    if (flying !== this.flew || Math.abs(turned) > 0.01 + 2.5 * dt) this.course.shift(turned);
    this.way = c;
    this.flew = flying;
    if (fresh) {
      const [x, y, z, w] = g.q, [a, b, d] = g.w; // the upward part of the spin turns to the left
      this.heading = this.course.set(c, flying ? -2 * (x * y + w * z) * a - (1 - 2 * (x * x + z * z)) * b - 2 * (y * z - w * x) * d : 0);
    } else this.heading = this.course.turn(c, dt);
    const [x, y, z, w] = g.q, k = clamp01(this.air);
    for (let i = 0; i < 3; i++) {
      const u = i ? (i > 1 ? 2 * (y * z + w * x) * k : 1 - 2 * (x * x + z * z) * k) : 2 * (x * y - w * z) * k;
      this.up.setComponent(i, fresh ? this.stem[i].set(u) : this.stem[i].to(u, dt));
    }
    return fresh;
  }

  /** Where it will be in a moment. */
  soon(sec: number, out: THREE.Vector3) {
    const a = this.axes;
    return out.set(a[0].speed * sec, a[1].speed * sec, a[2].speed * sec);
  }
}

/** Keeps the camera out of the ground, the trees and the houses, and the view to the glider free: it climbs and comes closer. */
export class Room {
  /** 0 the place that was wanted, 1 high above and close. */
  private readonly out = new Spring(5);
  private goal = 0;
  private hold = 0;
  private yaw = 0;
  private readonly a = new THREE.Vector3();
  private readonly b = new THREE.Vector3();

  constructor(private readonly heightAt: (x: number, z: number) => number, private readonly solid: (x: number, y: number, z: number) => boolean) {}

  private spot(out: THREE.Vector3, c: THREE.Vector3, yaw: number, el: number, dist: number, e: number, k = 1) {
    el = lerp(el, 1.35, e); dist *= (1 - 0.45 * e) * k;
    const h = Math.cos(el) * dist;
    return out.set(c.x - Math.sin(yaw) * h, c.y + Math.sin(el) * dist, c.z + Math.cos(yaw) * h);
  }

  private free(c: THREE.Vector3, yaw: number, el: number, dist: number, e: number) {
    for (const k of [1, 0.72, 0.48, 0.28]) {
      const p = this.spot(this.a, c, yaw, el, dist, e, k), h = p.y - this.heightAt(p.x, p.z);
      if (h < 0.2 + 1.2 * k) return false;
      if (k > 0.5 && h < 130 && this.solid(p.x, p.y, p.z)) return false;
    }
    return true;
  }

  /** How far it has given way, 0..1. */
  get given() {
    return clamp01(this.out.at);
  }

  /** How far it has to give way, 0..1. */
  need(c: THREE.Vector3, yaw: number, el: number, dist: number) {
    if (this.free(c, yaw, el, dist, 0)) return 0;
    let a = 0, b = 0;
    while (b < 1 && !this.free(c, yaw, el, dist, b)) { a = b; b += 0.09; }
    for (let i = 0; i < 4; i++) { const m = (a + b) / 2; if (this.free(c, yaw, el, dist, m)) b = m; else a = m; }
    return Math.min(1, b);
  }

  /**
   * Puts the camera at a distance from `c`, seen from there against the direction `yaw` and `el` above it.
   * @param ahead way that `c` makes in the next moment
   */
  place(cam: THREE.Vector3, c: THREE.Vector3, yaw: number, el: number, dist: number, ahead: THREE.Vector3, dt: number, fresh: boolean) {
    const { out } = this, turn = fresh || dt <= 0 ? 0 : clamp((wrapPi(yaw - this.yaw) / dt) * 0.9, -1, 1);
    let n = this.need(c, yaw, el, dist);
    if (!fresh) for (const k of [0.45, 1]) {
      const b = this.b.copy(c).addScaledVector(ahead, k);
      b.y = Math.max(b.y, Math.min(c.y, this.heightAt(b.x, b.z) + 2.5)); // it will not go into the ground
      n = Math.max(n, this.need(b, yaw + turn * k, el, dist));
    }
    this.yaw = yaw;
    if (fresh) this.goal = out.set(n);
    else {
      // quickly out of the way, slowly back, and not at once: there may be another tree
      this.hold = n >= this.goal - 0.01 ? 0.8 : this.hold - dt;
      if (n > this.goal || this.hold <= 0) this.goal = n;
      out.rate = this.goal > out.at ? 4.5 : 1.6;
      out.to(this.goal, dt);
    }
    this.spot(cam, c, yaw, el, dist, this.given);
    cam.y = Math.max(cam.y, this.heightAt(cam.x, cam.z) + 0.6);
  }
}

export class CameraRig {
  mode: CameraMode = 'chase';
  zoom = 1;
  /** User look offsets, radians. */
  yaw = 0;
  pitch = 0;
  private idle = 9;
  private home = false;
  private fresh = true;
  private readonly subject = new Subject();
  private readonly room: Room;
  // the head or the camera follows the hand on the screen
  private readonly side = new Spring(20);
  private readonly nod = new Spring(20);
  private readonly near = new Spring(9);
  private readonly tilt = new Spring(5);
  private readonly glance = new Spring(3);
  private north = 0;
  private stroll = 0;
  private round = 1;
  // pilot
  private readonly head = new SpringTurn(6.5, 0.4);
  private readonly neck = [new Spring(14, 1), new Spring(14, 1), new Spring(14, 1)];
  private shake = 0;
  private foot = 0;
  private sway = 0;
  // spectator
  private readonly spot = new THREE.Vector3();
  private spotAge = 0;
  private lost = 0;

  private readonly target = new THREE.Vector3();
  private readonly v = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler(0, 0, 0, 'YXZ');
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** @param solid whether a point lies inside a building or a tree */
  constructor(readonly cam: THREE.PerspectiveCamera, private readonly heightAt: (x: number, z: number) => number, private readonly solid: (x: number, y: number, z: number) => boolean = () => false) {
    this.room = new Room(heightAt, solid);
  }

  set(mode: CameraMode) {
    this.mode = mode;
    this.fresh = true;
    this.yaw = this.pitch = 0;
    this.home = false;
  }

  next() {
    this.set(CAMERA_MODES[(CAMERA_MODES.indexOf(this.mode) + 1) % CAMERA_MODES.length]);
    return this.mode;
  }

  /** Drag in pixels. */
  look(dx: number, dy: number) {
    const k = this.mode === 'orbit' ? 0.006 : 0.0045;
    this.yaw = this.mode === 'orbit' || this.mode === 'chase' ? wrapPi(this.yaw - dx * k) : clamp(this.yaw - dx * k, -2.6, 2.6);
    this.pitch = clamp(this.pitch - dy * k, this.mode === 'pilot' ? -1.35 : -1.45, 1.35);
    this.idle = 0;
    this.home = false;
  }

  /** The hand is still there: the view stays where it was turned to. */
  keep() {
    this.idle = 0;
  }

  scroll(d: number) {
    this.zoom = clamp(this.zoom * Math.exp(d * 0.0012), 0.35, 4);
  }

  /** Look ahead again. */
  reset() {
    this.home = true;
  }

  /**
   * @param dt time since the last picture
   * @param pace how fast time passes for the glider: more than 1 in fast motion, 0 while it stands still
   */
  update(dt: number, s: Session, view: GliderView, pace = 1) {
    const { cam, mode, target, side, nod, near, tilt } = this, g = s.g, flow = dt * pace, flying = s.phase === 'fly';
    this.idle += dt;
    // Some time after the last look around the view swings back, without haste.
    if (this.home || (mode !== 'orbit' && this.idle > 2.2)) {
      const k = (this.home ? 3 : smoothstep(2.2, 3.4, this.idle)) * dt;
      this.yaw -= clamp(this.yaw * 1.6, -1.1, 1.1) * k;
      this.pitch -= clamp(this.pitch * 1.6, -1.1, 1.1) * k;
    }
    side.rate = nod.rate = this.idle < 2.2 || mode === 'orbit' ? 20 : 7;
    const fresh = this.subject.update(flow, s, this.fresh);
    if (this.fresh) { side.set(this.yaw); nod.set(this.pitch); near.set(Math.log(this.zoom)); tilt.set(mode === 'chase' && flying ? g.bank : 0); this.head.cut(); this.shake = this.sway = 0; this.north = this.subject.heading; }
    else { side.turn(this.yaw, dt); nod.to(this.pitch, dt); near.to(Math.log(this.zoom), dt); tilt.to(mode === 'chase' && flying ? g.bank : 0, flow); }
    this.fresh = false;
    const { heading, air, tall, at } = this.subject, zoom = Math.exp(near.at), size = g.flatSpan / 11.8;
    let fov = lens(mode === 'pilot' ? 70 : mode === 'spectator' ? 38 : 58, cam.aspect);
    view.setFirstPerson(mode === 'pilot');
    // the pilot looks to where the turn leads
    const into = this.glance.to(flying ? clamp(g.w[1] * 1.6, -0.8, 0.8) : 0, flow);
    cam.up.set(0, 1, 0);

    if (mode === 'pilot') this.inside(into * 0.25, flow, s, view, fresh);
    else {
      view.pilot.look(into, 0);
      target.copy(at);
      if (mode === 'spectator') {
        target.addScaledVector(this.subject.up, 3);
        this.watch(dt, s, fresh);
        fov = clamp(fov * 1.25 * clamp(60 / Math.max(20, cam.position.distanceTo(target)), 0.28, 1) * zoom, 5, 75);
      } else {
        // the whole glider from afar, the pilot from near
        target.addScaledVector(this.subject.up, lerp(1.2, 3.1 * size, tall) * smoothstep(0.1, 1, zoom));
        // Once down, a slow walk round the pilot until the wing, the field and the mountains are in the picture.
        this.stroll = s.phase === 'landed' && mode === 'chase' && !this.calm ? this.stroll + flow : 0;
        const walk = smoothstep(0, 7.5, this.stroll), el = clamp(0.2 - nod.at + 0.06 * walk, -1.4, 1.35);
        target.x -= Math.sin(s.heading) * 3 * walk;
        target.z += Math.cos(s.heading) * 3 * walk;
        const dist = lerp(12.5, 15.5, air) * size * zoom * (cam.aspect < 1 ? 1.12 : 1) * (1 + 0.15 * walk);
        const yaw = (mode === 'orbit' ? this.north + Math.PI * 0.8 : heading) - side.at + 2.5 * this.round * walk;
        if (this.stroll > 0 && this.stroll <= flow) {
          // on the side where fewer trees and houses stand
          const way = (k: number) => [0.6, 1.2, 1.8, 2.5].reduce((a, w) => a + this.room.need(target, yaw + w * k, el, dist), 0);
          this.round = way(1) <= way(-1) + 0.1 ? 1 : -1;
        }
        this.room.place(cam.position, target, yaw, el, dist, this.subject.soon(0.9, this.v), Math.max(dt, flow), fresh);
        // Above a steep slope the pilot stands lower in the picture, so that the horizon stays in it.
        const e = this.room.given;
        target.y += 9 * e * (1 - e);
        cam.lookAt(target);
        if (!this.calm) cam.rotateZ(-tilt.at * 0.12 * Math.cos(side.at));
      }
      if (mode === 'spectator') cam.lookAt(target);
    }
    const close = mode === 'pilot' ? 0.12 : 0.5;
    if (Math.abs(cam.fov - fov) > 0.002 || cam.near !== close) { cam.fov = fov; cam.near = close; cam.updateProjectionMatrix(); }
  }

  /** With the pilot's eyes. */
  private inside(into: number, flow: number, s: Session, view: GliderView, fresh: boolean) {
    const { cam, v, q, e, neck, side, nod } = this, g = s.g, flying = s.phase === 'fly';
    view.hang(v).add(new THREE.Vector3(0, 0.27, 0.27).applyQuaternion(view.quaternion));
    // relative to the glider: only what the body does under it is softened, not the way it flies
    for (let i = 0; i < 3; i++) { const x = v.getComponent(i) - g.pos[i]; if (fresh) neck[i].set(x); else neck[i].to(x, flow); }
    cam.position.set(g.pos[0] + neck[0].at, g.pos[1] + neck[1].at, g.pos[2] + neck[2].at);
    // The head stays more level than the body.
    q.setFromEuler(e.set(clamp(g.pitch * 0.25, -0.3, 0.3), -g.heading, -g.bank * 0.2));
    cam.quaternion.copy(this.head.to(this.q.slerp(view.quaternion, 0.45), flow));
    // running shows: the head is lowest while a foot carries the body
    const run = flying ? 0 : s.runSpeed, step = view.pilot.stride;
    if (step >= 0) this.foot = (step - gait(run).down / 2) * TAU;
    this.sway = damp(this.sway, this.calm || step < 0 ? 0 : Math.min(1, run / 3), 5, flow);
    cam.position.y -= 0.035 * this.sway * Math.cos(2 * this.foot);
    this.shake = damp(this.shake, flying && !this.calm ? Math.min(1.5, s.rough) : 0, 2, flow);
    const t = s.time * 2.6, k = this.shake * 0.012;
    cam.quaternion.multiply(q.setFromEuler(e.set(nod.at - 0.16 + k * noise3(t, 0.5, 7), side.at + into + k * 0.7 * noise3(t, 3.5, 2), 0.006 * this.sway * Math.sin(this.foot))));
    view.pilot.look(wrapPi(side.at), nod.at);
  }

  /** Somebody on the hill who has picked a place where the glider will come past, and picks another one when it has gone. */
  private watch(dt: number, s: Session, fresh: boolean) {
    const { cam, target, spot } = this, d = spot.distanceTo(target), flying = s.phase === 'fly';
    this.spotAge += dt;
    this.lost = fresh || this.sees(spot, target) ? 0 : this.lost + dt;
    if (fresh || d > 420 || (d > 120 && this.spotAge > 14) || (this.lost > 1.2 && this.spotAge > 4)) {
      const c = this.subject.heading, best = this.v;
      const first = Math.sin(target.x * 0.77 + target.z) > 0 ? 1 : -1;
      let most = -1;
      for (let i = 0; i < 8 && most < 1; i++) {
        const wide = 1 + (i >> 1) * 0.35, ahead = (flying ? 120 : 16) * (i > 5 ? 0.4 : 1), off = (flying ? 45 : 9) * wide * (i % 2 ? -first : first);
        best.set(target.x + Math.sin(c) * ahead + Math.cos(c) * off, 0, target.z - Math.cos(c) * ahead + Math.sin(c) * off);
        const eye = this.heightAt(best.x, best.z) + 2.2;
        best.y = Math.max(eye, flying ? target.y - 21 : eye);
        const ok = this.solid(best.x, best.y, best.z) ? 0 : this.sees(best, target) ? 1 : 0.5;
        if (ok > most) { most = ok; spot.copy(best); }
      }
      this.spotAge = this.lost = 0;
    }
    cam.position.copy(spot);
  }

  private sees(a: THREE.Vector3, b: THREE.Vector3) {
    for (let k = 0.1; k < 0.95; k += 0.12) if (lerp(a.y, b.y, k) < this.heightAt(lerp(a.x, b.x, k), lerp(a.z, b.z, k)) + 0.5) return false;
    return true;
  }
}
