/** Three pilots in the race, at bronze, silver and gold pace, so that there is somebody to beat. */
import * as THREE from 'three';
import { DEG, G, clamp, damp, wrapPi } from '../core/math';
import { solidMaterial } from '../render/objects';
import { lin } from '../render/sdf';
import { gliderGeometry } from './traffic';

const STEP = 0.25, SPEED = 10.4, TURN = 25 * DEG;

export interface Way {
  /** x, y, z, heading, bank and metres still to fly, for every quarter of a second. */
  v: Float32Array;
  n: number;
  /** Seconds to the goal. */
  finish: number;
}

export interface Course {
  launch: { x: number; z: number };
  heading: number;
  /** Heights of launch and goal. */
  h0: number;
  goal: number;
  points: { x: number; z: number; r: number }[];
  ground(x: number, z: number): number;
  /** Flown in the lift along a slope instead of gliding down. */
  soar: boolean;
}

/** Flies the course in the time asked for. Who has time to spare circles in a thermal on the way. */
export function flyCourse(c: Course, seconds: number, side: number): Way {
  const first = run(c, side, SPEED, 0);
  let way = first;
  if (first.finish > seconds) way = run(c, side, (SPEED * first.finish) / seconds, 0);
  else {
    const n = c.soar ? 0 : Math.round((seconds - first.finish) / ((2 * Math.PI * SPEED) / (G * Math.tan(TURN))));
    way = n ? run(c, side, SPEED, n) : first;
  }
  // what is left is a matter of a slightly faster or slower wing
  const k = way.finish / seconds, m = Math.floor((way.n - 1) / k), out = new Float32Array(m * 6);
  for (let i = 0; i < m; i++) {
    const f = i * k, a = Math.floor(f), t = f - a, p = a * 6, q = Math.min(way.n - 1, a + 1) * 6;
    for (let j = 0; j < 6; j++) out[i * 6 + j] = j === 3 ? way.v[p + 3] + wrapPi(way.v[q + 3] - way.v[p + 3]) * t : way.v[p + j] + (way.v[q + j] - way.v[p + j]) * t;
  }
  return { v: out, n: m, finish: seconds };
}

function run(c: Course, side: number, speed: number, circles: number): Way {
  const { launch: L, points } = c, sh = Math.sin(c.heading), ch = -Math.cos(c.heading), rows: number[] = [];
  // they come from behind, past both sides of the one who takes off
  let x = L.x - sh * 70 - ch * side * 24, z = L.z - ch * 70 + sh * side * 24, heading = c.heading, bank = 0, at = 0, flown = 0, turned = 0, left = circles * 2 * Math.PI, finish = 0, lift = 0;
  const all = (() => { let d = 0, px = x, pz = z; for (const p of points) { d += Math.max(0, Math.hypot(p.x - px, p.z - pz)); px = p.x; pz = p.z; } return d; })();
  for (let i = 0; i < 16000; i++) {
    const p = points[Math.min(at, points.length - 1)], d = Math.hypot(p.x - x, p.z - z);
    if (at < points.length && d < p.r * 0.86) { at++; if (at === points.length) finish = i * STEP; }
    let rest = 0;
    if (at < points.length) { let px = x, pz = z; for (let k = at; k < points.length; k++) { rest += Math.max(0, Math.hypot(points[k].x - px, points[k].z - pz) - points[k].r); px = points[k].x; pz = points[k].z; } }
    let want: number;
    const circling = left > 0 && flown > all * 0.38 && at < points.length;
    if (circling) want = side * TURN;
    else if (at >= points.length) want = side * TURN * 0.8;
    else want = clamp(wrapPi(Math.atan2(points[at].x - x, -(points[at].z - z)) - heading) * 1.1, -TURN, TURN);
    bank = damp(bank, want, 1.6, STEP);
    const w = (G * Math.tan(bank)) / speed;
    heading = wrapPi(heading + w * STEP);
    if (circling) { left -= Math.abs(w) * STEP; turned += STEP; lift = turned; } else flown += speed * STEP;
    x += Math.sin(heading) * speed * STEP; z -= Math.cos(heading) * speed * STEP;
    rows.push(x, circling ? 1 : 0, z, heading, bank, rest);
    if (finish && i * STEP > finish + 150) break;
  }
  const v = Float32Array.from(rows), n = v.length / 6, end = Math.round((finish || n * STEP) / STEP);
  // ---- height: an even glide to a little above the goal, plus what the thermal gave
  let dist = 0;
  const total = Math.max(1, flown), up = Math.min(260, lift * 1.3);
  let gained = 0, since = 0;
  for (let i = 0; i < n; i++) {
    const o = i * 6, circling = v[o + 1] === 1;
    if (circling) gained = Math.min(up, gained + 1.3 * STEP); else { dist += speed * STEP; if (gained > 0) since += speed * STEP; }
    const f = clamp(dist / total, 0, 1), over = gained * (1 - clamp(since / Math.max(1, total * 0.62), 0, 1));
    v[o + 1] = i >= end ? v[(end - 1) * 6 + 1] - (i - end + 1) * STEP * 1.5 : c.soar ? c.h0 + 26 + 8 * Math.sin(i * 0.031 + side) : c.h0 + 14 + (c.goal + 60 - c.h0 - 14) * f + over;
  }
  // never closer to the ground than a careful pilot would, and never steeper than a wing can
  for (let i = 0; i < n; i++) { const o = i * 6, room = i >= end ? 1.4 : Math.min(c.soar ? 22 : 45, 12 + i * STEP * 1.2); v[o + 1] = Math.max(v[o + 1], c.ground(v[o], v[o + 2]) + room); }
  for (let i = end - 2; i >= 0; i--) v[i * 6 + 1] = Math.max(v[i * 6 + 1], v[(i + 1) * 6 + 1] - 1.4 * STEP);
  for (let i = 1; i < n; i++) v[i * 6 + 1] = Math.max(v[i * 6 + 1], v[(i - 1) * 6 + 1] - 3.2 * STEP);
  return { v, n, finish: finish || n * STEP };
}

