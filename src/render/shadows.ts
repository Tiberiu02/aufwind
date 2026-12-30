/**
 * Shadows cast by the sun, in two square maps around the viewer: a sharp one for the ground right
 * below and a wide one. What casts them stands still, so a map is only drawn again after the
 * viewer has moved on or something was built, and costs almost nothing in between.
 */
import * as THREE from 'three';
import { smoothstep } from '../core/math';
import { shared, sharedMaterial } from './shared';

const CAST = /* glsl */ `
uniform vec3 uCastAt;    // middle of the map
uniform vec4 uCastSize;  // 1 / half width, 1 / depth range, reversed depth
vec4 castAt(vec3 world) {
  vec3 p = world - uCastAt;
  float d = 0.5 - dot(p, uSunDir) * uCastSize.y * 0.5; // 0 towards the sun, 1 away from it
  return vec4(dot(p, uSunRight) * uCastSize.x, dot(p, uSunUp) * uCastSize.x, uCastSize.z > 0.5 ? 1.0 - clamp(d, 0.0, 1.0) : clamp(d, 0.0, 1.0) * 2.0 - 1.0, 1.0);
}
`;

const TREE_VERT = /* glsl */ `
layout(location = 0) in vec2 corner;
layout(location = 1) in vec4 iPos;
layout(location = 2) in vec4 iTint;
layout(location = 3) in vec4 iMore;
uniform vec3 uBase; // corner of the map tile
uniform float uRadius[8];
out vec3 vUv;
${CAST}
void main() {
  float H = iPos.w, rnd = iTint.a;
  int sp = int(iMore.z * 255.0 + 0.5);
  float rad = uRadius[sp] * H * iMore.x * 2.0;
  vec3 centre = iPos.xyz + uBase + vec3(0.0, H * 0.5, 0.0);
  float el = asin(clamp(uSunDir.y, 0.0, 1.0)), row = floor(el / (PI * 0.5) * 7.0 + 0.5), er = row / 7.0 * PI * 0.5;
  float az = atan(uSunDir.x, uSunDir.z + 1e-5), col = mod(floor((az - rnd * 6.2831853) / 6.2831853 * 8.0 + 0.5), 8.0);
  float hx = rad * 1.05, hy = (H * 0.5 * cos(er) + rad * sin(er)) * 1.05;
  vUv = vec3((vec2(col, row) + 0.5 + corner * 0.49) / 8.0, float(sp));
  gl_Position = castAt(centre + uSunRight * corner.x * hx + uSunUp * corner.y * hy);
}
`;
const TREE_FRAG = /* glsl */ `
precision highp sampler2DArray;
in vec3 vUv;
uniform sampler2DArray uAlb;
out vec4 fragColor;
void main() {
  if (texture(uAlb, vUv).a < 0.36) discard;
  fragColor = vec4(1.0);
}
`;
const SOLID_VERT = /* glsl */ `
in vec3 position;
uniform mat4 modelMatrix;
#ifdef INSTANCED
in mat4 instanceMatrix;
#endif
${CAST}
void main() {
  vec4 p = vec4(position, 1.0);
#ifdef INSTANCED
  p = instanceMatrix * p;
#endif
  gl_Position = castAt((modelMatrix * p).xyz);
}
`;
const SOLID_FRAG = /* glsl */ `
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
`;

interface Cascade {
  half: number;
  range: number;
  target: THREE.WebGLRenderTarget;
  at: THREE.Vector3;
  valid: boolean;
  /** Drawn at least once, so its texture exists on the card. */
  made: boolean;
  age: number;
  stale: boolean;
}

export class SunShadows {
  readonly scene = new THREE.Scene();
  readonly solid: THREE.RawShaderMaterial;
  private readonly many: THREE.RawShaderMaterial;
  private tree: THREE.RawShaderMaterial | null = null;
  private readonly cascades: Cascade[];
  private readonly uAt = { value: new THREE.Vector3() };
  private readonly uSize = { value: new THREE.Vector4() };
  private readonly sun = new THREE.Vector3();
  private readonly cam = new THREE.OrthographicCamera(); // the shaders place everything themselves
  private readonly reversed: boolean;
  /** The map being drawn right now: its middle, and how far from it things still cast shadows into it. */
  readonly now = { x: 0, z: 0, reach: 0 };

  constructor(private readonly renderer: THREE.WebGLRenderer, spec: { half: number; pixels: number }[]) {
    this.reversed = renderer.capabilities.reversedDepthBuffer;
    this.solid = sharedMaterial({ vertexShader: SOLID_VERT, fragmentShader: SOLID_FRAG, side: THREE.DoubleSide, uniforms: { uCastAt: this.uAt, uCastSize: this.uSize } });
    this.many = sharedMaterial({ vertexShader: SOLID_VERT, fragmentShader: SOLID_FRAG, side: THREE.DoubleSide, defines: { INSTANCED: 1 }, uniforms: { uCastAt: this.uAt, uCastSize: this.uSize } });
    this.cascades = spec.map(({ half, pixels }) => {
      const depth = new THREE.DepthTexture(pixels, pixels, THREE.UnsignedIntType);
      depth.format = THREE.DepthFormat;
      depth.compareFunction = this.reversed ? THREE.GreaterEqualCompare : THREE.LessEqualCompare;
      depth.minFilter = depth.magFilter = THREE.LinearFilter;
      const target = new THREE.WebGLRenderTarget(pixels, pixels, { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthTexture: depth, depthBuffer: true, generateMipmaps: false });
      return { half, range: half + 1100, target, at: new THREE.Vector3(1e9, 0, 0), valid: false, made: false, age: 9, stale: true };
    });
  }

