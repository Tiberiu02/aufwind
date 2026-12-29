/** Coloured smoke from canisters on the pilot's feet. The puffs drift with the wind they were left in, spread and thin out. */
import * as THREE from 'three';
import type { Recorder } from '../game/replay';
import type { Session } from '../game/session';
import type { Weather } from '../sim/weather';
import { sharedMaterial } from './shared';

/** Seconds a puff lasts, metres between puffs. */
const LIFE = 42, STEP = 0.34, COUNT = 1700;

const VERT = /* glsl */ `
in vec2 position;
in vec4 aPlace;  // where, and when it was left
in vec4 aDrift;  // wind there, and chance
in vec3 aColor;
uniform float uNow;
out vec2 vP;
out vec4 vC;
out float vSeed;
out vec3 vExt;
out vec3 vIns;
void main() {
  float age = uNow - aPlace.w, r = aDrift.w;
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  if (age < 0.0 || age > ${LIFE.toFixed(1)}) return;
  // eddies carry neighbouring puffs apart, slowly at first
  vec3 e = sin(aPlace.w * vec3(1.9, 2.3, 1.7) + vec3(0.0, 2.1, 4.2)) + 0.6 * sin(aPlace.w * vec3(4.7, 5.9, 5.1) + r * 2.0) + 1.3 * (fract(r * vec3(17.0, 57.0, 91.0)) - 0.5);
  vec3 rel = aPlace.xyz + aDrift.xyz * age + e * 0.068 * age * (0.35 + age / (age + 6.0)) - uCam;
  float size = 0.19 + 0.29 * sqrt(age) + 0.035 * age;
  vec3 f = normalize(rel), x = normalize(cross(f, vec3(0.0, 1.0, 0.0))), y = cross(x, f);
  float d = length(rel);
  rel += (x * position.x + y * position.y) * size;
  vP = position;
  vSeed = r;
  // the same smoke in a growing ball; never a wall right in front of the camera
  vC = vec4(aColor, 0.62 * exp(-age * 0.075) * smoothstep(${LIFE.toFixed(1)}, ${(LIFE - 8).toFixed(1)}, age) * smoothstep(0.6, 6.0, d) * smoothstep(0.0, 0.05, age));
  aerialThrough(rel, uSunSeen, vExt, vIns);
  gl_Position = project(rel);
}
`;
const FRAG = /* glsl */ `
in vec2 vP;
in vec4 vC;
in float vSeed;
in vec3 vExt;
in vec3 vIns;
out vec4 fragColor;
void main() {
  float r2 = dot(vP, vP);
  if (r2 > 1.0) discard;
  float n = texture(uDetail, vP * 0.09 + vec2(vSeed * 7.1, vSeed * 3.7)).a * 0.65 + texture(uDetail, vP * 0.23 + vec2(vSeed * 2.3, vSeed * 9.1)).a * 0.35;
  float a = (1.0 - r2) * (1.0 - r2) * clamp(0.35 + 1.5 * n, 0.0, 1.4);
  // a soft ball, lit from the sun's side and through
  vec3 s = mat3(viewMatrix) * uSunDir;
  float lit = 0.62 + 0.30 * dot(vP, s.xy) + 0.22 * max(-s.z, 0.0);
  vec3 c = vC.rgb * (uSunLight * lit * 0.62 + uAmbient * 0.95);
  fragColor = vec4(finish(c * vExt + vIns), min(1.0, a * vC.a));
}
`;

const lin = (hex: string) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };

export class Smoke {
  readonly mesh: THREE.Mesh;
  private readonly place = new Float32Array(COUNT * 4);
  private readonly drift = new Float32Array(COUNT * 4);
  private readonly tint = new Float32Array(COUNT * 3);
  private readonly attrs: THREE.InstancedBufferAttribute[];
  private readonly now = { value: 0 };
  private colors: number[][] = [[1, 1, 1]];
  private next = 0;
  private laid = 0;
  /** Moment and place of the last look at the pilot. */
  private last = -1e9;
  private readonly at = new THREE.Vector3();
  private readonly to = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly foot = new THREE.Vector3();
  private readonly w = new Float64Array(3);
  private rest = 0;

