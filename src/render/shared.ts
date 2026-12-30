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
  /** Cloud shadow map, laid along the sun's rays into a level plane: xy = centre (world), z = 1 / extent, w = strength. */
  uCloudMap: { value: tex1(0, 0, 0) as THREE.Texture },
  uCloudRect: { value: new THREE.Vector4(0, 0, 1 / 20000, 0) },
  /** How far the sun's rays go sideways per metre of height; height of that plane, and of the cloud base. */
  uCloudAlt: { value: new THREE.Vector4(0, 0, 0, 9999) },
  /** Terrain self shadow: same layout. R = sun visibility. */
  uShadeMap: { value: tex1(255, 255, 255) as THREE.Texture },
  uShadeRect: { value: new THREE.Vector4(0, 0, 1 / 40000, 0) },
  /** Does the sun shine on the camera, or is a mountain in the way? */
  uSunSeen: { value: 1 },
  /** Shadow of the player's own glider, projected along the sun. */
  uGliderMap: { value: tex1(0, 0, 0) as THREE.Texture },
  uGliderMat: { value: new THREE.Matrix4().makeScale(0, 0, 0) },
  uGliderShade: { value: 0 },
  /** The wing lying on the ground: middle of its arc (x, z) and the direction its middle lies in; then radius, half angle, chord and how far it is down. */
  uLain: { value: new THREE.Vector4(0, 0, 0, 1) },
  uLainGeo: { value: new THREE.Vector4() },
  uGliderLod: { value: 0 },
  /** Sun shadow maps: axes of the sun's view, then per map the camera relative to its middle and 1 / half width. */
  uSunRight: { value: new THREE.Vector3(1, 0, 0) },
  uSunUp: { value: new THREE.Vector3(0, 0, -1) },
  uShadowA: { value: new THREE.Vector4() },
  uShadowB: { value: new THREE.Vector4() },
  /** 1 / depth range of both, 0 for off or 1 + how much the sharp map counts, reversed depth. */
  uShadowR: { value: new THREE.Vector4() },
  /** Metres per texel of both, 1 / pixels of both. */
  uShadowT: { value: new THREE.Vector4(1, 1, 1, 1) },
  uShadow0: { value: noDepth() as THREE.Texture },
  uShadow1: { value: noDepth() as THREE.Texture },
  /** Snow line, m; how much of the snow is shown; which slopes are the shady ones, 1 or -1. */
  uSnow: { value: new THREE.Vector4(9999, 0, 1, 0) },
  /** Sea of fog: its top and bottom, m; how much a metre of it takes away, 0 for none; how far the camera is under it, 0..1. */
  uFog: { value: new THREE.Vector4(0, 0, 0, 0) },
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
uniform vec4 uFog;
uniform sampler2D uSky;
uniform float uSkyScale;
uniform float uExposure;
uniform vec2 uHaze;
uniform sampler2D uDetail;
uniform sampler2D uCloudMap;
uniform vec4 uCloudRect;
uniform vec4 uCloudAlt;
uniform sampler2D uShadeMap;
uniform vec4 uShadeRect;
uniform float uSunSeen; // 0 while the camera is in the shadow of a mountain

#define PI 3.14159265359
/** Ordered noise that hides the steps in smooth gradients; for fragment shaders, to be added at the very end. */
#define DITHER ((fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0)
const vec3 RAYLEIGH = vec3(6.86e-6, 14.0e-6, 31.8e-6);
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
  vec3 sky = textureLod(uSky, uv, 0.0).rgb * uSkyScale;
#ifdef NO_FOG
  return sky;
#else
  return uFog.w > 0.0 ? mix(sky, uAmbient, uFog.w) : sky; // under the fog all is grey
#endif
}

float meanDensity(float h0, float h1, float k) {
  float d = (h1 - h0) * k;
  float e = exp(-h0 * k);
  return abs(d) < 1e-3 ? e : e * (1.0 - exp(-d)) / d;
}

