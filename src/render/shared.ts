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
  /** Shadow of the player's own glider, projected along the sun. */
  uGliderMap: { value: tex1(0, 0, 0) as THREE.Texture },
  uGliderMat: { value: new THREE.Matrix4().makeScale(0, 0, 0) },
  uGliderShade: { value: 0 },
  uGliderLod: { value: 0 },
  /** Shadows of trees and houses near the camera, same layout as the maps above. */
  uNearShade: { value: tex1(0, 0, 0) as THREE.Texture },
  uNearRect: { value: new THREE.Vector4(0, 0, 1 / 700, 0) },
  /** Landing target painted on the grass: x, z, radius, on. */
  uPad: { value: new THREE.Vector4(0, 0, 10, 0) },
};
export type SharedUniforms = typeof shared;

export const GLSL_COMMON = /* glsl */ `
precision highp float;
precision highp int;
precision highp sampler2D;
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

/** Light lost (ext) and gained (ins) between the camera and a point: aerial perspective. */
void aerial(vec3 rel, out vec3 ext, out vec3 ins) {
  float dist = length(rel);
  vec3 d = rel / max(dist, 1e-3);
  float h1 = uCam.y + rel.y;
  vec3 tau = RAYLEIGH * meanDensity(uCam.y, h1, 1.0 / 8000.0) + vec3(uHaze.x * meanDensity(uCam.y, h1, uHaze.y));
  ext = exp(-tau * dist);
  d.y = max(d.y, 0.012);
  ins = skyRadiance(normalize(d)) * (1.0 - ext);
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

uniform sampler2D uNearShade;
uniform vec4 uNearRect;
/** Sunlight left between the shadows of trees and houses. Call it where derivatives are defined. */
float nearShade(vec2 xz) {
  vec2 q = (xz - uNearRect.xy) * uNearRect.z;
  float edge = 1.0 - smoothstep(0.38, 0.49, max(abs(q.x), abs(q.y)));
  // The picture is seen from above with north up, so its rows run against z.
  return 1.0 - uNearRect.w * edge * texture(uNearShade, vec2(q.x, -q.y) + 0.5).r;
}

/** Linear up to the shoulder, then rolls off smoothly; keeps photographs looking like photographs. */
vec3 finish(vec3 c) {
  c *= uExposure;
  const float a = 0.42;
  vec3 hi = a + (1.0 - a) * (1.0 - exp(-(c - a) / (1.0 - a)));
  c = mix(c, hi, step(vec3(a), c));
  return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
`;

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
