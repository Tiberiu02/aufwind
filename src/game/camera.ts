/** Camera positions: behind the glider, in the pilot's head, free orbit and a spectator on the hill. */
import * as THREE from 'three';
import { DEG, clamp, damp, lerp, smoothstep, wrapPi } from '../core/math';
import type { GliderView } from '../render/gliderView';
import type { Session } from './session';

export type CameraMode = 'chase' | 'pilot' | 'orbit' | 'spectator';
export const CAMERA_MODES: CameraMode[] = ['chase', 'pilot', 'orbit', 'spectator'];
export const CAMERA_NAMES: Record<CameraMode, string> = { chase: 'Follow', pilot: 'Pilot', orbit: 'Orbit', spectator: 'Spectator' };

export class CameraRig {
  mode: CameraMode = 'chase';
  zoom = 1;
  /** User look offsets, radians. */
  yaw = 0;
  pitch = 0;
  private idle = 9;
  private heading = 0;
  private readonly pos = new THREE.Vector3();
  private readonly target = new THREE.Vector3();
  private readonly spot = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private fresh = true;
  private spotAge = 99;
  private shake = 0;
  private raise = 0;
  private stroll = 0;
  private readonly calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /** @param blocked whether a point lies inside a building */
  constructor(readonly cam: THREE.PerspectiveCamera, private readonly heightAt: (x: number, z: number) => number, private readonly blocked: (x: number, y: number, z: number) => boolean = () => false) {}

  set(mode: CameraMode) {
    this.mode = mode;
    this.fresh = true;
    this.yaw = this.pitch = 0;
    this.spotAge = 99;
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
  }

  scroll(d: number) {
    this.zoom = clamp(this.zoom * Math.exp(d * 0.0012), 0.35, 4);
  }

  reset() {
    this.yaw = this.pitch = 0;
  }