float terrainShade(vec2 xz);
/** Waves on the fog, from some hundred metres to a few kilometres long. */
float fogTop(vec2 xz, float lod) {
  vec2 q = xz + uTime * vec2(0.9, 0.35);
  float h = uFog.x + 78.0 * (textureLod(uDetail, q / 6100.0, max(0.0, lod)).b - 0.5) + 46.0 * (textureLod(uDetail, q / 1700.0 + 0.3, max(0.0, lod + 1.84)).b - 0.5);
  if (lod < 1.5) h += 16.0 * (textureLod(uDetail, vec2(q.x, q.y * 0.8) / 520.0 + 0.7, max(1.6, lod + 4.0)).b - 0.5);
  if (lod < -1.0) h += 4.5 * (textureLod(uDetail, q / 190.0 + 0.1, max(1.6, lod + 5.4)).b - 0.5);
  return h;
}
vec3 gFogAt; // where the view meets the fog, and how much of the picture there is fog
float gFogShare;
#ifdef NO_FOG
float fogShade(float y) { return 1.0; }
void fogged(vec3 rel, inout vec3 ext, inout vec3 ins) { gFogShare = 0.0; }
#else
/** Sunlight left at a height in or under the fog. */
float fogShade(float y) { return uFog.z <= 0.0 ? 1.0 : exp(-0.05 * max(0.0, uFog.x - max(y, uFog.y))); }
/** The fog between the camera and a point, put on top of the clear air. */
void fogged(vec3 rel, inout vec3 ext, inout vec3 ins) {
  gFogShare = 0.0;
  if (uFog.z <= 0.0) return;
  float dist = max(length(rel), 1e-2), y0 = uCam.y, y1 = y0 + rel.y;
  if (min(y0, y1) > uFog.x + 60.0 || max(y0, y1) < uFog.y) return;
  vec3 d = rel / dist;
  // rays bend away from the round earth
  float bend = dot(d.xz, d.xz) * CURVE, dy = abs(d.y) < 1e-4 ? -1e-4 : d.y - bend * dist;
  if (abs(dy) < 1e-4) dy = -1e-4;
  float top = uFog.x, lod = 0.0, here = abs(y0 - uFog.x) < 90.0 ? fogTop(uCam.xz, -6.0) : uFog.x, t = clamp((min(uFog.x, y0 - 1.5) - y0) / dy, 0.0, dist);
  bool over = y0 > here;
  if (over) for (int i = 0; i < 2; i++) {
    lod = clamp(log2(max(t, 1.0) * 0.00006 / max(-d.y, 0.02)), -6.0, 5.0);
    top = fogTop(uCam.xz + d.xz * t, lod);
    if (top < y0 - 1.0) t = clamp((top - y0 - bend * t * t) / dy, 0.0, dist); // else the crest of a wave, where the view runs into it
  } else top = here;
  float a, b;
  if (over) { a = t; b = clamp((uFog.y - y0 - bend * t * t) / dy, 0.0, dist); if (y1 > top) b = a; }
  else if (y0 > uFog.y) { a = 0.0; b = clamp(((dy > 0.0 ? top : uFog.y) - y0) / dy, 0.0, dist); }
  else { a = clamp((uFog.y - y0) / dy, 0.0, dist); b = clamp((uFog.x - y0) / dy, 0.0, dist); }
  float path = max(0.0, b - a), left = exp(-uFog.z * path * min(1.0, 0.25 + path * 0.02));
  if (path <= 0.0) return;
  vec3 at = uCam + d * a;
  vec3 light;
  if (over) {
    float e = clamp(36.0 * exp2(lod), 3.0, 500.0);
    vec3 n = normalize(vec3(top - fogTop(at.xz + vec2(e, 0.0), lod), e * 0.95, top - fogTop(at.xz + vec2(0.0, e), lod)));
    // light wanders a long way in fog, so that shades stay soft; a low sun only touches the crests
    float nl = clamp((dot(n, uSunDir) + 0.75) / 1.75, 0.0, 1.0), toSun = max(dot(d, uSunDir), 0.0), high = smoothstep(0.0, 0.35, uSunDir.y);
    light = uSunLight * (mix(0.02, 0.13, high) + mix(0.62, 0.92, high) * nl * nl + 0.28 * toSun * toSun * toSun) * mix(0.40, 1.0, terrainShade(at.xz)) * 0.80 + uAmbient * 0.82;
  } else light = mix(vec3(dot(uSunLight, vec3(0.2, 0.7, 0.1))) * vec3(0.96, 1.0, 1.06), uSunLight, 0.15) * (0.22 + 0.72 * max(uSunDir.y, 0.0)) * (y0 < uFog.y ? 0.86 + 0.28 * textureLod(uDetail, at.xz / 900.0, 0.0).b : 1.0) * mix(0.30, 0.95, exp(-0.018 * max(0.0, uFog.x - max(y0, uFog.y))));
  vec3 ext1 = pow(ext, vec3(a / dist)), ins1 = ins * (1.0 - ext1) / max(1.0 - ext, vec3(1e-4));
  ins = ins1 + ext1 * light * (1.0 - left) + left * (ins - ins1);
  ext *= left;
  gFogAt = at; gFogShare = (1.0 - left) * ext1.g;
}
#endif