  /** Material for the trees of a forest, from the same pictures that are drawn. */
  treeMaterial(albedo: THREE.Texture, radii: Float32Array) {
    this.tree?.dispose();
    this.tree = sharedMaterial({ vertexShader: TREE_VERT, fragmentShader: TREE_FRAG, side: THREE.DoubleSide, uniforms: { uAlb: { value: albedo }, uRadius: { value: radii }, uCastAt: this.uAt, uCastSize: this.uSize, uBase: { value: new THREE.Vector3() } } });
    return this.tree;
  }

  /** Animals and people: the same shapes in the same places. Call what comes back after moving them. */
  cast(of: THREE.InstancedMesh) {
    const m = new THREE.InstancedMesh(of.geometry, this.many, 1);
    m.instanceMatrix = of.instanceMatrix;
    m.count = 0;
    m.frustumCulled = false;
    this.scene.add(m);
    return () => { m.count = of.count; };
  }

  /** Something that casts shadows was built or removed. */
  touch() {
    for (const c of this.cascades) c.stale = true;
  }

  /** The graphics card has forgotten everything. */
  renew() {
    for (const c of this.cascades) { c.valid = c.made = false; c.stale = true; }
  }

  /** What was built since the last map shall be in it with the next picture. */
  hurry() {
    for (const c of this.cascades) c.age = 9;
  }

  /**
   * @param ground the point on the ground that matters most: below and a little ahead
   * @param above height of the viewer over it
   * @param busy the card already has something big to do in this picture: redraw a moment later if that does no harm
   */
  update(dt: number, cam: THREE.Vector3, ground: THREE.Vector3, above: number, busy = false) {
    const s = shared.uSunDir.value, r = this.renderer;
    if (s.y < 0.04) { shared.uShadowR.value.z = 0; return; }
    const turned = !this.sun.equals(s);
    if (turned) {
      this.sun.copy(s);
      // the same axes as the pictures of the trees have
      const right = shared.uSunRight.value.set(s.z + 1e-5, 0, -s.x).normalize();
      shared.uSunUp.value.crossVectors(s, right);
    }
    let drawn = false;
    this.cascades.forEach((c, k) => {
      c.age += dt;
      if (k === 0 && this.cascades.length > 1 && above > c.half * 1.6) { c.valid = false; return; }
      const way = c.at.distanceTo(ground), moved = way > c.half * 0.14;
      if (busy && c.valid && !turned && way < c.half * 0.24) return;
      if (!turned && c.valid && !moved && !(c.stale && c.age > 0.7)) return;
      if (drawn && c.valid && !turned) return; // one map per picture
      drawn = true;
      // Whole texels as the sun sees them, or every shadow would shift a little each time the map is drawn again.
      const texel = (c.half * 2) / c.target.width, right = shared.uSunRight.value, up = shared.uSunUp.value;
      const u = Math.round(ground.dot(right) / texel) * texel, v = Math.round(ground.dot(up) / texel) * texel, w = ground.dot(s);
      c.at.set(right.x * u + up.x * v + s.x * w, right.y * u + up.y * v + s.y * w, right.z * u + up.z * v + s.z * w);
      this.uAt.value.copy(c.at);
      this.uSize.value.set(1 / c.half, 1 / c.range, this.reversed ? 1 : 0, 0);
      const old = r.getRenderTarget(), auto = r.autoClear;
      const reach = c.half * 1.5;
      this.now.x = c.at.x; this.now.z = c.at.z; this.now.reach = reach + 200 / Math.max(0.2, s.y);
      for (const o of this.scene.children) { const m = o.userData as { x?: number; z?: number; r?: number }; o.visible = m.x === undefined || Math.hypot(m.x - c.at.x, m.z! - c.at.z) < reach + m.r! + 400 / Math.max(0.2, s.y) * 0.5; }
      r.setRenderTarget(c.target);
      r.autoClear = true;
      r.render(this.scene, this.cam);
      r.setRenderTarget(old);
      r.autoClear = auto;
      c.valid = c.made = true; c.stale = false; c.age = 0;
    });
    const [a, b] = this.cascades.length > 1 ? this.cascades : [this.cascades[0], this.cascades[0]];
    shared.uShadowA.value.set(cam.x - a.at.x, cam.y - a.at.y, cam.z - a.at.z, a.valid && a !== b ? 1 / a.half : 0);
    shared.uShadowB.value.set(cam.x - b.at.x, cam.y - b.at.y, cam.z - b.at.z, b.valid ? 1 / b.half : 0);
    shared.uShadowR.value.set(1 / a.range, 1 / b.range, 2 - smoothstep(1.2, 1.55, above / a.half), this.reversed ? 1 : 0);
    shared.uShadowT.value.set((2 * a.half) / a.target.width, (2 * b.half) / b.target.width, 1 / a.target.width, 1 / b.target.width);
    shared.uShadow0.value = a.made ? a.target.depthTexture! : noShadow;
    shared.uShadow1.value = b.made ? b.target.depthTexture! : noShadow;
  }

  dispose() {
    shared.uShadowR.value.z = 0;
    shared.uShadow0.value = shared.uShadow1.value = noShadow;
    for (const c of this.cascades) { c.target.depthTexture?.dispose(); c.target.dispose(); }
    this.solid.dispose();
    this.many.dispose();
    this.tree?.dispose();
  }
}

const noShadow = shared.uShadow0.value;
