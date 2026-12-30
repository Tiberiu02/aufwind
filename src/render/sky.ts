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
/** Thin high cloud on a shell 9 km up: a few patches, combed into fibres that bend with the wind up there. */
vec3 cirrus(vec3 d, vec3 c) {
  vec2 p = d.xz / (d.y + 0.10) * 0.07 + cameraPosition.xz * 1e-6 + uTime * 2e-5;
  p = vec2(p.x * 0.94 + p.y * 0.34, p.y * 0.94 - p.x * 0.34);
  vec2 bend = vec2(texture(uDetail, p * 0.31 + 0.6).b, texture(uDetail, p * 0.27).b) - 0.5, q = p + bend * vec2(0.05, 0.13);
  float patches = smoothstep(0.50, 0.86, texture(uDetail, p * vec2(0.42, 0.36) + 0.2).b * 0.75 + texture(uDetail, q * vec2(1.3, 0.9)).b * 0.25);
  if (patches <= 0.0) return c;
  float fibre = texture(uDetail, q * vec2(1.3, 5.5)).b * 0.5 + texture(uDetail, q * vec2(3.1, 14.0) + 0.4).b * 0.3 + texture(uDetail, q * vec2(7.0, 26.0) + 0.7).b * 0.2;
  vec3 light = mix(uSunLight, vec3(dot(uSunLight, vec3(0.25, 0.65, 0.10))), 0.75); // less air above it than above us
  float a = patches * mix(0.20, 1.0, smoothstep(0.34, 0.72, fibre)) * uCirrus * smoothstep(0.03, 0.40, d.y), toSun = max(dot(d, uSunDir), 0.0);
  return c * (1.0 - 0.15 * a) + (light * (0.30 + 0.10 * toSun * toSun + 0.55 * pow(toSun, 14.0)) + uAmbient * 0.15) * a;
}
void main() {
  vec3 v = vec3((vNdc + uTan.zw) * uTan.xy, -1.0);
  vec3 d = normalize(v * mat3(viewMatrix)); // transpose = inverse rotation
  vec3 c = skyRadiance(d);
  if (d.y > 0.02 && uCirrus > 0.0) c = cirrus(d, c);
  float cs = dot(d, uSunDir);
  if (cs > 0.9 && d.y > -0.012) {
    vec3 sun = uSunLight / max(max(uSunLight.r, uSunLight.g), max(uSunLight.b, 0.05));
    c += sun * smoothstep(-0.012, 0.004, d.y) * (smoothstep(0.99994, 0.99997, cs) * 40.0 + 0.55 * pow(cs, 1800.0) + 0.05 * pow(cs, 90.0)) / max(uExposure, 0.2);
  }
  if (uFog.z > 0.0) {
    vec3 ext = vec3(1.0), ins = vec3(0.0);
    fogged(d * 90000.0, ext, ins);
    float far = exp(-length(gFogAt - uCam) * 2.5e-5);
    if (gFogShare > 0.0) c = mix(c, c * ext + ins, d.y < 0.0 && uCam.y > uFog.x ? far : 1.0);
  }
  fragColor = vec4(finish(c) + DITHER, 1.0);
}
`;

/** The sky table, how bright it is, and the colours of sun and shade, brightness of the sky and exposure that go with it. */
interface Light { lut: Float32Array; sunY: number; dim: number; more: number[] }

const REF = 0.81; // sun + sky on level ground at clear noon, in table units

/** What eyes and cameras make of a sky. */
export function develop(r: SkyResult): Light {
  const y = Math.max(0, r.req.sunY);
  // They adapt to the blue of the shade and to the red of the evening sun; so does this, a little.
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], al = lum(r.ambient), sl = lum(r.sun), e = (sl * y + al) / 0.8;
  const soft = (c: number[], l: number, k: number) => c.map((v) => lerp(v, l, k) / REF);
  return {
    lut: r.lut, sunY: r.req.sunY, dim: al, more: [
      ...soft(r.sun, sl, 0.1), ...soft(r.ambient, al, 0.22).map((v) => v * 1.3), // the country around gives some light back
      // When the sun is low the sky is far brighter than the country; cameras hold it back.
      8 * lerp(0.56, 1, smoothstep(0, 0.3, y)),
      // They open up as the light goes, but evenings stay darker than noon; after sunset ever more, up to the blue hour.
      clamp(e, 0.01, 1.2) ** -0.57 * clamp(e / 0.01, 0.004, 1) ** -0.8 * lerp(1.1, 1.06, smoothstep(0, 0.5, y)),
    ],
  };
}

export class Sky {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.RawShaderMaterial;
  private readonly worker: Worker;
  private readonly tex: THREE.DataTexture;
  private readonly half = new Uint16Array(SKY_W * SKY_H * 4);
  private last: SkyRequest | null = null;
  private busy = false;
  readonly sunDir = new THREE.Vector3(0.3, 0.8, 0.5);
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
    this.worker.onmessage = (e: MessageEvent<SkyResult>) => { this.busy = false; if (e.data.req.sunY === this.last?.sunY && e.data.req.haze === this.last.haze) this.apply(e.data); };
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
  update(dt: number, altitude: number) {
    shared.uHaze.value.set(4.44e-6 * this.haze, 1 / 1200);
    if (this.fade < 1) {
      this.fade = Math.min(1, this.fade + dt / 1.6);
      if ((this.fadeTimer -= dt) <= 0 || this.fade === 1) { this.fadeTimer = 0.1; this.show(); }
    }
    // somebody turns the clock: keep up with it
    if (this.fade < 1 && Math.abs(this.last!.sunY - this.sunDir.y) > 0.012) { this.fade = 1; this.show(); this.rush = true; }
    if (this.busy || this.fade < 1) return;
    const req: SkyRequest = { sunY: this.sunDir.y, altitude: clamp(altitude, 50, 9000), haze: this.haze };
    const l = this.last;
    if (l && Math.abs(l.sunY - req.sunY) < 0.004 && Math.abs(l.altitude - req.altitude) < 150 && l.haze === req.haze) return;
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

  /** The sky as it is, the one it is turning into, and how far that has come: small changes fade in, so that the light never jumps. */
  private from: Light | null = null;
  private to: Light | null = null;
  private fade = 1;
  private fadeTimer = 0;
  private rush = false;

  private apply(r: SkyResult) {
    const old = this.to;
    this.to = develop(r);
    this.from = old && !this.rush && Math.abs(old.sunY - r.req.sunY) < 0.03 ? old : this.to;
    this.rush = false;
    this.fade = this.from === this.to ? 1 : 0;
    if (this.fade === 1) this.show();
    this.ready = true;
  }

  private show() {
    const a = this.from!, b = this.to!, k = this.fade, at = (i: number) => lerp(a.more[i], b.more[i], k);
    const gain = 0.1 / lerp(a.dim, b.dim, k); // the last light of a day would be too little for numbers of 16 bits
    for (let i = 0; i < b.lut.length; i++) this.half[i] = THREE.DataUtils.toHalfFloat(Math.min(60000, (a.lut[i] + (b.lut[i] - a.lut[i]) * k) * gain));
    this.tex.needsUpdate = true;
    shared.uSunLight.value.set(at(0), at(1), at(2));
    this.clearAir.set(at(3), at(4), at(5));
    shared.uSkyScale.value = at(6) / gain;
    this.base = at(7);
    this.overcast();
    this.expose();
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