export const RIVALS = [{ name: 'bronze', color: '#b8622a' }, { name: 'silver', color: '#d3dade' }, { name: 'gold', color: '#f0b400' }] as const;

export class Rivals {
  readonly mesh: THREE.InstancedMesh;
  readonly ways: Way[];
  /** Metres each has still to fly, bronze first. */
  readonly left = [0, 0, 0];
  /** For the map. */
  readonly positions = RIVALS.map(() => ({ x: 0, z: 0 }));
  private readonly m = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly p = new THREE.Vector3();
  private readonly s = new THREE.Vector3();

  constructor(course: Course, levels: readonly number[]) {
    this.ways = levels.map((t, i) => flyCourse(course, t, i === 1 ? -1 : 1 + i * 0.35));
    const g = gliderGeometry(), tint = new Float32Array(RIVALS.flatMap((r) => [...lin(r.color), 1]));
    g.setAttribute('aTint', new THREE.InstancedBufferAttribute(tint, 4));
    this.mesh = new THREE.InstancedMesh(g, solidMaterial({ instanced: true, side: THREE.DoubleSide }), RIVALS.length);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** @param t seconds since the player took off */
  update(t: number, cam: THREE.Vector3) {
    this.mesh.visible = t > 0;
    this.ways.forEach((w, k) => {
      const f = clamp(t / STEP, 0, w.n - 1.001), i = Math.floor(f), u = f - i, a = i * 6, b = a + 6, v = w.v, at = (j: number) => v[a + j] + (v[b + j] - v[a + j]) * u;
      this.p.set(at(0), at(1) + 0.3 * Math.sin(t * 0.9 + k * 2), at(2));
      this.left[k] = at(5);
      this.positions[k].x = this.p.x; this.positions[k].z = this.p.z;
      this.e.set(0.02 * Math.sin(t * 1.3 + k), -(v[a + 3] + wrapPi(v[b + 3] - v[a + 3]) * u), -at(4), 'YXZ');
      const d = this.p.distanceTo(cam);
      this.m.compose(this.p, this.q.setFromEuler(this.e), this.s.setScalar(1 + clamp((d - 500) / 3500, 0, 1)));
      this.mesh.setMatrixAt(k, this.m);
    });
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Place among the four, and what separates one from the pilot ahead, or from the next one behind. */
  standing(mine: number, dist: (m: number) => string): string {
    const gap = (m: number) => dist(m < 1000 ? Math.max(10, Math.round(m / 10) * 10) : m);
    const ahead = this.left.map((d, i) => ({ d, i })).filter((r) => r.d < mine).sort((a, b) => b.d - a.d), place = ahead.length + 1;
    if (ahead.length) return `${['', '1st', '2nd', '3rd', '4th'][place]}, ${RIVALS[ahead[0].i].name} ${gap(mine - ahead[0].d)} ahead`;
    const next = [...this.left].sort((a, b) => a - b)[0];
    return `1st, ${gap(next - mine)} in front`;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}
