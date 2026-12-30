/** Sky dome, sun and light. Asks a worker for a new sky table whenever the light has changed enough. */
import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import { SKY_H, SKY_W, computeSky, type SkyRequest, type SkyResult } from '../world/atmosphere';
import { shared, sharedMaterial } from './shared';

const VERT = /* glsl */ `
in vec3 position;
out vec2 vNdc;
void main() {
  vNdc = position.xy;
  gl_Position = vec4(position.xy, FAR_Z, 1.0);
}
`;
const FRAG = /* glsl */ `
in vec2 vNdc;
uniform vec4 uTan;
uniform float uCirrus;
out vec4 fragColor;
void main() {
  vec3 v = vec3((vNdc + uTan.zw) * uTan.xy, -1.0);
  vec3 d = normalize(v * mat3(viewMatrix)); // transpose = inverse rotation
  vec3 c = skyRadiance(d);
  // thin high cloud, drawn on a shell 9 km up: patches, combed into fibres by the wind up there
  if (d.y > 0.02 && uCirrus > 0.0) {
    vec2 p = d.xz / (d.y + 0.08) * 0.09 + cameraPosition.xz * 1e-6 + uTime * 2e-5;
    p = vec2(p.x * 0.94 + p.y * 0.34, p.y * 0.94 - p.x * 0.34);
    vec2 q = p + vec2(0.0, 0.012) * (texture(uDetail, p * vec2(0.5, 0.2)).b - 0.5);
    float patches = smoothstep(0.46, 0.80, texture(uDetail, q * vec2(0.55, 0.40) + 0.2).b * 0.7 + texture(uDetail, q * vec2(1.7, 0.8)).b * 0.3);
    float fibre = texture(uDetail, q * vec2(0.9, 8.0)).b * 0.55 + texture(uDetail, q * vec2(2.3, 21.0) + 0.4).b * 0.45;
    float a = patches * mix(0.25, 1.35, smoothstep(0.30, 0.75, fibre)) * uCirrus * smoothstep(0.02, 0.25, d.y), toSun = max(dot(d, uSunDir), 0.0);
    c = c * (1.0 - 0.22 * a) + (uSunLight * (0.20 + 0.10 * toSun * toSun + 0.55 * pow(toSun, 14.0)) + uAmbient * 0.15) * a;
  }
  float cs = dot(d, uSunDir);
  float disc = smoothstep(0.99994, 0.99997, cs);
  vec3 sun = uSunLight / max(max(uSunLight.r, uSunLight.g), max(uSunLight.b, 0.05));
  float up = smoothstep(-0.012, 0.004, d.y);
  c += sun * up * (disc * 40.0 + 0.55 * pow(max(cs, 0.0), 1800.0) + 0.05 * pow(max(cs, 0.0), 90.0)) / max(uExposure, 0.2);
  if (uFog.z > 0.0) {
    vec3 ext = vec3(1.0), ins = vec3(0.0);
    fogged(d * 90000.0, ext, ins);
    float far = exp(-length(gFogAt - uCam) * 2.5e-5);
    if (gFogShare > 0.0) c = mix(c, c * ext + ins, d.y < 0.0 && uCam.y > uFog.x ? far : 1.0);
  }
  // ordered noise hides banding in the smooth gradient
  float dn = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  fragColor = vec4(finish(c) + dn / 255.0, 1.0);
}
`;

const REF = 0.81; // sun + sky on level ground at clear noon, in table units

export class Sky {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.RawShaderMaterial;
  private readonly worker: Worker;
  private readonly tex: THREE.DataTexture;
  private readonly half = new Uint16Array(SKY_W * SKY_H * 4);
  private last: SkyRequest | null = null;
  private busy = false;
  readonly sunDir = new THREE.Vector3(0.3, 0.8, 0.5);
  /** Colour of light near the horizon, for clouds and the interface. */
  readonly horizon = new THREE.Vector3(0.5, 0.6, 0.8);
  ready = false;
  haze = 6;