/** Light lost (ext) and gained (ins) between the camera and a point: aerial perspective. lit: share of the air in between that the sun reaches. */
void aerialClear(vec3 rel, float lit, out vec3 ext, out vec3 ins) {
  float dist = length(rel);
  vec3 d = rel / max(dist, 1e-3);
  float h1 = uCam.y + rel.y;
  vec3 tau = RAYLEIGH * meanDensity(uCam.y, h1, 1.0 / 8000.0) + vec3(uHaze.x * meanDensity(uCam.y, h1, uHaze.y));
  ext = exp(-tau * dist);
  d.y = max(d.y, 0.012);
  d = normalize(d);
  vec3 glow = skyRadiance(d);
  if (lit < 0.99) {
    // in the shadow of a mountain the air only has the light of the sky and of the country around
    glow = mix(min(glow, uAmbient + uSunLight * max(uSunDir.y, 0.0) * 0.16), glow, lit);
  }
  ins = glow * (1.0 - ext);
}
void aerialThrough(vec3 rel, float lit, out vec3 ext, out vec3 ins) {
  aerialClear(rel, lit, ext, ins);
  fogged(rel, ext, ins);
}
/** For things that stand on the ground. */
void aerial(vec3 rel, out vec3 ext, out vec3 ins) {
  aerialThrough(rel, 0.5 * uSunSeen + 0.5 * terrainShade(uCam.xz + rel.xz), ext, ins);
}

float cloudShade(vec3 w) {
  vec2 uv = (w.xz - uCloudAlt.xy * (w.y - uCloudAlt.z) - uCloudRect.xy) * uCloudRect.z + 0.5; // the map is empty along its edges
  return 1.0 - uCloudRect.w * clamp((uCloudAlt.w - w.y) * 0.01 + 0.8, 0.0, 1.0) * textureLod(uCloudMap, uv, 0.0).r;
}

float terrainShade(vec2 xz) {
  vec2 uv = (xz - uShadeRect.xy) * uShadeRect.z + 0.5;
  vec2 m = step(vec2(0.0), uv) * step(uv, vec2(1.0));
  return mix(1.0, textureLod(uShadeMap, uv, 0.0).r, uShadeRect.w * m.x * m.y);
}

/** How much of the sun reaches a place past mountains, clouds and fog. */
float sunAt(vec3 w) { return terrainShade(w.xz) * cloudShade(w) * fogShade(w.y); }

uniform vec4 uSnow;
uniform vec2 uFall;
const vec3 SNOW = vec3(0.79, 0.845, 0.92);
/** How much of the ground at a place is under snow; n: its slope. Further down on shady slopes, in patches where it thins out. */
float snowOn(vec3 w, vec3 n) {
#ifdef NO_SEASON
  return 0.0;
#else
  if (uSnow.y <= 0.0) return 0.0;
  float h = w.y - uSnow.x - 300.0 * n.z * uSnow.z;
  if (h < -420.0) return 0.0;
  float lie = smoothstep(-200.0, 170.0, h + (texture(uDetail, w.xz / 1900.0).b - 0.5) * 420.0);
  if (lie <= 0.0) return 0.0;
  float spots = texture(uDetail, w.xz / 173.0).b * 0.55 + texture(uDetail, w.xz / 31.0).b * 0.45;
  return smoothstep(spots - 0.13, spots + 0.13, lie * 1.36 - 0.18) * uSnow.y;
#endif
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
#ifdef LEAFY
  return shadowTap(m, uv, d); // among leaves nobody sees how soft the edge of a shadow is
#endif
  // four taps on a turned square, each already an average of four
  return (shadowTap(m, uv + px * vec2(1.12, 0.42), d) + shadowTap(m, uv + px * vec2(-0.42, 1.12), d) + shadowTap(m, uv + px * vec2(-1.12, -0.42), d) + shadowTap(m, uv + px * vec2(0.42, -1.12), d)) * 0.25;
}
/** Sunlight left between the shadows of trees and houses, at a point given relative to the camera. */
float sunShadow(vec3 rel, vec3 n) {
  if (uShadowR.z < 0.5) return 1.0;
  float slope = 1.0 - clamp(dot(n, uSunDir), 0.0, 1.0), fine = 0.0, sharp = 1.0;
  if (uShadowA.w > 0.0) {
    vec3 p = rel + uShadowA.xyz + n * uShadowT.x * (1.0 + 2.0 * slope);
    vec2 q = vec2(dot(p, uSunRight), dot(p, uSunUp)) * uShadowA.w;
    // from the sharp map into the wide one without a line
    fine = (1.0 - smoothstep(0.78, 0.97, max(abs(q.x), abs(q.y)))) * (uShadowR.z - 1.0);
    if (fine > 0.0) sharp = shadowSoft(uShadow0, q * 0.5 + 0.5, 0.5 - dot(p, uSunDir) * uShadowR.x * 0.5 - 0.00006, uShadowT.z);
    if (fine >= 1.0) return sharp;
  }
  vec3 p = rel + uShadowB.xyz + n * uShadowT.y * (1.0 + 2.0 * slope);
  vec2 q = vec2(dot(p, uSunRight), dot(p, uSunUp)) * uShadowB.w;
  float edge = max(abs(q.x), abs(q.y)), wide = 1.0;
  if (uShadowB.w > 0.0 && edge < 0.99) wide = mix(shadowSoft(uShadow1, q * 0.5 + 0.5, 0.5 - dot(p, uSunDir) * uShadowR.y * 0.5 - 0.0001, uShadowT.w), 1.0, smoothstep(0.86, 0.99, edge));
  return mix(wide, sharp, fine);
}

