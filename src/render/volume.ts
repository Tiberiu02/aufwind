/**
 * Clouds with real volume. The clouds of the weather model are drawn from above into two maps
 * (where, how high, how thick); rays then walk through that layer, carve billows out of it with
 * 3D noise, and collect the sunlight that makes it through. This happens at a quarter of the
 * resolution and is put together over time to half of it, which keeps it affordable.
 */
import * as THREE from 'three';
import { lobes, type Clouds } from './clouds';
import { painted } from './paint';
import { shared, sharedMaterial } from './shared';

const MAP_VERT = /* glsl */ `
in vec2 corner;
in vec4 iAt;    // x, z, radius, height share
in vec4 iMore;  // base, thickness, life
uniform vec4 uRect;
uniform vec3 uAlt;
out vec2 vQ;
out vec4 vMore;
void main() {
  vQ = corner;
  vMore = vec4(iAt.w, (iMore.x - uAlt.x) * uAlt.y, iMore.y * uAlt.z, iMore.z);
  gl_Position = vec4(((iAt.xy + corner * iAt.z) - uRect.xy) * uRect.z * 2.0, 0.0, 1.0);
}
`;
const MAP_FRAG = /* glsl */ `
in vec2 vQ;
in vec4 vMore;
out vec4 fragColor;
void main() {
  float r2 = dot(vQ, vQ);
  if (r2 > 1.0) discard;
  // thinner towards the edge of each lobe, or a big cloud would end in a wall where it leans on a small one
  fragColor = vec4((1.0 - r2) * vMore.x, vMore.y, vMore.z * smoothstep(0.0, 0.4, 1.0 - r2), vMore.w * smoothstep(0.0, 0.15, 1.0 - r2));
}
`;

const FULL_VERT = /* glsl */ `
in vec3 position;
out vec2 vNdc;
void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const DENSITY = /* glsl */ `
precision highp sampler3D;
uniform sampler2D uNear;
uniform sampler2D uFar;
uniform vec4 uNearRect; // centre, 1 / width
uniform vec4 uFarRect;
uniform vec3 uAlt;      // lowest base, 1 / spread of bases, 1 / greatest thickness
uniform sampler3D uNoise;
uniform vec3 uDrift;