  constructor(reversed: boolean) {
    this.tex = new THREE.DataTexture(this.half, SKY_W, SKY_H, THREE.RGBAFormat, THREE.HalfFloatType);
    this.tex.magFilter = this.tex.minFilter = THREE.LinearFilter;
    this.tex.wrapS = this.tex.wrapT = THREE.ClampToEdgeWrapping;
    shared.uSky.value = this.tex;
    this.mat = sharedMaterial({
      vertexShader: `#define FAR_Z ${reversed ? '0.0' : '1.0'}\n` + VERT,
      fragmentShader: FRAG,
      uniforms: { uTan: { value: new THREE.Vector4(1, 1, 0, 0) }, uCirrus: { value: 0.5 } },
      depthWrite: false,
      depthTest: true,
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.mesh.onBeforeRender = (_r, _s, cam) => {
      const e = cam.projectionMatrix.elements;
      this.mat.uniforms.uTan.value.set(1 / e[0], 1 / e[5], e[8], e[9]);
      this.mat.uniformsNeedUpdate = true;
    };
    this.worker = new Worker(new URL('../workers/sky.worker.ts', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e: MessageEvent<SkyResult>) => { this.busy = false; this.apply(e.data); };
  }

  set cirrus(v: number) {
    this.mat.uniforms.uCirrus.value = v;
  }

  setSun(x: number, y: number, z: number) {
    this.sunDir.set(x, y, z).normalize();
    // Light sources for the ground never come from below; dusk light is all ambient.
    shared.uSunDir.value.copy(this.sunDir);
  }

  /** Call every frame; recomputes only when sun, altitude or haze moved noticeably. */
  update(altitude: number) {
    shared.uHaze.value.set(4.44e-6 * this.haze, 1 / 1200);
    if (this.busy) return;
    const req: SkyRequest = { sunY: this.sunDir.y, altitude: clamp(altitude, 50, 9000), haze: this.haze };
    const l = this.last;
    if (l && Math.abs(l.sunY - req.sunY) < 0.004 && Math.abs(l.altitude - req.altitude) < 260 && l.haze === req.haze) return;
    this.last = req;
    this.busy = true;
    this.worker.postMessage(req);
  }

  /** Immediate version for the first frame. */
  computeNow(altitude: number) {
    const req: SkyRequest = { sunY: this.sunDir.y, altitude: clamp(altitude, 50, 9000), haze: this.haze };
    this.last = req;
    this.apply(computeSky(req));
  }

  private apply(r: SkyResult) {
    for (let i = 0; i < r.lut.length; i++) this.half[i] = THREE.DataUtils.toHalfFloat(Math.min(60000, r.lut[i]));
    this.tex.needsUpdate = true;
    const y = Math.max(0, r.req.sunY);
    shared.uSunLight.value.set(r.sun[0] / REF, r.sun[1] / REF, r.sun[2] / REF);
    // Eyes and cameras adapt to the blue of the shade; so does this, a little.
    const al = 0.2126 * r.ambient[0] + 0.7152 * r.ambient[1] + 0.0722 * r.ambient[2], soft = (v: number) => (v + (al - v) * 0.28) / REF;
    this.clearAir.set(soft(r.ambient[0]), soft(r.ambient[1]), soft(r.ambient[2]));
    this.overcast();
    this.horizon.set(r.horizon[0], r.horizon[1], r.horizon[2]);
    // Like an eye or a camera: open up as the light goes, but let evenings stay darker than noon.
    const e = 0.2126 * (r.sun[0] * y + r.ambient[0]) + 0.7152 * (r.sun[1] * y + r.ambient[1]) + 0.0722 * (r.sun[2] * y + r.ambient[2]);
    const rel = e / 0.8;
    this.base = Math.pow(clamp(rel, 0.004, 1.2), -0.55) * lerp(1.15, 1, smoothstep(0, 0.5, y));
    this.expose();
    this.ready = true;
  }
  private base = 1;
  private more = 1;
  /** Brighter or darker than the automatic exposure, for photos. */
  set gain(v: number) {
    this.more = v;
    this.expose();
  }
  private readonly clearAir = new THREE.Vector3(0.1, 0.12, 0.18);
  private deep = 0;
  /** How far the camera is under the fog: from there the sky is an even grey, and the eye opens up. */
  set under(v: number) {
    if (Math.abs(v - this.deep) < 1e-3) return;
    this.deep = v;
    this.overcast();
    this.expose();
  }
  private overcast() {
    const a = this.clearAir, s = shared.uSunLight.value, g = (0.2 * s.x + 0.7 * s.y + 0.1 * s.z) * Math.max(0.05, shared.uSunDir.value.y) * 0.34, k = this.deep;
    shared.uAmbient.value.set(lerp(a.x, g * 0.98, k), lerp(a.y, g, k), lerp(a.z, g * 1.05, k));
  }
  private white = 0;
  /** Share of the view that is snow: a camera closes a little. */
  set snow(v: number) {
    this.white = v;
    this.expose();
  }
  private expose() {
    shared.uExposure.value = this.base * this.more * (1 - 0.17 * this.white) * lerp(1, 2.1, this.deep);
  }

  dispose() {
    this.worker.terminate();
    this.tex.dispose();
    this.mat.dispose();
    this.mesh.geometry.dispose();
  }
}