  constructor(colors: string[]) {
    this.colors = colors.map(lin);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.place.fill(-1e6);
    this.attrs = [new THREE.InstancedBufferAttribute(this.place, 4), new THREE.InstancedBufferAttribute(this.drift, 4), new THREE.InstancedBufferAttribute(this.tint, 3)];
    ['aPlace', 'aDrift', 'aColor'].forEach((n, i) => g.setAttribute(n, this.attrs[i].setUsage(THREE.DynamicDrawUsage)));
    g.instanceCount = 0;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
    this.mesh = new THREE.Mesh(g, sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { uNow: this.now }, transparent: true, depthWrite: false }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 18;
    this.mesh.visible = false;
  }

  clear() {
    this.place.fill(-1e6);
    this.laid = this.next = 0;
    this.last = -1e9;
    (this.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = 0;
    this.mesh.visible = false;
  }

  /** The pilot is here now; leaves smoke on the way since the last call. */
  trail(t: number, s: Session, weather: Weather, on: boolean) {
    const g = s.g, dt = t - this.last;
    this.now.value = t;
    this.last = t;
    this.q.set(g.q[0], g.q[1], g.q[2], g.q[3]);
    this.foot.set(0, g.pilotY - 0.42, -0.72).applyQuaternion(this.q);
    this.to.set(g.pos[0], g.pos[1], g.pos[2]).add(this.foot);
    if (on && s.phase === 'fly' && dt > 0 && dt < 0.6) {
      const way = this.to.distanceTo(this.at), first = this.next;
      let n = 0;
      if (way < 30) for (let d = STEP - this.rest; d <= way; d += STEP) { this.puff(t - dt * (1 - d / way), d / way, weather); n++; }
      this.rest = (this.rest + way) % STEP;
      if (n) this.send(first, n);
    }
    this.at.copy(this.to);
    this.mesh.visible = this.laid > 0 && (on || t - this.born < LIFE);
  }

  private born = -1e9;
  private puff(t: number, k: number, weather: Weather) {
    const i = this.next, side = i % 2 ? 0.14 : -0.14, x = new THREE.Vector3(side, 0, 0).applyQuaternion(this.q), p = this.place, d = this.drift, r = Math.random();
    this.next = (i + 1) % COUNT;
    this.laid = Math.min(COUNT, this.laid + 1);
    this.born = t;
    p[i * 4] = this.at.x + (this.to.x - this.at.x) * k + x.x; p[i * 4 + 1] = this.at.y + (this.to.y - this.at.y) * k + x.y; p[i * 4 + 2] = this.at.z + (this.to.z - this.at.z) * k + x.z; p[i * 4 + 3] = t;
    if (i % 8 === 0) weather.windAt(p[i * 4], p[i * 4 + 1], p[i * 4 + 2], this.w);
    d[i * 4] = this.w[0]; d[i * 4 + 1] = this.w[1] * 0.8 - 0.05; d[i * 4 + 2] = this.w[2]; d[i * 4 + 3] = r;
    const c = this.colors, f = (t / 1.6) % c.length, a = c[Math.floor(f)], b = c[(Math.floor(f) + 1) % c.length], m = Math.max(0, (f % 1) * 3 - 2);
    for (let n = 0; n < 3; n++) this.tint[i * 3 + n] = a[n] + (b[n] - a[n]) * m;
  }

  private send(first: number, n: number) {
    (this.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = this.laid;
    for (const a of this.attrs) {
      a.clearUpdateRanges();
      if (first + n <= COUNT) a.addUpdateRange(first * a.itemSize, n * a.itemSize);
      else { a.addUpdateRange(first * a.itemSize, (COUNT - first) * a.itemSize); a.addUpdateRange(0, (first + n - COUNT) * a.itemSize); }
      a.needsUpdate = true;
    }
  }

  /** For the replay: the trail as it was `t` seconds into the recording. Leaves the session at that moment. */
  replay(t: number, rec: Recorder, s: Session, weather: Weather) {
    const dt = t - this.last;
    if (dt >= 0 && dt < 0.5) { this.trail(t, s, weather, rec.smokeAt(t)); return; }
    this.clear();
    if (rec.smoked) {
      const from = Math.max(0, t - LIFE), send = this.send;
      this.send = () => {};
      for (let u = from; u < t; u += 0.05) if (rec.smokeAt(u)) { rec.restore(u, s); this.trail(u, s, weather, true); }
      this.send = send;
      for (const a of this.attrs) { a.clearUpdateRanges(); a.needsUpdate = true; }
      (this.mesh.geometry as THREE.InstancedBufferGeometry).instanceCount = this.laid;
      rec.restore(t, s);
    }
    this.trail(t, s, weather, rec.smokeAt(t));
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