vec4 cloudMap(vec2 xz) {
  vec2 q = (xz - uNearRect.xy) * uNearRect.z, p = (xz - uFarRect.xy) * uFarRect.z;
  vec4 m = vec4(0.0);
  if (max(abs(q.x), abs(q.y)) < 0.49) m = textureLod(uNear, q + 0.5, 0.0);
  else if (max(abs(p.x), abs(p.y)) < 0.495) m = textureLod(uFar, p + 0.5, 0.0);
  return m;
}
/** How far a ray can go before the next cloud may begin, from smaller copies of the maps; 0 near clouds. */
float cloudFree(vec2 xz) {
  vec2 q = (xz - uNearRect.xy) * uNearRect.z, p = (xz - uFarRect.xy) * uFarRect.z;
  if (max(abs(q.x), abs(q.y)) < 0.47) return (textureLod(uNear, q + 0.5, 4.0).a <= 0.0 ? 0.028 : textureLod(uNear, q + 0.5, 2.0).a <= 0.0 ? 0.006 : 0.0) / uNearRect.z;
  if (max(abs(p.x), abs(p.y)) > 0.49) return 9000.0;
  return (textureLod(uFar, p + 0.5, 3.0).a <= 0.0 ? 0.014 : textureLod(uFar, p + 0.5, 1.0).a <= 0.0 ? 0.0035 : 0.0) / uFarRect.z;
}
/** The map only knows outlines from above; noise bends them in and out with height, or clouds would have upright walls. */
vec2 cloudWarp(vec3 p) {
  vec4 w = textureLod(uNoise, (p - uDrift) * vec3(0.0021, 0.0026, 0.0021) + vec3(0.0, 0.0, 0.43), 0.0);
  return (w.gb - vec2(0.42, 0.5)) * vec2(300.0, 420.0);
}
/** Density at a point; h is the height in the cloud, 0 at its base. fine: how much detail, 0 to 2. Below 0 outside: roughly how far away the cloud is, as a share of its thickness. */
float cloudAt(vec3 p, vec4 m, int fine, out float h) {
  float base = uAlt.x + m.g / uAlt.y, thick = m.b / uAlt.z + 1.0;
  h = (p.y - base) / thick;
  float top = sqrt(max(m.r, 0.0)), body = (top - h) * smoothstep(0.0, 0.25, top);
  if (m.a < 0.01 || h < -0.04 || body < 0.0) return min(min(h, body), 0.0);
  vec3 q = p - uDrift;
  vec4 n = textureLod(uNoise, q * vec3(0.00092, 0.00110, 0.00092), 0.0);
  // big billows push the outline in and out, more so towards the top
  float big = smoothstep(0.34, 0.80, n.r), up = clamp(h * 1.5, 0.0, 1.0);
  float d = body * 1.45 - (1.0 - big) * mix(0.38, 0.54, up) - 0.14 * up + 0.10 * m.a - 0.02;
  // a young cloud begins as a few wisps, an old one ends as such
  float full = smoothstep(0.02, 0.32, m.a);
  d -= 0.42 * (1.0 - full);
  if (fine > 0 && d > -0.05 && d < 0.75) {
    vec4 f = textureLod(uNoise, q * vec3(0.0034, 0.0038, 0.0034) + 0.31, 0.0);
    float mid = smoothstep(0.30, 0.82, f.r), edge = 1.0 - smoothstep(0.15, 0.75, d);
    d -= (1.0 - mid) * 0.34 * edge;
    if (fine > 1 && d > -0.05) {
      vec4 s = textureLod(uNoise, q * vec3(0.0125, 0.0135, 0.0125) + 0.67, 0.0);
      d -= (1.0 - smoothstep(0.25, 0.80, s.r)) * 0.17 * edge;
    }
  }
  // the air condenses at one height: flat below, with a few wisps
  d = min(d, (h + 0.028 - 0.05 * smoothstep(0.55, 0.9, n.g)) * 4.0);
  return clamp(d * 5.5, 0.0, 1.0) * mix(0.35, 1.0, m.a) * full;
}
`;

const MARCH_FRAG = /* glsl */ `
in vec2 vNdc;
uniform vec4 uTan; // from the middle of the picture to its edges; shift of the middle
uniform vec2 uSlab;   // lowest base, highest top
uniform float uFrame;
uniform vec2 uShift; // part of a pixel, different every time
uniform vec3 uGroundLight;
layout(location = 0) out vec4 outColor;  // light, share of the background that is hidden
layout(location = 1) out vec4 outDepth;
${DENSITY}
float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5); }
void main() {
  vec3 d = normalize(vec3((vNdc + uShift + uTan.zw) * uTan.xy, -1.0) * mat3(viewMatrix)), eye = uCam;
  outColor = vec4(0.0);
  outDepth = vec4(6e4); // as far as half precision goes
  // where the ray crosses the cloud layer; far away the layer sinks with the curve of the earth
  vec2 hit = vec2(uSlab.x - eye.y, uSlab.y - eye.y) / (abs(d.y) < 1e-4 ? 1e-4 : d.y);
  float t0 = max(min(hit.x, hit.y), 0.0), t1 = min(max(hit.x, hit.y), 62000.0);
  if (t1 <= t0 || t0 > 60000.0) return;
  float noise = fract(52.9829189 * fract(dot(gl_FragCoord.xy + uFrame * vec2(5.588238, 3.273), vec2(0.06711056, 0.00583715))));
  float t = t0 + noise * max(30.0, t0 * 0.02), clear = 1.0, sumT = 0.0, sumW = 0.0;
  float mu = dot(d, uSunDir);
  float ph0 = mix(hg(mu, 0.72), hg(mu, -0.22), 0.42), ph1 = mix(hg(mu, 0.36), hg(mu, -0.11), 0.5);
  float deep = mix(0.10, 0.17, smoothstep(0.0, 0.4, uSunDir.y)); // a low sun leaves the shady sides to the blue of the sky
  vec3 col = vec3(0.0);
  vec4 m = vec4(0.0);
  float od = 0.0;
  for (int i = 0, n = 0; i < STEPS + 48 && n < STEPS; i++) {
    if (t > t1 || clear < 0.02) break;
    vec3 p = eye + d * t;
    p.y += dot(d.xz, d.xz) * t * t * CURVE;
    if (m.a < 0.01) {
      float free = cloudFree(p.xz);
      if (free > 0.0) { t += free; continue; }
    }
    n++;
    float ds = t < 2720.0 ? mix(24.0, 34.0, min(t / 500.0, 1.0)) : t * 0.0125;
    vec2 warp = cloudWarp(p);
    m = cloudMap(p.xz + warp);
    if (m.a < 0.01) { t += ds * (1.4 + noise); continue; }
    float h, den = cloudAt(p, m, t < 12000.0 ? 2 : 1, h);
    if (den <= 0.0) { t += max(ds * 0.9, -0.6 * den * (m.b / uAlt.z)); continue; }
    // sunlight that reaches this point; behind the first veils it hardly changes any more
    float l = 24.0, at = 12.0;
    if (clear > 0.3) od = 0.0;
    if (clear > 0.3) for (int k = 0; k < LIGHT; k++) {
      vec3 q = p + uSunDir * at;
      vec4 mq = cloudMap(q.xz + warp);
      float hq;
      if (mq.a > 0.01) od += max(cloudAt(q, mq, k < 2 ? 1 : 0, hq), 0.0) * l;
      l *= 1.9; at += l * 0.75;
    }
    float sig = 0.040, tau = od * sig * 0.9, e = sig * den;
    float powder = 1.0 - 0.55 * exp(-den * 3.0 - tau * 2.0);
    // light that was scattered many times gets further than Beer's law says
    float sun = (exp(-tau) * ph0 * 0.80 + exp(-tau * 0.25) * ph1 * 0.42 + exp(-tau * 0.06) * deep) * powder;
    vec3 sky = uAmbient * (0.60 + 0.80 * clamp(h, 0.0, 1.0)) + uGroundLight * (1.0 - clamp(h * 1.5, 0.0, 0.85));
    vec3 light = uSunLight * sun * 1.22 + sky;
    float step_ = ds * 0.72, trans = exp(-e * step_);
    float w = clear * (1.0 - trans);
    col += light * w;
    sumT += t * w; sumW += w;
    clear *= trans;
    t += step_;
  }
  if (sumW < 0.004) return;
  outColor = vec4(col, 1.0 - clear);
  outDepth = vec4(sumT / sumW);
}
`;

/**
 * Puts the new picture on top of the ones before. Its pixels lie a little elsewhere every time, so
 * a history of twice the size slowly fills with detail that no single picture has.
 */
const BLEND_FRAG = /* glsl */ `
in vec2 vNdc;
uniform sampler2D uNow;
uniform sampler2D uNowDepth;
uniform sampler2D uOld;
uniform vec4 uTan; // from the middle of the picture to its edges; shift of the middle
uniform vec2 uShift;
uniform mat4 uOldView;  // world, relative to the camera now, to clip space of the last picture
uniform vec3 uMoved;
uniform float uKeep;
const vec2 NEAR[5] = vec2[5](vec2(0.0), vec2(1.0, 0.0), vec2(0.0, 1.0), vec2(-1.0, 0.0), vec2(0.0, -1.0));
layout(location = 0) out vec4 outColor;
layout(location = 1) out vec4 outDepth;
void main() {
  ivec2 size = textureSize(uNow, 0);
  vec2 p = (vNdc - uShift) * 0.5 * vec2(size) + 0.5 * vec2(size) - 0.5, near = floor(p + 0.5);
  vec4 sum = vec4(0.0), lo = vec4(1e9), hi = vec4(-1e9);
  float all_ = 0.0;
  for (int k = 0; k < 5; k++) {
    vec2 at = near + NEAR[k], off = at - p;
    vec4 c = texelFetch(uNow, clamp(ivec2(at), ivec2(0), size - 1), 0);
    float w = exp(-2.2 * dot(off, off));
    sum += c * w; all_ += w;
    lo = min(lo, c); hi = max(hi, c);
  }
  outColor = vec4(0.0); outDepth = vec4(6e4);
  if (hi.a <= 0.0) return; // empty sky, most of the picture
  float dep = 6e4;
  for (int k = 0; k < 5; k++) dep = min(dep, texelFetch(uNowDepth, clamp(ivec2(near + NEAR[k]), ivec2(0), size - 1), 0).r);
  vec4 now = sum / all_;
  outDepth = vec4(dep);
  vec3 d = normalize(vec3((vNdc + uTan.zw) * uTan.xy, -1.0) * mat3(viewMatrix));
  vec4 c = uOldView * vec4(d * min(dep, 50000.0) + uMoved, 1.0);
  vec2 q = c.xy / c.w * 0.5 + 0.5, off = near - p;
  bool seen = uKeep > 0.0 && c.w > 0.0 && all(greaterThan(q, vec2(0.0))) && all(lessThan(q, vec2(1.0)));
  // a sample that lies right here counts for more than one that lies between
  outColor = seen ? mix(clamp(texture(uOld, q), lo, hi), now, (1.0 - uKeep) * (0.25 + 1.5 * exp(-5.0 * dot(off, off)))) : now;
}
`;

/** The picture is laid over the view in tiles; those without clouds shrink to nothing and cost nothing. */
const TILES = [40, 24] as const;
const SHOW_VERT = /* glsl */ `
in vec3 position; // tile, corner of a tile
uniform sampler2D uImage;
uniform vec4 uTan; // from the middle of the picture to its edges; shift of the middle
uniform mat4 uSeen;
out vec2 vNdc;
vec2 old(vec2 ndc) {
  vec4 c = uSeen * vec4(vec3((ndc + uTan.zw) * uTan.xy, -1.0) * mat3(viewMatrix), 1.0);
  return c.w > 0.0 ? c.xy / c.w * 0.5 + 0.5 : vec2(-1.0);
}
void main() {
  vec2 n = vec2(${TILES[0]}.0, ${TILES[1]}.0), at = position.xy;
  float full = 0.0;
  for (int j = 0; j < 7; j++) for (int i = 0; i < 7; i++) full = max(full, textureLod(uImage, old((at + (vec2(float(i), float(j)) - 0.5) / 6.0) / n * 2.0 - 1.0), 0.0).a);
  vec2 corner = vec2(mod(position.z, 2.0), floor(position.z * 0.5));
  vNdc = (at + corner) / n * 2.0 - 1.0;
  gl_Position = full > 0.002 ? vec4(vNdc, 0.5, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
}
`;
const SHOW_FRAG = /* glsl */ `
in vec2 vNdc;
uniform sampler2D uImage;
uniform sampler2D uDepthImage;
uniform vec4 uTan; // from the middle of the picture to its edges; shift of the middle
uniform vec4 uClip; // projection z terms, reversed
uniform mat4 uSeen; // the view for which the clouds were last computed
out vec4 fragColor;
/** Smooth enlargement: a cubic B-spline out of four filtered reads, and a fifth to bring back the edges it softens. */
vec4 enlarge(sampler2D t, vec2 uv) {
  vec2 size = vec2(textureSize(t, 0)), p = uv * size - 0.5, i = floor(p), f = p - i;
  vec2 w0 = (1.0 - f) * (1.0 - f) * (1.0 - f) / 6.0, w1 = (4.0 - 6.0 * f * f + 3.0 * f * f * f) / 6.0, w3 = f * f * f / 6.0, w2 = 1.0 - w0 - w1 - w3;
  vec2 g0 = w0 + w1, g1 = w2 + w3, a = (i - 0.5 + w1 / g0) / size, b = (i + 1.5 + w3 / g1) / size;
  vec4 soft = (texture(t, a) * g0.x + texture(t, vec2(b.x, a.y)) * g1.x) * g0.y + (texture(t, vec2(a.x, b.y)) * g0.x + texture(t, b) * g1.x) * g1.y;
  vec4 c = max(mix(soft, texture(t, uv), 1.4), vec4(0.0));
  return vec4(c.rgb, min(c.a, 1.0));
}
void main() {
  vec3 ray = vec3((vNdc + uTan.zw) * uTan.xy, -1.0), dir = ray * mat3(viewMatrix);
  vec4 q = uSeen * vec4(dir, 1.0);
  vec2 uv = q.xy / q.w * 0.5 + 0.5;
  if (max(abs(uv.x - 0.5), abs(uv.y - 0.5)) > 0.54 || textureLod(uImage, uv, 0.0).a < 0.001) discard; // seen only now: rather nothing than the edge drawn out
  vec4 c = enlarge(uImage, uv);
  if (c.a < 0.004) discard;
  float t = min(texture(uDepthImage, uv).r, 60000.0);
  vec3 rel = normalize(dir) * t, ext, ins;
  float z = -t / length(ray), clip = (uClip.x * z + uClip.y) / -z;
  gl_FragDepth = uClip.z > 0.5 ? clip : clip * 0.5 + 0.5;
  aerialThrough(rel, 1.0, ext, ins);
  fragColor = vec4(finish(c.rgb / c.a * ext + ins) + DITHER, c.a);
}
`;

export interface VolumeQuality { share: number; steps: number; light: number }

const target = (w: number, h: number) => {
  const t = new THREE.WebGLRenderTarget(w, h, { count: 2, type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false });
  return t;
};

export class VolumeClouds {
  /** Drawn with the scene, over everything that lies behind the clouds. */
  readonly mesh: THREE.Mesh;
  private readonly scene = new THREE.Scene();
  private readonly quad: THREE.Mesh;
  private readonly cam = new THREE.OrthographicCamera();
  private readonly maps: THREE.WebGLRenderTarget[];
  private readonly lobes = new THREE.InstancedBufferGeometry();
  private readonly mapMat: THREE.RawShaderMaterial;
  private readonly mapScene = new THREE.Scene();
  private readonly march: THREE.RawShaderMaterial;
  private readonly blend: THREE.RawShaderMaterial;
  private readonly show: THREE.RawShaderMaterial;
  private now: THREE.WebGLRenderTarget | null = null;
  private hist: THREE.WebGLRenderTarget[] = [];
  private version = -1;
  private frame = 0;
  private fresh = true;
  private readonly at = new THREE.Vector3(1e9, 0, 0);
  private readonly lastCam = new THREE.Vector3();
  /** Where the last picture looked, and how closely. */
  private readonly look = new THREE.Vector3();
  private lastZoom = 1;
  private readonly lastSun = new THREE.Vector3();
  private readonly lastLight = new THREE.Vector3();
  private readonly lastView = new THREE.Matrix4();
  private readonly noise: { value: THREE.Data3DTexture };
  private readonly alt = { value: new THREE.Vector3(0, 1, 1) };
  private readonly rects = [{ value: new THREE.Vector4() }, { value: new THREE.Vector4() }];
  private readonly drift = { value: new THREE.Vector3() };
  ready = false;
  /** Last picture in the size before. */
  private worn: THREE.WebGLRenderTarget | null = null;
  private count = 0;

  /** One of each material, to build their shaders ahead of time. */
  get shaders() {
    const s = new THREE.Scene();
    for (const m of [this.march, this.blend]) s.add(new THREE.Mesh(this.quad.geometry, m));
    return s.add(new THREE.Mesh(this.lobes, this.mapMat));
  }

  static supported(r: THREE.WebGLRenderer) {
    return r.extensions.has('EXT_color_buffer_float') || r.extensions.has('EXT_color_buffer_half_float');
  }

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly q: VolumeQuality) {
    this.noise = { value: new THREE.Data3DTexture(new Uint8Array([128, 128, 128, 128]), 1, 1, 1) };
    this.noise.value.needsUpdate = true;
    const N = 64;
    void painted({ noise: N }).then((d) => {
      const t = new THREE.Data3DTexture(d, N, N, N);
      t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
      t.minFilter = t.magFilter = THREE.LinearFilter;
      t.unpackAlignment = 1;
      t.needsUpdate = true;
      this.noise.value.dispose();
      this.noise.value = t;
      this.ready = this.fresh = true;
    });
    this.maps = [0, 1].map(() => new THREE.WebGLRenderTarget(512, 512, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapNearestFilter, magFilter: THREE.LinearFilter }));
    this.lobes.setAttribute('corner', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), 2));
    this.lobes.setIndex([0, 1, 2, 2, 1, 3]);
    this.mapMat = sharedMaterial({ vertexShader: MAP_VERT, fragmentShader: MAP_FRAG, depthTest: false, depthWrite: false, transparent: true, side: THREE.DoubleSide, blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, uniforms: { uRect: { value: new THREE.Vector4() }, uAlt: this.alt } });
    const mm = new THREE.Mesh(this.lobes, this.mapMat);
    mm.frustumCulled = false;
    this.mapScene.add(mm);
    const field = { uNear: { value: this.maps[0].texture }, uFar: { value: this.maps[1].texture }, uNearRect: this.rects[0], uFarRect: this.rects[1], uAlt: this.alt, uNoise: this.noise, uDrift: this.drift };
    const flat = { depthTest: false, depthWrite: false };
    this.march = sharedMaterial({ vertexShader: FULL_VERT, fragmentShader: `#define STEPS ${q.steps}\n#define LIGHT ${q.light}\n` + MARCH_FRAG, ...flat, uniforms: { ...field, uTan: { value: new THREE.Vector4() }, uSlab: { value: new THREE.Vector2() }, uFrame: { value: 0 }, uShift: { value: new THREE.Vector2() }, uGroundLight: { value: new THREE.Vector3() } } });
    this.blend = sharedMaterial({ vertexShader: FULL_VERT, fragmentShader: BLEND_FRAG, ...flat, uniforms: { uNow: { value: null }, uNowDepth: { value: null }, uOld: { value: null }, uTan: this.march.uniforms.uTan, uShift: this.march.uniforms.uShift, uOldView: { value: new THREE.Matrix4() }, uMoved: { value: new THREE.Vector3() }, uKeep: { value: 0.9 } } });
    this.show = sharedMaterial({ vertexShader: SHOW_VERT, fragmentShader: SHOW_FRAG, transparent: true, depthWrite: false, depthTest: true, uniforms: { uImage: { value: null }, uDepthImage: { value: null }, uTan: this.march.uniforms.uTan, uClip: { value: new THREE.Vector4() }, uSeen: { value: new THREE.Matrix4() } } });
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    this.quad = new THREE.Mesh(tri, this.march);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
    const tiles = new THREE.BufferGeometry(), [tw, th] = TILES, pos = new Float32Array(tw * th * 12), idx = new Uint16Array(tw * th * 6);
    for (let k = 0; k < tw * th; k++) {
      for (let c = 0; c < 4; c++) pos.set([k % tw, Math.floor(k / tw), c], (k * 4 + c) * 3);
      idx.set([0, 1, 2, 2, 1, 3].map((v) => v + k * 4), k * 6);
    }
    tiles.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    tiles.setIndex(new THREE.BufferAttribute(idx, 1));
    this.mesh = new THREE.Mesh(tiles, this.show);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 15;
    this.mesh.visible = false;
  }

  private at4: THREE.InstancedBufferAttribute | null = null;
  private more4: THREE.InstancedBufferAttribute | null = null;

  /** Clouds as lobes: one main dome and smaller ones leaning on it. */
  private gather(field: Clouds) {
    let lo = Infinity, hi = -Infinity, thick = 1;
    field.clouds.forEach((c) => { if (c.life > 0.03) { lo = Math.min(lo, c.y); hi = Math.max(hi, c.y); thick = Math.max(thick, c.h * 2.6); } });
    if (lo === Infinity) { this.count = 0; return; }
    this.alt.value.set(lo - 1, 1 / Math.max(1, hi - lo + 2), 1 / thick);
    // This happens five times a second: the same memory serves again and again.
    const most = field.clouds.length * 13;
    if (!this.at4 || this.at4.count < most) {
      this.lobes.setAttribute('iAt', (this.at4 = new THREE.InstancedBufferAttribute(new Float32Array(most * 4), 4).setUsage(THREE.DynamicDrawUsage)));
      this.lobes.setAttribute('iMore', (this.more4 = new THREE.InstancedBufferAttribute(new Float32Array(most * 4), 4).setUsage(THREE.DynamicDrawUsage)));
    }
    const a = this.at4.array, b = this.more4!.array;
    let o = 0;
    for (const c of field.clouds) {
      if (c.life <= 0.03) continue;
      const from = o, H = lobes(c, (x, z, r, top) => { a[o] = x; a[o + 1] = z; a[o + 2] = r; a[o + 3] = top; o += 4; });
      for (let k = from; k < o; k += 4) { b[k] = c.y; b[k + 1] = H; b[k + 2] = c.life; }
    }
    this.count = o / 4;
    for (const t of [this.at4, this.more4!]) { t.clearUpdateRanges(); t.addUpdateRange(0, o); t.needsUpdate = true; }
    this.lobes.instanceCount = this.count;
    this.march.uniforms.uSlab.value.set(lo - 30, hi + thick);
  }

  /** @param rest at very high frame rates the clouds are only computed for every second picture and moved along in between */
  render(field: Clouds | null, camera: THREE.PerspectiveCamera, wind: { x: number; z: number }, dt: number, width: number, height: number, rest = false) {
    const r = this.renderer;
    if (!field || !this.ready) { this.mesh.visible = false; return; }
    this.frameTime += dt;
    if (rest && !this.fresh && !this.rested && this.mesh.visible && this.lastCam.distanceTo(camera.position) < 3) {
      this.rested = true;
      this.aim(camera);
      return;
    }
    const cam = camera.position;
    this.rested = false;
    this.mesh.visible = false;
    dt = this.frameTime;
    this.frameTime = 0;
    // A cut to another place, other weather or another time of day: nothing of the last picture is of use.
    const sun = shared.uSunDir.value, light = shared.uSunLight.value;
    const e = camera.matrixWorldInverse.elements, look = this.look, turned = Math.abs(look.x * e[2] + look.y * e[6] + look.z * e[10]) < 0.94 || Math.abs(Math.log(this.lastZoom / camera.projectionMatrix.elements[5])) > 0.2;
    look.set(e[2], e[6], e[10]); this.lastZoom = camera.projectionMatrix.elements[5];
    if (turned || field !== this.field || this.lastCam.distanceTo(cam) > 300 || this.lastSun.distanceTo(sun) > 0.012 || this.lastLight.distanceTo(light) > 0.05 * light.length()) { this.fresh = true; if (field !== this.field) this.version = -1; }
    this.field = field;
    this.lastSun.copy(sun);
    this.lastLight.copy(light);
    const old = r.getRenderTarget(), auto = r.autoClear, clear = r.getClearColor(this.tone), alpha = r.getClearAlpha();
    r.autoClear = false;
    // The billows drift with the wind and keep rising, so clouds are never still.
    this.drift.value.x += wind.x * dt * 0.35; this.drift.value.z += wind.z * dt * 0.35; this.drift.value.y += dt * 1.1;
    if (field.version !== this.version || this.at.distanceTo(cam) > 900) {
      if (field.version !== this.version && (this.fresh || this.frame % 3 === 0)) { this.version = field.version; this.gather(field); }
      this.at.copy(cam);
      r.setClearColor(0x000000, 0);
      [22000, 122000].forEach((wide, k) => {
        const px = wide / 512, x = Math.round(cam.x / px) * px, z = Math.round(cam.z / px) * px;
        this.rects[k].value.set(x, z, 1 / wide, 0);
        this.mapMat.uniforms.uRect.value.copy(this.rects[k].value);
        r.setRenderTarget(this.maps[k]);
        r.clear(true, false, false);
        if (this.count) r.render(this.mapScene, this.cam);
      });
    }
    const w = Math.max(8, Math.round(width * this.q.share)), h = Math.max(8, Math.round(height * this.q.share));
    if (!this.now || this.now.width !== w || this.now.height !== h) {
      // What has settled so far stays, only its size changes.
      const kept = this.worn ?? this.hist[this.frame % 2 ? 1 : 0];
      this.now?.dispose();
      this.now = target(w, h);
      const next = [target(w * 2, h * 2), target(w * 2, h * 2)];
      for (const t of this.hist) if (t !== kept) t.dispose();
      this.worn = kept ?? null;
      this.hist = next;
    }
    if (this.count) {
      const u = this.march.uniforms, b = this.blend.uniforms, s = shared, g = s.uSunLight.value;
      const halton = (i: number, b: number) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
      // full-screen passes need the real camera's view for their rays
      const pass = (m: THREE.RawShaderMaterial, t: THREE.WebGLRenderTarget) => { this.quad.material = m; r.setRenderTarget(t); r.render(this.scene, camera); };
      this.aim(camera);
      u.uGroundLight.value.set(g.x * 0.075, g.y * 0.085, g.z * 0.06).multiplyScalar(Math.max(0, s.uSunDir.value.y));
      // Without a past the first picture is put together out of several, or it would be grainy.
      for (let k = 0, n = this.fresh ? 6 : 1; k < n; k++) {
        this.frame++;
        u.uFrame.value = this.frame % 64;
        u.uShift.value.set((halton((this.frame % 16) + 1, 2) * 2 - 1) / w, (halton((this.frame % 16) + 1, 3) * 2 - 1) / h);
        pass(this.march, this.now);
        const [from, to] = this.frame % 2 ? this.hist : [this.hist[1], this.hist[0]];
        b.uNow.value = this.now.textures[0]; b.uNowDepth.value = this.now.textures[1]; b.uOld.value = (this.worn ?? from).textures[0];
        b.uOldView.value.copy(this.lastView);
        b.uMoved.value.copy(cam).sub(this.lastCam);
        b.uKeep.value = this.fresh ? (k ? 1 - 1.2 / (k + 1) : 0) : 0.88;
        pass(this.blend, to);
        this.worn?.dispose();
        this.worn = null;
        this.lastCam.copy(cam);
        this.lastView.copy(camera.matrixWorldInverse).setPosition(0, 0, 0).premultiply(camera.projectionMatrix);
        this.show.uniforms.uImage.value = to.textures[0];
        this.show.uniforms.uDepthImage.value = to.textures[1];
      }
      this.fresh = false;
      this.show.uniforms.uSeen.value.copy(this.lastView);
      this.mesh.visible = true;
    }
    r.setRenderTarget(old);
    r.autoClear = auto;
    r.setClearColor(clear, alpha);
  }

  private aim(camera: THREE.PerspectiveCamera) {
    const e = camera.projectionMatrix.elements, n = camera.near, f = camera.far, back = this.renderer.capabilities.reversedDepthBuffer;
    // not out of the matrix: before its first picture a camera has the usual one
    if (back) this.show.uniforms.uClip.value.set(n / (f - n), (f * n) / (f - n), 1, 0); else this.show.uniforms.uClip.value.set(-(f + n) / (f - n), (-2 * f * n) / (f - n), 0, 0);
    this.show.uniforms.uTan.value.set(1 / e[0], 1 / e[5], e[8], e[9]); // the menu shifts the view to the side
  }
  private rested = false;
  private field: Clouds | null = null;
  private frameTime = 0;
  private readonly tone = new THREE.Color();

  dispose() {
    this.now?.dispose();
    this.worn?.dispose();
    for (const t of [...this.hist, ...this.maps]) t.dispose();
    this.noise.value.dispose();
    this.lobes.dispose();
    this.quad.geometry.dispose();
    this.mesh.geometry.dispose();
    for (const m of [this.mapMat, this.march, this.blend, this.show]) m.dispose();
    this.mesh.removeFromParent();
  }
}
