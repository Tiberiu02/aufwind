/**
 * The veil of light a lens puts over the picture when the sun shines into it. It disappears as
 * soon as the wing, a mountain or a cloud covers the sun; the graphics card itself is asked
 * whether anything of the sun is still visible.
 */
import * as THREE from 'three';
import { damp } from '../core/math';
import { shared, sharedMaterial } from './shared';

const DISC_VERT = /* glsl */ `
in vec3 position;
uniform float uFar;
void main() {
  vec3 a = normalize(cross(uSunDir, vec3(0.0, 1.0, 0.001))), b = cross(a, uSunDir);
  vec3 d = normalize(uSunDir + (a * position.x + b * position.y) * 0.0065);
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * d * 1000.0, 1.0);
  gl_Position = vec4(p.xy, uFar * p.w, p.w);
}
`;
const DISC_FRAG = /* glsl */ `
out vec4 c;
void main() { c = vec4(0.0); }
`;
const VEIL_VERT = /* glsl */ `
in vec3 position;
out vec2 vNdc;
void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.5, 1.0); }
`;
const VEIL_FRAG = /* glsl */ `
in vec2 vNdc;
uniform vec4 uTan;
uniform float uAmount;
out vec4 c;
void main() {
  vec3 d = normalize(vec3((vNdc + uTan.zw) * uTan.xy, -1.0)), s = mat3(viewMatrix) * uSunDir;
  float ang = acos(clamp(dot(d, s), -1.0, 1.0));
  vec2 q = s.z < -0.05 ? (vNdc + uTan.zw) * uTan.xy - s.xy / -s.z : vec2(1.0);
  float a = atan(q.y, q.x), r = length(q);
  // six soft rays from the iris, a tight halo and a wide veil
  float rays = pow(abs(cos(a * 3.0 + 0.4)), 40.0) * 0.6 + pow(abs(cos(a * 3.0 + 1.1)), 90.0) * 0.4;
  float g = 0.55 * exp(-ang * 26.0) + 0.17 * exp(-ang * 6.0) + 0.055 * exp(-ang * 1.7) + 0.30 * rays * exp(-r * 13.0);
  vec3 tint = uSunLight / max(max(uSunLight.r, uSunLight.g), max(uSunLight.b, 0.05));
  float dn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  c = vec4(mix(tint, vec3(1.0), 0.35) * g * uAmount + dn / 255.0, 1.0);
}
`;

export class Glare {
  readonly group = new THREE.Group();
  private readonly disc: THREE.Mesh;
  private readonly veil: THREE.Mesh;
  private readonly amount = { value: 0 };
  private readonly tan = { value: new THREE.Vector4(1, 1, 0, 0) };
  private readonly gl: WebGL2RenderingContext;
  private query: WebGLQuery | null = null;
  private asking = false;
  private seen = 0;
  /** Share of the sun that clouds let through; set from outside. */
  clear = 1;

  constructor(renderer: THREE.WebGLRenderer, reversed: boolean) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    const ring: number[] = [0, 0, 0], idx: number[] = [], n = 12;
    for (let i = 0; i < n; i++) { ring.push(Math.cos((i / n) * 6.2832), Math.sin((i / n) * 6.2832), 0); idx.push(0, i + 1, ((i + 1) % n) + 1); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(ring), 3));
    g.setIndex(idx);
    this.disc = new THREE.Mesh(g, sharedMaterial({ vertexShader: DISC_VERT, fragmentShader: DISC_FRAG, uniforms: { uFar: { value: reversed ? 0.0000001 : 0.9999999 } }, depthWrite: false, colorWrite: false, side: THREE.DoubleSide, transparent: true }));
    this.disc.renderOrder = 60;
    const gl = this.gl;
    this.disc.onBeforeRender = () => {
      this.query ??= gl.createQuery();
      if (this.query && !this.asking) { gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, this.query); this.asking = true; this.open = true; }
    };
    this.disc.onAfterRender = () => { if (this.open) { gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE); this.open = false; } };
    const t = new THREE.BufferGeometry();
    t.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    // "screen": brightens dark parts more than bright ones, never beyond white
    this.veil = new THREE.Mesh(t, sharedMaterial({ vertexShader: VEIL_VERT, fragmentShader: VEIL_FRAG, uniforms: { uTan: this.tan, uAmount: this.amount }, depthTest: false, depthWrite: false, transparent: true, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneMinusDstColorFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor }));
    this.veil.renderOrder = 61;
    for (const m of [this.disc, this.veil]) { m.frustumCulled = false; this.group.add(m); }
  }
  private open = false;

  update(dt: number, camera: THREE.PerspectiveCamera) {
    const { gl } = this, s = shared.uSunDir.value;
    if (this.query && this.asking && !this.open && gl.getQueryParameter(this.query, gl.QUERY_RESULT_AVAILABLE)) {
      this.seen = gl.getQueryParameter(this.query, gl.QUERY_RESULT) ? 1 : 0;
      this.asking = false;
    }
    const e = camera.matrixWorldInverse.elements, x = e[0] * s.x + e[4] * s.y + e[8] * s.z, y = e[1] * s.x + e[5] * s.y + e[9] * s.z, z = e[2] * s.x + e[6] * s.y + e[10] * s.z;
    const P = camera.projectionMatrix.elements, front = z < -0.05, u = (x * P[0]) / -z - P[8], v = (y * P[5]) / -z - P[9];
    this.tan.value.set(1 / P[0], 1 / P[5], P[8], P[9]);
    const inside = front && Math.abs(u) < 1.02 && Math.abs(v) < 1.02;
    this.disc.visible = inside;
    // Just outside the picture the sun still shines onto the lens; nobody can ask the card then.
    const lit = (inside ? this.seen : front ? shared.uSunSeen.value : 0) * this.clear * Math.min(1, Math.max(0, (s.y + 0.02) * 12));
    this.amount.value = damp(this.amount.value, lit, lit < this.amount.value ? 16 : 9, dt);
    this.veil.visible = this.amount.value > 0.01 && z < 0.25;
  }

  /** The graphics card has forgotten everything. */
  renew() {
    this.query = null;
    this.asking = this.open = false;
  }

  dispose() {
    if (this.query) this.gl.deleteQuery(this.query);
    this.disc.geometry.dispose();
    this.veil.geometry.dispose();
    (this.disc.material as THREE.Material).dispose();
    (this.veil.material as THREE.Material).dispose();
  }
}
