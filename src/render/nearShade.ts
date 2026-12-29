/**
 * Shadows of trees and houses on the ground around the camera. They are drawn from above into
 * one picture that the terrain and the grass look up. The picture only changes when the camera
 * has moved on or something new has been built, so it costs next to nothing.
 */
import * as THREE from 'three';
import { shared, sharedMaterial } from './shared';

const TREE_VERT = /* glsl */ `
in vec3 position; // across -1..1, along 0..1
in vec4 sPos;     // x, z in the chunk, height, crown radius
in vec4 sGeo;     // ground slope x, z, 1 = cone 0 = round, strength
uniform mat4 modelViewMatrix;
out vec2 vQ;
out vec2 vCone;
void main() {
  float flatLen = length(uSunDir.xz);
  vec2 dir = -uSunDir.xz / max(flatLen, 1e-4);
  // where the shadow of the top meets the sloping ground
  float len = sPos.z * flatLen / max(uSunDir.y + dot(sGeo.xy, dir) * flatLen, 0.14 * flatLen + 0.02);
  float r = sPos.w;
  float along = mix(-r * 0.7, len + r * 0.35 * (1.0 - sGeo.z), position.y);
  vec2 p = sPos.xy + dir * along + vec2(-dir.y, dir.x) * position.x * r * 1.15;
  vQ = vec2(position.x * 1.15, along / max(len, 0.01));
  vCone = sGeo.zw;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p.x, 0.0, p.y, 1.0);
}
`;
const TREE_FRAG = /* glsl */ `
in vec2 vQ;
in vec2 vCone;
out vec4 fragColor;
void main() {
  float soft = 0.16 + 0.3 * clamp(vQ.y, 0.0, 1.0);
  float cone = smoothstep(soft, -soft, abs(vQ.x) - (1.0 - clamp(vQ.y, 0.0, 1.0)) * 0.95) * step(-0.12, vQ.y);
  float ball = smoothstep(1.12, 0.72, length(vec2(vQ.x, (vQ.y - 0.6) / 0.44)));
  float stem = smoothstep(0.14, 0.05, abs(vQ.x)) * step(0.0, vQ.y) * step(vQ.y, 0.5) * 0.7;
  fragColor = vec4(mix(max(ball, stem), cone, vCone.x) * vCone.y);
}
`;
const HOUSE_VERT = /* glsl */ `
in vec3 position; // unit box, y 0..1
in vec4 sPos;     // x, z in the tile, half length, half width
in vec4 sGeo;     // angle, height, ground slope x, z
uniform mat4 modelViewMatrix;
void main() {
  float flatLen = length(uSunDir.xz);
  vec2 dir = -uSunDir.xz / max(flatLen, 1e-4);
  float len = sGeo.y * flatLen / max(uSunDir.y + dot(sGeo.zw, dir) * flatLen, 0.14 * flatLen + 0.02);
  vec2 q = position.xz * sPos.zw;
  float c = cos(sGeo.x), s = sin(sGeo.x);
  vec2 p = sPos.xy + vec2(q.x * c - q.y * s, q.x * s + q.y * c) + dir * len * position.y;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p.x, 0.0, p.y, 1.0);
}
`;
const HOUSE_FRAG = /* glsl */ `
out vec4 fragColor;
void main() { fragColor = vec4(0.95); }
`;

const state = {
  depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide,
  blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
} as const;

export class NearShade {
  readonly scene = new THREE.Scene();
  /** Set when something was added or removed. */
  dirty = true;
  private readonly cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 1, 20000);
  private readonly target: THREE.WebGLRenderTarget;
  private readonly trees = sharedMaterial({ vertexShader: TREE_VERT, fragmentShader: TREE_FRAG, ...state });
  private readonly houses = sharedMaterial({ vertexShader: HOUSE_VERT, fragmentShader: HOUSE_FRAG, ...state });
  private readonly quad = new THREE.BufferAttribute(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0]), 3);
  private readonly box: THREE.BufferGeometry;
  private x = 1e9;
  private z = 1e9;
  private readonly sun = new THREE.Vector3();
  private wait = 0;

  /** @param size width of the picture on the ground, m */
  constructor(private readonly size: number, pixels: number) {
    this.target = new THREE.WebGLRenderTarget(pixels, pixels, { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    this.box = new THREE.BoxGeometry(2, 1, 2).translate(0, 0.5, 0);
  }

  private mesh(g: THREE.InstancedBufferGeometry, m: THREE.Material, a: number[], b: number[], x: number, z: number) {
    g.setAttribute('sPos', new THREE.InstancedBufferAttribute(new Float32Array(a), 4));
    g.setAttribute('sGeo', new THREE.InstancedBufferAttribute(new Float32Array(b), 4));
    g.instanceCount = a.length / 4;
    const o = new THREE.Mesh(g, m);
    o.position.set(x, 0, z);
    o.frustumCulled = false;
    this.scene.add(o);
    this.dirty = true;
    return o;
  }

  /** `a`: x, z, height, crown radius; `b`: slope x, slope z, shape, strength. */
  addTrees(a: number[], b: number[], x: number, z: number) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', this.quad);
    g.setIndex([0, 1, 2, 0, 2, 3]);
    return this.mesh(g, this.trees, a, b, x, z);
  }

  /** `a`: x, z, half length, half width; `b`: angle, height, slope x, slope z. */
  addHouses(a: number[], b: number[], x: number, z: number) {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', this.box.attributes.position);
    g.setIndex(this.box.index);
    return this.mesh(g, this.houses, a, b, x, z);
  }

  remove(m: THREE.Mesh) {
    this.scene.remove(m);
    m.geometry.deleteAttribute('position');
    m.geometry.setIndex(null);
    m.geometry.dispose();
    this.dirty = true;
  }

  render(r: THREE.WebGLRenderer, dt: number, x: number, z: number) {
    const s = shared.uSunDir.value;
    this.wait -= dt;
    if (s.y < 0.05) { shared.uNearRect.value.w = 0; return; }
    const moved = Math.hypot(x - this.x, z - this.z) > this.size * 0.07;
    if (!moved && this.sun.equals(s) && !(this.dirty && this.wait <= 0)) return;
    this.dirty = false;
    this.wait = 0.5;
    this.x = x; this.z = z;
    this.sun.copy(s);
    const c = this.cam, h = this.size / 2;
    c.left = -h; c.right = h; c.top = h; c.bottom = -h;
    c.position.set(x, 9000, z);
    c.up.set(0, 0, -1);
    c.lookAt(x, 0, z);
    c.updateProjectionMatrix();
    c.updateMatrixWorld();
    for (const o of this.scene.children) o.visible = Math.abs(o.position.x - x) < h + 2600 && Math.abs(o.position.z - z) < h + 2600;
    const old = r.getRenderTarget(), auto = r.autoClear, cc = new THREE.Color(), ca = r.getClearAlpha();
    r.getClearColor(cc);
    r.setRenderTarget(this.target);
    r.setClearColor(0x000000, 0);
    r.autoClear = true;
    r.render(this.scene, c);
    r.setRenderTarget(old);
    r.setClearColor(cc, ca);
    r.autoClear = auto;
    shared.uNearShade.value = this.target.texture;
    shared.uNearRect.value.set(x, z, 1 / this.size, 0.86);
  }

  dispose() {
    for (const o of [...this.scene.children]) this.remove(o as THREE.Mesh);
    this.target.dispose();
    this.trees.dispose();
    this.houses.dispose();
    this.box.dispose();
    shared.uNearRect.value.w = 0;
  }
}
