/**
 * Movement of a calm hand. A critically damped spring, solved exactly for each picture: the same at every
 * frame rate, and its speed never jumps, however the goal does.
 */
import * as THREE from 'three';
import { wrapPi } from './math';

export class Spring {
  at = 0;
  speed = 0;
  private goal = 0;

  /**
   * @param rate how quickly it answers, 1/s; about 2 / rate seconds pass until it has caught up
   * @param lead 1 goes along with a goal in even motion, 0 trails it by 2 / rate seconds and is for goals that jump
   */
  constructor(public rate: number, private readonly lead = 0) {}

  /** Cut to where it would be, had it followed a goal that is now at `x` and moves on with `speed`. */
  set(x: number, speed = 0) {
    this.goal = x;
    this.speed = speed;
    return (this.at = x + this.rest(speed));
  }

  /** How far from an evenly moving goal it settles. */
  private rest(speed: number) {
    return (-2 * (1 - this.lead) * speed) / this.rate;
  }

  /** The goal is somewhere else without having moved there; with `along` this goes with it. */
  shift(d: number, along = false) {
    this.goal += d;
    if (along) this.at += d;
  }

  to(goal: number, dt: number) {
    if (dt <= 0) return this.at;
    const w = this.rate, u = (goal - this.goal) / dt, rest = this.rest(u);
    const e = this.at - this.goal - rest, c = this.speed - u + w * e, x = e + c * dt, k = Math.exp(-w * dt);
    this.goal = goal;
    this.speed = u + (c - w * x) * k;
    return (this.at = goal + rest + x * k);
  }

  /** The same for an angle, the short way round. */
  turn(goal: number, dt: number) {
    return this.to(this.goal + wrapPi(goal - this.goal), dt);
  }
}

const D = new THREE.Quaternion(), V = new THREE.Vector3();
/** The turn that leads from `b` to `a`, as axis times angle. */
function between(a: THREE.Quaternion, b: THREE.Quaternion, out: THREE.Vector3) {
  D.copy(b).invert().premultiply(a);
  if (D.w < 0) D.set(-D.x, -D.y, -D.z, -D.w);
  const s = Math.hypot(D.x, D.y, D.z);
  return out.set(D.x, D.y, D.z).multiplyScalar(s < 1e-9 ? 2 : (2 * Math.atan2(s, D.w)) / s);
}

/** The same for an attitude. */
export class SpringTurn {
  readonly at = new THREE.Quaternion();
  private readonly goal = new THREE.Quaternion();
  private readonly speed = new THREE.Vector3();
  private readonly e = new THREE.Vector3();
  private readonly u = new THREE.Vector3();
  private fresh = true;

  constructor(private readonly rate: number, private readonly lead = 0) {}

  cut() {
    this.fresh = true;
  }

  to(goal: THREE.Quaternion, dt: number) {
    const { at, e, u, speed, rate: w } = this;
    if (this.fresh) { at.copy(goal); this.goal.copy(goal); speed.set(0, 0, 0); this.fresh = false; return at; }
    if (dt <= 0) return at;
    between(goal, this.goal, u).divideScalar(dt);
    const k = Math.exp(-w * dt), rest = (-2 * (1 - this.lead)) / w;
    between(at, this.goal, e).addScaledVector(u, -rest);
    speed.sub(u).addScaledVector(e, w); // now the constant of the solution
    e.addScaledVector(speed, dt);
    speed.addScaledVector(e, -w).multiplyScalar(k).add(u);
    this.goal.copy(goal);
    const a = e.multiplyScalar(k).addScaledVector(u, rest).length();
    at.copy(goal);
    if (a > 1e-9) at.premultiply(D.setFromAxisAngle(V.copy(e).divideScalar(a), a));
    return at;
  }
}
