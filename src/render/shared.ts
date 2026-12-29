/**
 * GLSL and uniforms shared by every material: camera-relative placement with earth curvature,
 * the sky table, aerial perspective, sun and ambient light, cloud shadows, and the final
 * tone curve. Keeping these in one place is what makes separately drawn things sit in one scene.
 */
import * as THREE from 'three';
import { SKY_H, SKY_W } from '../world/atmosphere';

const tex1 = (r: number, g: number, b: number, a = 255) => {
  const t = new THREE.DataTexture(new Uint8Array([r, g, b, a]), 1, 1);
  t.needsUpdate = true;
  return t;
};

function noDepth() {
  const d = new THREE.DepthTexture(1, 1, THREE.UnsignedIntType);
  d.compareFunction = THREE.AlwaysCompare;
  d.needsUpdate = true; // must exist on the card even while no shadows are drawn
  return d;
}

export const shared = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0.3, 0.8, 0.5) },
  /** Sun and sky light on a level surface, 1 = clear midday. */
  uSunLight: { value: new THREE.Vector3(1, 1, 1) },
  uAmbient: { value: new THREE.Vector3(0.1, 0.12, 0.18) },
  uSky: { value: tex1(120, 160, 220) as THREE.Texture },
  uSkyScale: { value: 8 },
  uExposure: { value: 1 },
  /** Aerosol: x = extinction per metre at sea level, y = 1 / scale height. */
  uHaze: { value: new THREE.Vector2(2.2e-5, 1 / 1200) },
  uDetail: { value: tex1(128, 128, 128, 128) as THREE.Texture },
  /** Cloud shadow map: xy = centre (world), z = 1 / extent, w = strength. */
  uCloudMap: { value: tex1(0, 0, 0) as THREE.Texture },
  uCloudRect: { value: new THREE.Vector4(0, 0, 1 / 20000, 0) },
  /** Terrain self shadow: same layout. R = sun visibility. */
  uShadeMap: { value: tex1(255, 255, 255) as THREE.Texture },
  uShadeRect: { value: new THREE.Vector4(0, 0, 1 / 40000, 0) },
  /** Does the sun shine on the camera, or is a mountain in the way? */
  uSunSeen: { value: 1 },
  /** Shadow of the player's own glider, projected along the sun. */
  uGliderMap: { value: tex1(0, 0, 0) as THREE.Texture },
  uGliderMat: { value: new THREE.Matrix4().makeScale(0, 0, 0) },
  uGliderShade: { value: 0 },
  uGliderLod: { value: 0 },
  /** Sun shadow maps: axes of the sun's view, then per map the camera relative to its middle and 1 / half width. */
  uSunRight: { value: new THREE.Vector3(1, 0, 0) },
  uSunUp: { value: new THREE.Vector3(0, 0, -1) },
  uShadowA: { value: new THREE.Vector4() },
  uShadowB: { value: new THREE.Vector4() },
  /** 1 / depth range of both, on, reversed depth. */
  uShadowR: { value: new THREE.Vector4() },
  /** Metres per texel of both, 1 / pixels of both. */
  uShadowT: { value: new THREE.Vector4(1, 1, 1, 1) },
  uShadow0: { value: noDepth() as THREE.Texture },
  uShadow1: { value: noDepth() as THREE.Texture },
  /** Snow line, m; how much of the snow is shown; which slopes are the shady ones, 1 or -1. */
  uSnow: { value: new THREE.Vector4(9999, 0, 1, 0) },
  /** Autumn colours, and bare trees. */
  uFall: { value: new THREE.Vector2() },
  /** Landing target painted on the grass: x, z, radius, on. */
  uPad: { value: new THREE.Vector4(0, 0, 10, 0) },
};

export const GLSL_COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DShadow;
uniform mat4 projectionMatrix;
uniform mat4 viewMatrix;
uniform vec3 cameraPosition;
#define uCam cameraPosition
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunLight;
uniform vec3 uAmbient;
uniform sampler2D uSky;
uniform float uSkyScale;
uniform float uExposure;
uniform vec2 uHaze;
uniform sampler2D uDetail;
uniform sampler2D uCloudMap;
uniform vec4 uCloudRect;
uniform sampler2D uShadeMap;
uniform vec4 uShadeRect;
uniform float uSunSeen; // 0 while the camera is in the shadow of a mountain

#define PI 3.14159265359
const vec3 RAYLEIGH = vec3(5.802e-6, 13.558e-6, 33.1e-6);
const float CURVE = 1.0 / (2.0 * 7433000.0);

/** Clip position for a point given relative to the camera, with earth curvature and refraction. */
vec4 project(inout vec3 rel) {
  rel.y -= dot(rel.xz, rel.xz) * CURVE;
  return projectionMatrix * vec4(mat3(viewMatrix) * rel, 1.0);
}