  update(dt: number, s: Session, view: GliderView) {
    const { cam } = this, g = s.g;
    this.idle += dt;
    if (this.mode !== 'orbit' && this.idle > 2.2) {
      this.yaw = damp(this.yaw, 0, 1.6, dt);
      this.pitch = damp(this.pitch, 0, 1.6, dt);
    }
    // Portrait phones need a taller field of view to keep the horizon useful.
    const base = this.mode === 'pilot' ? 70 : this.mode === 'spectator' ? 38 : 58;
    const fov = cam.aspect >= 1 ? base : Math.min(92, (2 * Math.atan(Math.tan((base * DEG) / 2) / Math.pow(cam.aspect, 0.62))) / DEG);
    const near = this.mode === 'pilot' ? 0.12 : 0.5;
    if (Math.abs(cam.fov - fov) > 0.01 || cam.near !== near) {
      cam.fov = fov;
      cam.near = near;
      cam.updateProjectionMatrix();
    }
    view.setFirstPerson(this.mode === 'pilot');
    const p = new THREE.Vector3(g.pos[0], g.pos[1], g.pos[2]);
    const flying = s.phase === 'fly';
    const size = g.flatSpan / 11.8;

    if (this.mode === 'pilot') {
      const eye = new THREE.Vector3(0, 0.27, 0.27).applyQuaternion(view.quaternion);
      view.hang(cam.position).add(eye);
      // The head stays more level than the body.
      const h = g.heading;
      const level = new THREE.Quaternion().setFromEuler(new THREE.Euler(clamp(g.pitch * 0.25, -0.3, 0.3), -h, -g.bank * 0.35, 'YXZ'));
      const want = view.quaternion.clone().slerp(level, 0.55);
      if (this.fresh) this.q.copy(want); else this.q.slerp(want, 1 - Math.exp(-9 * dt));
      this.shake = damp(this.shake, flying ? Math.min(1.5, s.rough) : 0, 2, dt);
      const t = s.time;
      const look = new THREE.Euler(this.pitch - 0.16 + this.shake * 0.006 * Math.sin(t * 13), this.yaw + this.shake * 0.004 * Math.sin(t * 9.1), 0, 'YXZ');
      cam.quaternion.copy(this.q).multiply(new THREE.Quaternion().setFromEuler(look));
      if (!flying && s.runSpeed > 0.5) cam.position.y += 0.035 * Math.sin(t * s.runSpeed * 3.4) * Math.min(1, s.runSpeed / 3);
      view.pilot.look(this.yaw, this.pitch);
      this.fresh = false;
      return;
    }
    view.pilot.look(clamp(-g.w[1] * 0.9, -0.7, 0.7) + 0, 0);

    if (this.mode === 'spectator') {
      const d = cam.position.distanceTo(p);
      this.spotAge += dt;
      if (this.fresh || d > 420 || (this.spotAge > 14 && d > 120)) {
        // Wait for the pilot somewhere ahead and to the side.
        const c = flying ? Math.atan2(g.vel[0], -g.vel[2]) : s.heading;
        const side = Math.sin(this.spotAge * 7.7 + g.pos[0]) > 0 ? 1 : -1;
        const ahead = flying ? 120 : 16, off = flying ? 45 : 9;
        this.spot.set(p.x + Math.sin(c) * ahead + Math.cos(c) * off * side, 0, p.z - Math.cos(c) * ahead + Math.sin(c) * off * side);
        const gy = this.heightAt(this.spot.x, this.spot.z);
        this.spot.y = Math.max(gy + 2.2, flying ? p.y - 18 : gy + 2.2);
        this.spotAge = 0;
      }
      cam.position.copy(this.spot);
      this.target.copy(p).add(new THREE.Vector3(0, 3, 0));
      cam.up.set(0, 1, 0);
      cam.lookAt(this.target);
      const zoomIn = clamp(60 / Math.max(20, d), 0.28, 1) / this.zoom;
      cam.fov = clamp(fov * zoomIn * 1.25, 7, 60);
      cam.updateProjectionMatrix();
      this.fresh = false;
      return;
    }

    // ---- follow and orbit
    const course = flying && Math.hypot(g.vel[0], g.vel[2]) > 3 ? lerpAngle(g.heading, Math.atan2(g.vel[0], -g.vel[2]), 0.35) : s.phase === 'fly' ? g.heading : s.heading;
    if (this.fresh) this.heading = course;
    this.heading += wrapPi(course - this.heading) * (1 - Math.exp(-(this.mode === 'orbit' ? 0 : 2.4) * dt));
    const lift = flying ? 3.1 * size : lerp(1.2, 3, smoothstep(1.2, 0.1, s.canopyPitch));
    this.target.set(p.x, p.y + lift, p.z);
    // Once down, a slow walk round the pilot until the wing, the field and the mountains are in the picture.
    this.stroll = s.phase === 'landed' && this.mode === 'chase' && !this.calm ? this.stroll + dt : 0;
    const walk = smoothstep(0, 6.5, this.stroll);
    if (walk) this.target.add(new THREE.Vector3(-Math.sin(s.heading) * 3 * walk, 0, Math.cos(s.heading) * 3 * walk));
    const dist = (flying ? 15.5 : 12.5) * size * this.zoom * (cam.aspect < 1 ? 1.12 : 1) * (1 + 0.15 * walk);
    const yaw = this.heading + (this.mode === 'orbit' ? Math.PI * 0.8 : 0) - this.yaw + 2.5 * walk;
    const el = clamp(0.2 - this.pitch + 0.06 * walk, -1.4, 1.45);
    const want = new THREE.Vector3(-Math.sin(yaw) * Math.cos(el), Math.sin(el), Math.cos(yaw) * Math.cos(el)).multiplyScalar(dist).add(this.target);
    // Tight in rotation, a touch loose in distance, so accelerations are felt.
    if (this.fresh) this.pos.copy(want).sub(p);
    const rel = want.sub(p);
    this.pos.lerp(rel, 1 - Math.exp(-7 * dt));
    cam.position.copy(p).add(this.pos);
    const floor = this.heightAt(cam.position.x, cam.position.z) + 1.1;
    if (cam.position.y < floor) cam.position.y = floor;
    let up = 0;
    while (up < 24 && cam.position.y < floor + 45 && this.blocked(cam.position.x, cam.position.y + up, cam.position.z)) up += 2;
    this.raise = damp(this.raise, up, up > this.raise ? 12 : 2.5, dt);
    cam.position.y += this.raise;
    cam.up.set(0, 1, 0);
    cam.lookAt(this.target);
    if (this.mode === 'chase' && flying) cam.rotateZ(-g.bank * 0.12);
    this.fresh = false;
  }
}

const lerpAngle = (a: number, b: number, t: number) => a + wrapPi(b - a) * t;
