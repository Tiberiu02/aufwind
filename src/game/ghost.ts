/** Your own best flight over a course, flying along as a pale glider. */
import * as THREE from 'three';
import { clamp } from '../core/math';
import { sharedMaterial } from '../render/shared';
import { gliderGeometry } from './traffic';
import type { Session } from './session';

/** Frames a second, and 16-bit values per frame: position in half metres from launch, attitude. */
export const RATE = 4, SIZE = 7;

export const pack = (a: Int16Array) => { const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192)); return btoa(s); };
export const unpack = (s: string) => { const t = atob(s), b = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i); return new Int16Array(b.buffer); };

/** Writes down where the glider is, light enough to keep in the browser. */
export class GhostWriter {
  private readonly v: number[] = [];
  private next = 0;

  constructor(private readonly origin: { x: number; y: number; z: number }) {}

  /** @param t seconds since take-off */
  update(t: number, s: Session) {
    if (s.phase !== 'fly' || t < this.next || this.v.length > SIZE * RATE * 1500) return;
    this.next = this.v.length / SIZE / RATE + 1 / RATE;
    const g = s.g, o = this.origin, i16 = (x: number) => Math.round(clamp(x, -32767, 32767));
    this.v.push(i16((g.pos[0] - o.x) * 2), i16((g.pos[1] - o.y) * 2), i16((g.pos[2] - o.z) * 2), i16(g.q[0] * 32767), i16(g.q[1] * 32767), i16(g.q[2] * 32767), i16(g.q[3] * 32767));
  }

  get text() {
    return pack(Int16Array.from(this.v));
  }
}

const VERT = /* glsl */ `
in vec3 position;
in vec3 normal;
uniform mat4 modelMatrix;
out vec3 vN;
out vec3 vV;
out vec3 vExt;
out vec3 vIns;
void main() {
  vec3 rel = (modelMatrix * vec4(position, 1.0)).xyz - uCam;
  vN = mat3(modelMatrix) * normal;
  vV = rel;
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;
const FRAG = /* glsl */ `
in vec3 vN;
in vec3 vV;
in vec3 vExt;
in vec3 vIns;
out vec4 fragColor;
void main() {
  vec3 n = normalize(vN), v = normalize(vV);
  float rim = pow(1.0 - abs(dot(n, v)), 1.5), d = length(vV);
  vec3 c = mix(vec3(0.55, 0.8, 1.0), vec3(1.0), rim) * (0.35 + 0.8 * dot(uSunLight + uAmbient, vec3(0.33)));
  // fades where it would be in the way
  fragColor = vec4(finish(c * vExt + vIns), (0.32 + 0.45 * rim) * smoothstep(6.0, 22.0, d));
}
`;

export class Ghost {
  readonly mesh: THREE.Mesh;
  private readonly v: Int16Array;
  readonly length: number;
  private readonly a = new THREE.Quaternion();

  constructor(text: string, private readonly origin: { x: number; y: number; z: number }) {
    this.v = unpack(text);
    this.length = Math.floor(this.v.length / SIZE) / RATE;
    this.mesh = new THREE.Mesh(gliderGeometry(), sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 14;
    this.mesh.visible = false;
  }

  /** @param t seconds since take-off; returns how far it is from a point, or null when it is not there */
  update(t: number, x: number, z: number): number | null {
    const f = t * RATE, i = Math.floor(f), n = this.v.length / SIZE;
    this.mesh.visible = t > 0 && i + 1 < n;
    if (!this.mesh.visible) return null;
    const v = this.v, o = i * SIZE, p = o + SIZE, k = f - i, m = this.mesh, e = this.origin;
    m.position.set(e.x + (v[o] + (v[p] - v[o]) * k) / 2, e.y + (v[o + 1] + (v[p + 1] - v[o + 1]) * k) / 2 - 0.4, e.z + (v[o + 2] + (v[p + 2] - v[o + 2]) * k) / 2);
    m.quaternion.set(v[o + 3], v[o + 4], v[o + 5], v[o + 6]).normalize().slerp(this.a.set(v[p + 3], v[p + 4], v[p + 5], v[p + 6]).normalize(), k);
    return Math.hypot(m.position.x - x, m.position.z - z);
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