vec3 skyRadiance(vec3 d) {
  vec2 a = normalize(d.xz + vec2(1e-5)), s = normalize(uSunDir.xz + vec2(1e-5));
  float az = acos(clamp(dot(a, s), -1.0, 1.0)) / PI;
  float el = asin(clamp(d.y, -1.0, 1.0)) / (PI * 0.5);
  vec2 uv = vec2(sqrt(az), 0.5 + 0.5 * sign(el) * sqrt(abs(el)));
  uv.x = uv.x * ${((SKY_W - 1) / SKY_W).toFixed(6)} + ${(0.5 / SKY_W).toFixed(6)};
  uv.y = clamp(uv.y, ${(0.5 / SKY_H).toFixed(6)}, ${((SKY_H - 0.5) / SKY_H).toFixed(6)});
  return textureLod(uSky, uv, 0.0).rgb * uSkyScale;
}

float meanDensity(float h0, float h1, float k) {
  float d = (h1 - h0) * k;
  float e = exp(-h0 * k);
  return abs(d) < 1e-3 ? e : e * (1.0 - exp(-d)) / d;
}

float terrainShade(vec2 xz);
/** Light lost (ext) and gained (ins) between the camera and a point: aerial perspective. lit: share of the air in between that the sun reaches. */
void aerialThrough(vec3 rel, float lit, out vec3 ext, out vec3 ins) {
  float dist = length(rel);
  vec3 d = rel / max(dist, 1e-3);
  float h1 = uCam.y + rel.y;
  vec3 tau = RAYLEIGH * meanDensity(uCam.y, h1, 1.0 / 8000.0) + vec3(uHaze.x * meanDensity(uCam.y, h1, uHaze.y));
  ext = exp(-tau * dist);
  d.y = max(d.y, 0.012);
  d = normalize(d);
  vec3 glow = skyRadiance(d);
  if (lit < 0.99) {
    // in the shadow of a mountain the air only has the light of the sky
    vec2 away = -normalize(uSunDir.xz + vec2(1e-5)) * length(d.xz);
    glow = mix(min(glow, skyRadiance(vec3(away.x, d.y, away.y)) * 0.6), glow, lit);
  }
  ins = glow * (1.0 - ext);
}
/** For things that stand on the ground. */
void aerial(vec3 rel, out vec3 ext, out vec3 ins) {
  aerialThrough(rel, 0.5 * uSunSeen + 0.5 * terrainShade(uCam.xz + rel.xz), ext, ins);
}

float cloudShade(vec2 xz) {
  vec2 uv = (xz - uCloudRect.xy) * uCloudRect.z + 0.5;
  vec2 m = step(vec2(0.0), uv) * step(uv, vec2(1.0));
  return 1.0 - uCloudRect.w * m.x * m.y * textureLod(uCloudMap, uv, 0.0).r;
}

float terrainShade(vec2 xz) {
  vec2 uv = (xz - uShadeRect.xy) * uShadeRect.z + 0.5;
  vec2 m = step(vec2(0.0), uv) * step(uv, vec2(1.0));
  return mix(1.0, textureLod(uShadeMap, uv, 0.0).r, uShadeRect.w * m.x * m.y);
}

uniform vec4 uSnow;
uniform vec2 uFall;
const vec3 SNOW = vec3(0.79, 0.845, 0.92);
/** How much of the ground at a place is under snow; n: its slope. Further down on shady slopes, in patches where it thins out. */
float snowOn(vec3 w, vec3 n) {
  if (uSnow.y <= 0.0) return 0.0;
  float h = w.y - uSnow.x - 300.0 * n.z * uSnow.z;
  if (h < -420.0) return 0.0;
  float lie = smoothstep(-200.0, 170.0, h + (texture(uDetail, w.xz / 1900.0).b - 0.5) * 420.0);
  if (lie <= 0.0) return 0.0;
  float spots = texture(uDetail, w.xz / 173.0).b * 0.55 + texture(uDetail, w.xz / 31.0).b * 0.45;
  return smoothstep(spots - 0.13, spots + 0.13, lie * 1.36 - 0.18) * uSnow.y;
}

uniform vec3 uSunRight;
uniform vec3 uSunUp;
uniform vec4 uShadowA;
uniform vec4 uShadowB;
uniform vec4 uShadowR;
uniform vec4 uShadowT;
uniform sampler2DShadow uShadow0;
uniform sampler2DShadow uShadow1;