/** Develops the picture as a camera does: cleaner blues, a little more depth in the shadows, long soft highlights that keep most of their colour. */
vec3 finish(vec3 c) {
  c = max(mat3(1.05, -0.015, 0.0, -0.015, 0.985, -0.015, -0.035, 0.03, 1.015) * c, vec3(0.0)) * (uExposure * 1.14);
  c *= (c + 0.020) / (c + 0.030);
  vec4 v = vec4(c, max(max(c.r, c.g), max(c.b, 1e-4))), t = 1.0 + max(v - 0.48, 0.0) * 0.641;
  t = min(v, 0.48) + 0.52 - 0.52 / (t * t * t);
  c = mix(t.rgb, c * (t.a / v.a), 0.45 / (1.0 + 0.12 * v.a)); // the sun itself is white
  // the curve of a screen, out of roots, which cost less than powers
  vec3 a = sqrt(c), b = sqrt(a);
  return 0.662 * a + 0.6841 * b - 0.3236 * sqrt(b) - 0.0225 * c;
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

const kinds = new Set<string>();

/**
 * ShaderMaterial wired to the shared uniforms. The first one of every kind is never given back to three.js:
 * with it goes the shader, which phones take long to build and which the next site needs again.
 */
export function sharedMaterial(p: THREE.ShaderMaterialParameters & { uniforms?: Record<string, THREE.IUniform> }) {
  const m = new THREE.RawShaderMaterial({
    ...p,
    glslVersion: THREE.GLSL3,
    vertexShader: GLSL_COMMON + p.vertexShader,
    fragmentShader: GLSL_COMMON + p.fragmentShader,
    uniforms: { ...shared, ...(p.uniforms ?? {}) },
  }), kind = JSON.stringify({ ...p, uniforms: 0 });
  if (!kinds.has(kind)) {
    kinds.add(kind);
    m.dispose = () => { for (const k in p.uniforms) m.uniforms[k] = { value: null }; }; // but it lets go of its pictures
  }
  return m;
}

/** Tileable noise used for close-up ground detail, waves and clouds. */
export function makeDetailTexture(size = 256): THREE.DataTexture {
  const hash = (x: number, y: number, s: number) => {
    let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  /** Noise in octaves over the whole picture, from lattices worked out once; `warp` shifts it to the side, point by point. */
  const fbm = (p: number, octaves: number, s: number, ridge = false, warp?: Float64Array) => {
    const out = new Float64Array(size * size);
    let w = 0.5, t = 0;
    for (let i = 0; i < octaves; i++, p *= 2) {
      const l = new Float64Array(p * p);
      for (let y = 0; y < p; y++) for (let x = 0; x < p; x++) l[y * p + x] = hash(x, y, s + i);
      for (let y = 0, o = 0; y < size; y++) {
        const q = (y / size) * p, yi = Math.floor(q), fy = q - yi, v = fy * fy * (3 - 2 * fy), a = yi * p, b = ((yi + 1) % p) * p;
        for (let x = 0; x < size; x++, o++) {
          const r = (x / size + (warp ? 0.03 * warp[o] : 0)) * p, xi = Math.floor(r), fx = r - xi, u = fx * fx * (3 - 2 * fx), c = xi % p, d = (xi + 1) % p;
          const n = (l[a + c] * (1 - u) + l[a + d] * u) * (1 - v) + (l[b + c] * (1 - u) + l[b + d] * u) * v;
          out[o] += (ridge ? 1 - Math.abs(n * 2 - 1) : n) * w;
        }
      }
      t += w; w *= 0.55;
    }
    for (let o = 0; o < out.length; o++) out[o] /= t;
    return out;
  };
  const d = new Uint8Array(size * size * 4);
  const norm = [
    fbm(32, 3, 11), // grass
    fbm(8, 5, 23, true, fbm(8, 2, 5)), // rock
    fbm(6, 5, 47), // broad mottling
    fbm(14, 4, 71), // waves
  ];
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
