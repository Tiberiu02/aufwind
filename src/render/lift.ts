/** Optional aid: draws the rising air around the glider as drifting streaks. */
import * as THREE from 'three';
import { clamp01 } from '../core/math';
import type { Weather } from '../sim/weather';
import { sharedMaterial } from './shared';

const COUNT = 520, LIFE = 3.4, RANGE = 420;

const VERT = /* glsl */ `
in vec3 position;      // x: across, y: along 0..1
in vec4 aA;            // place relative to the origin, age 0..1
in vec4 aV;            // drift m/s, strength
uniform mat4 modelViewMatrix;
out float vA;
out float vX;
out vec3 vC;
void main() {
  float len = clamp(aV.w * 7.0, 4.0, 26.0);
  vec3 dir = normalize(aV.xyz + vec3(0.0, 0.6, 0.0));
  vec3 rel = (modelViewMatrix * vec4(aA.xyz, 1.0)).xyz * mat3(viewMatrix);
  vec3 side = normalize(cross(dir, normalize(rel)));
  float d = length(rel);
  rel += dir * (position.y - 0.5) * len + side * position.x * max(0.16, d * 0.0021);
  vX = position.x;
  vA = sin(aA.w * PI) * smoothstep(0.35, 1.4, aV.w) * smoothstep(12.0, 45.0, d) * (0.15 + 0.85 * position.y);
  vC = mix(vec3(0.75, 0.95, 0.55), vec3(1.0, 0.82, 0.05), smoothstep(0.6, 3.5, aV.w));
  gl_Position = project(rel);
}
`;
const FRAG = /* glsl */ `
in float vA;
in float vX;
in vec3 vC;
out vec4 fragColor;
void main() {
  fragColor = vec4(vC, vA * (1.0 - vX * vX));
}
`;

export class LiftView {
  readonly mesh: THREE.Mesh;
  private readonly a = new Float32Array(COUNT * 4);
  private readonly v = new Float32Array(COUNT * 4);
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly w = new Float64Array(3);
  private readonly mat: THREE.RawShaderMaterial;
  private next = 0;

  constructor() {
    this.geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.geo.setAttribute('aA', new THREE.InstancedBufferAttribute(this.a, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aV', new THREE.InstancedBufferAttribute(this.v, 4).setUsage(THREE.DynamicDrawUsage));
    this.geo.instanceCount = COUNT;
    this.mat = sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, transparent: true, depthWrite: false, side: THREE.DoubleSide });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    for (let i = 0; i < COUNT; i++) this.a[i * 4 + 3] = 2;
  }

  update(dt: number, weather: Weather, p: { x: number; y: number; z: number }) {
    const { a, v } = this;
    // Everything is stored relative to the mesh, which follows the glider in large steps.
    const m = this.mesh.position;
    if (Math.hypot(m.x - p.x, m.y - p.y, m.z - p.z) > 600) {
      const nx = Math.round(p.x), ny = Math.round(p.y), nz = Math.round(p.z);
      for (let i = 0; i < COUNT; i++) { a[i * 4] += m.x - nx; a[i * 4 + 1] += m.y - ny; a[i * 4 + 2] += m.z - nz; }
      m.set(nx, ny, nz);
    }
    for (let i = 0; i < COUNT; i++) {
      const o = i * 4;
      a[o] += v[o] * dt; a[o + 1] += v[o + 1] * dt; a[o + 2] += v[o + 2] * dt;
      a[o + 3] += dt / LIFE;
    }
    // Look for lift at a limited number of random places per frame.
    const near = weather.thermals.filter((t) => { const l = weather.lean(t, p.y); return t.active > 0.15 && p.y < t.top + 150 && Math.hypot(t.x + l.x - p.x, t.z + l.z - p.z) < 1500; });
    let tries = Math.ceil(clamp01(dt * 30) * 30);
    while (tries-- > 0) {
      const i = this.next = (this.next + 1) % COUNT, o = i * 4;
      if (a[o + 3] < 1) continue;
      const q = Math.random() * 6.283;
      let x: number, y: number, z: number;
      const t = near.length && Math.random() < 0.7 ? near[(Math.random() * near.length) | 0] : null;
      if (t) {
        y = Math.max(t.ground + 15, p.y + (Math.random() - 0.5) * 420);
        const l = weather.lean(t, y), r = t.radius * 0.95 * Math.sqrt(Math.random());
        x = t.x + l.x + Math.cos(q) * r; z = t.z + l.z + Math.sin(q) * r;
      } else {
        const r = 18 + RANGE * Math.sqrt(Math.random());
        x = p.x + Math.cos(q) * r; z = p.z + Math.sin(q) * r; y = p.y + (Math.random() - 0.55) * 300;
      }
      weather.windAt(x, y, z, this.w);
      if (this.w[1] < 0.45) { v[o + 3] = 0; continue; }
      a[o] = x - m.x; a[o + 1] = y - m.y; a[o + 2] = z - m.z; a[o + 3] = 0;
      v[o] = this.w[0]; v[o + 1] = this.w[1]; v[o + 2] = this.w[2]; v[o + 3] = this.w[1];
    }
    this.geo.attributes.aA.needsUpdate = this.geo.attributes.aV.needsUpdate = true;
  }

  dispose() {
    this.geo.dispose();
    this.mat.dispose();
  }
}