float shadowTap(sampler2DShadow m, vec2 uv, float d) {
  return textureLod(m, vec3(uv, uShadowR.w > 0.5 ? 1.0 - d : d), 0.0);
}
float shadowSoft(sampler2DShadow m, vec2 uv, float d, float px) {
  // four taps on a turned square, each already an average of four
  return (shadowTap(m, uv + px * vec2(1.12, 0.42), d) + shadowTap(m, uv + px * vec2(-0.42, 1.12), d) + shadowTap(m, uv + px * vec2(-1.12, -0.42), d) + shadowTap(m, uv + px * vec2(0.42, -1.12), d)) * 0.25;
}
/** Sunlight left between the shadows of trees and houses, at a point given relative to the camera. */
float sunShadow(vec3 rel, vec3 n) {
  if (uShadowR.z < 0.5) return 1.0;
  float slope = 1.0 - clamp(dot(n, uSunDir), 0.0, 1.0);
  if (uShadowA.w > 0.0) {
    vec3 p = rel + uShadowA.xyz + n * uShadowT.x * (1.0 + 2.0 * slope);
    vec2 q = vec2(dot(p, uSunRight), dot(p, uSunUp)) * uShadowA.w;
    if (max(abs(q.x), abs(q.y)) < 0.97) return shadowSoft(uShadow0, q * 0.5 + 0.5, 0.5 - dot(p, uSunDir) * uShadowR.x * 0.5 - 0.00006, uShadowT.z);
  }
  vec3 p = rel + uShadowB.xyz + n * uShadowT.y * (1.0 + 2.0 * slope);
  vec2 q = vec2(dot(p, uSunRight), dot(p, uSunUp)) * uShadowB.w;
  float edge = max(abs(q.x), abs(q.y));
  if (uShadowB.w <= 0.0 || edge > 0.99) return 1.0;
  return mix(shadowSoft(uShadow1, q * 0.5 + 0.5, 0.5 - dot(p, uSunDir) * uShadowR.y * 0.5 - 0.0001, uShadowT.w), 1.0, smoothstep(0.86, 0.99, edge));
}

/** Develops the picture as a camera does: cleaner blues, a little more depth in the shadows, soft highlights. */
vec3 finish(vec3 c) {
  c = max(mat3(1.11, -0.035, 0.0, -0.035, 0.985, -0.035, -0.075, 0.05, 1.035) * c, vec3(0.0)) * uExposure * 1.14;
  c *= (c + 0.020) / (c + 0.030);
  const float a = 0.48;
  vec3 hi = a + (1.0 - a) * (1.0 - exp(-(c - a) / (1.0 - a)));
  c = mix(c, hi, step(vec3(a), c));
  return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
`;

/**
 * For soft, multisampled cut-outs: the fragment's alpha chooses the samples and must not reach
 * the canvas, or the page behind it would shine through.
 */
export const CUTOUT = {
  blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.ZeroFactor,
  blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
} as const;

/** ShaderMaterial wired to the shared uniforms. */
export function sharedMaterial(p: THREE.ShaderMaterialParameters & { uniforms?: Record<string, THREE.IUniform> }) {
  return new THREE.RawShaderMaterial({
    ...p,
    glslVersion: THREE.GLSL3,
    vertexShader: GLSL_COMMON + p.vertexShader,
    fragmentShader: GLSL_COMMON + p.fragmentShader,
    uniforms: { ...shared, ...(p.uniforms ?? {}) },
  });
}

/** Tileable noise used for close-up ground detail, waves and clouds. */
export function makeDetailTexture(size = 256): THREE.DataTexture {
  const hash = (x: number, y: number, s: number) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const value = (x: number, y: number, p: number, s: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi;
    const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
    const h = (a: number, b: number) => hash(((a % p) + p) % p, ((b % p) + p) % p, s);
    return (h(xi, yi) * (1 - u) + h(xi + 1, yi) * u) * (1 - v) + (h(xi, yi + 1) * (1 - u) + h(xi + 1, yi + 1) * u) * v;
  };
  const fbm = (x: number, y: number, p: number, o: number, s: number, ridge = false) => {
    let a = 0, w = 0.5, t = 0;
    for (let i = 0; i < o; i++) {
      let n = value(x * p, y * p, p, s + i);
      if (ridge) n = 1 - Math.abs(n * 2 - 1);
      a += n * w; t += w; w *= 0.55; p *= 2;
    }
    return a / t;
  };
  const d = new Uint8Array(size * size * 4);
  const norm: number[][] = [[], [], [], []];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = x / size, v = y / size;
    norm[0].push(fbm(u, v, 32, 3, 11)); // grass
    norm[1].push(fbm(u + 0.03 * fbm(u, v, 8, 2, 5), v, 8, 5, 23, true)); // rock
    norm[2].push(fbm(u, v, 6, 5, 47)); // broad mottling
    norm[3].push(fbm(u, v, 14, 4, 71)); // waves
  }
  for (let c = 0; c < 4; c++) {
    let lo = 9, hi = -9, sum = 0;
    for (const v of norm[c]) { if (v < lo) lo = v; if (v > hi) hi = v; sum += v; }
    // The average must be exactly one half, or detail would brighten or darken what it is laid over.
    const mean = (sum / norm[c].length - lo) / (hi - lo), gamma = Math.log(0.5) / Math.log(mean);
    for (let i = 0; i < norm[c].length; i++) d[i * 4 + c] = Math.round(Math.pow((norm[c][i] - lo) / (hi - lo), gamma) * 255);
  }
  const t = new THREE.DataTexture(d, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
