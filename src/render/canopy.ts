/**
 * The canopy and its lines. The shape lives in the vertex shader as a function of span and
 * chord, driven by the physics: every strip's inflation, both brakes and the speed bar. The
 * lines follow the same function, so they always meet the cloth.
 */
import * as THREE from 'three';
import { STRIPS, type Glider } from '../sim/glider';
import type { WingSpec } from '../sim/wings';
import { shared, sharedMaterial } from './shared';
import { lin } from './sdf';

const SHAPE = /* glsl */ `
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform float uInfl[${STRIPS}];
uniform vec4 uGeo;   // arc radius, arc centre height, half angle, root chord
uniform vec4 uCtl;   // brake left, brake right, bar pitch, inflation
uniform vec2 uLife;  // time, roughness
uniform float uLie;  // 1 when it is down on the ground
uniform vec3 uDrape[9]; // how far the ground is above its plane, from the left to the right tip, at the leading edge, half way and at the trailing edge

float inflAt(float s) {
  // a smooth curve through the strips: cloth folds in bends, not in corners
  float f = clamp((s * 0.5 + 0.5) * float(${STRIPS}), 0.0, float(${STRIPS}) - 1e-3), t = fract(f);
  int i = int(f);
  return uInfl[max(i - 1, 0)] * 0.5 * (1.0 - t) * (1.0 - t) + uInfl[i] * (0.5 + t - t * t) + uInfl[min(i + 1, ${STRIPS - 1})] * 0.5 * t * t;
}
float chordAt(float s) { return uGeo.w * sqrt(max(0.004, 1.0 - pow(0.955 * abs(s), 2.5))); }

vec3 canopy(float s, float c, float side, float bulge) {
  float phi = s * uGeo.z, full = pow(uCtl.w, 1.0 + 1.6 * s * s), infl = inflAt(s) * full; // it fills from the middle
  vec3 n0 = vec3(sin(phi), cos(phi), 0.0);
  float ch = chordAt(s);
  float yt = 0.86 * (0.2969 * sqrt(c) - 0.1260 * c - 0.3516 * c * c + 0.2843 * c * c * c - 0.1036 * c * c * c * c);
  float a = abs(s), tip = max(0.0, a - 0.95) * 20.0;
  yt *= sqrt(max(0.0, 1.0 - tip * tip)); // the last cell is sewn shut
  vec2 f = vec2(c, 0.12 * c * (1.0 - c) * (1.0 - 0.55 * c) + side * yt * (side > 0.0 ? 1.0 : 0.62));
  float b = s < 0.0 ? uCtl.x : uCtl.y;
  float w = smoothstep(0.02, 0.32, a) * (1.0 - 0.3 * smoothstep(0.86, 1.0, a));
  float te = smoothstep(0.55, 1.0, c);
  f.y -= b * w * te * te * 0.27;
  f.x -= b * w * te * te * 0.06;
  f.y = f.y * mix(0.3, 1.0, infl) + side * bulge * infl;
  // cloth is never quite still
  f.y += (0.004 + 0.012 * uLife.y) * te * sin(uLife.x * 9.0 + s * 21.0 + c * 6.0);
  float ci = cos(uCtl.z), si = sin(uCtl.z);
  vec2 q = vec2((f.x - 0.28) * ch, f.y * ch);
  vec3 p = n0 * (uGeo.x + q.y * ci - q.x * si) + vec3(0.0, uGeo.y, q.x * ci + q.y * si + 0.42 * s * s);
  float d = 1.0 - infl;
  if (d > 0.001) {
    // no air inside: the nose tucks under and back, the cloth hangs in folds
    p -= n0 * d * ch * (0.62 - 0.25 * c + 0.07 * sin(s * 43.0 + 4.0 * sin(c * 3.0 + s * 11.0) + uLife.x * 1.3) + 0.04 * sin(c * 11.0 - s * 29.0));
    p.z += d * ch * (0.3 + 0.55 * (1.0 - c) * (1.0 - c));
    p.x -= sign(s) * d * a * 0.9;
    p += d * 0.13 * vec3(sin(uLife.x * 19.0 + s * 23.0 + c * 5.0), cos(uLife.x * 23.0 + s * 17.0 + c * 3.0), sin(uLife.x * 17.0 + c * 9.0 + s * 11.0));
  }
  if (uLie > 0.001) {
    // Laid out for take-off: on its back in a horseshoe, trailing edge towards the pilot, the openings at the far edge
    // a little raised. -z is up here.
    float fold = sin(s * 31.0 + 3.0 * sin(c * 4.0 + s * 9.0)) * sin(c * 7.0 + s * 13.0), wave = 0.5 + 0.5 * sin(s * 9.4 + 1.3), lip = exp(-c * c * 60.0);
    float up = 0.055 + 0.03 * fold + 0.045 * wave * (1.0 - c) + lip * (0.05 + 0.11 * wave);
    if (side > 0.0) up = mix(0.015, up, exp(-c * c * 1200.0)); // the cloth below comes up round the nose
    up += 0.02 * uLife.y * sin(uLife.x * 5.0 + s * 8.0) * (1.0 - c);
    float dt = clamp(s, -1.0, 1.0) * 4.0 + 4.0, di = min(floor(dt), 7.0), df = dt - di;
    df = mix(df, df * df * (3.0 - 2.0 * df), 0.4);
    vec3 dr = mix(uDrape[int(di)], uDrape[int(di) + 1], df);
    float rise = dot(dr, vec3((1.0 - c) * (1.0 - 2.0 * c), 4.0 * c * (1.0 - c), c * (2.0 * c - 1.0)));
    up += rise;
    vec3 q0 = n0 * (uGeo.x + (0.35 - c * 0.94) * ch * (1.0 - 0.05 * wave)) + vec3(-sign(s) * a * a * 0.5, uGeo.y, -up);
    // while it stands up or comes down, the trailing edge drags over the ground towards the pilot
    float under = max(0.0, dot(dr, vec3(0.164, 0.932, -0.096)) + 0.03 + p.z);
    p.z -= under;
    p -= n0 * under * 0.9;
    p = mix(p, q0, uLie * max(smoothstep(0.6, 0.2, full), smoothstep(-0.7, 0.0, rise))); // what is empty, and what has come down to the ground
  }
  return p;
}
`;

const VERT = SHAPE + /* glsl */ `
in vec3 position; // s, c, side
uniform float uCells;
out vec3 vN;
out vec3 vT;
out vec3 vSc;
out vec3 vRel;
out vec3 vExt;
out vec3 vIns;
out float vSun;
uniform vec3 uSun; // where it is, in the wing's own axes
/** Sun that is left inside the arc: the far half of the wing may stand before it. */
float past(vec3 p) {
  vec2 o = p.xy - vec2(0.0, uGeo.y), d = uSun.xy;
  float t = -2.0 * dot(o, d) / max(dot(d, d), 1e-3);
  if (t < 0.5) return 1.0;
  vec3 q = vec3(o, p.z) + uSun * t;
  float s = atan(q.x, q.y) / uGeo.z, a = abs(s), ch = chordAt(min(a, 1.0)), z = q.z - 0.42 * s * s;
  return 1.0 - 0.85 * uCtl.w * smoothstep(1.02, 0.96, a) * smoothstep(-0.34, -0.22, z / ch) * smoothstep(0.77, 0.65, z / ch);
}
void main() {
  float s = position.x, c = position.y, side = position.z;
  float cell = (s * 0.5 + 0.5) * uCells;
  float bul = 0.012 * sin(PI * fract(cell)) * smoothstep(0.0, 0.05, c) * (1.0 - smoothstep(0.55, 1.0, c));
  vec3 p = canopy(s, c, side, bul);
  float e = 0.006;
  float s1 = s > 0.0 ? s - e : s + e, c1 = c > 0.5 ? c - e : c + e;
  vec3 ds = (canopy(s1, c, side, 0.0) - canopy(s, c, side, 0.0)) * (s > 0.0 ? -1.0 : 1.0);
  vec3 dc = (canopy(s, c1, side, 0.0) - canopy(s, c, side, 0.0)) * (c > 0.5 ? -1.0 : 1.0);
  vec3 n = normalize(cross(dc, ds)) * side;
  mat3 m = mat3(modelMatrix);
  vN = m * n;
  vT = m * normalize(ds);
  vSc = position;
  vSun = uLie > 0.0 ? 1.0 : past(p);
  vec3 rel = (modelViewMatrix * vec4(p, 1.0)).xyz * mat3(viewMatrix);
  vRel = rel;
  gl_Position = project(rel);
  aerialThrough(rel, uSunSeen, vExt, vIns);
}
`;

const FRAG = /* glsl */ `
in vec3 vN;
in vec3 vT;
in vec3 vSc;
in vec3 vRel;
in vec3 vExt;
in vec3 vIns;
in float vSun;
uniform float uCells;
uniform vec3 uTop;
uniform vec3 uAccent;
uniform vec3 uAccent2;
uniform vec3 uBottom;
uniform int uPattern;
out vec4 fragColor;

/** Triangle wave between 0 and 1. */
float tri(float x) { return abs(fract(x) * 2.0 - 1.0); }
/** Stripes of equal width, softened over w. */
float stripes(float x, float w) { return smoothstep(-w, w, abs(fract(x) - 0.5) - 0.25); }

/** Colours laid out over the cloth: s across the span, c along the chord from the nose. */
vec3 livery(float s, float c, float a, float ws, float wc) {
  float nose = 1.0 - smoothstep(0.055 - wc, 0.075 + wc, c), tip = smoothstep(0.9 - ws, 0.9 + ws, a);
  if (uPattern == 1) {
    vec3 q = mix(uTop, uAccent, smoothstep(0.02, 0.9, c + 0.10 * a));
    return mix(mix(q, uAccent2, nose), uAccent2, smoothstep(0.93 - ws, 0.93 + ws, a));
  }
  if (uPattern == 2) {
    float h = (s * 0.5 + 0.5) * 6.0, w = max(ws * 3.0, 0.01), i = floor(h), f = fract(h);
    const vec3 R[7] = vec3[7](vec3(0.80, 0.035, 0.025), vec3(0.93, 0.27, 0.012), vec3(0.93, 0.68, 0.015), vec3(0.05, 0.44, 0.085), vec3(0.02, 0.22, 0.68), vec3(0.17, 0.045, 0.42), vec3(0.17, 0.045, 0.42));
    int b = clamp(int(i), 0, 5);
    return mix(mix(R[b], R[b + 1], smoothstep(1.0 - 2.0 * w, 1.0, f)), uAccent2, nose);
  }
  if (uPattern == 3) return mix(uTop, uAccent, max(stripes(a * 3.0 - c * 0.42 + 0.2, 3.0 * ws + 0.42 * wc), nose));
  if (uPattern == 4) {
    float r = atan(s * 2.7, 1.12 - c), w = fwidth(r) * 1.9 + 0.004;
    vec3 q = mix(uTop, uAccent, 1.0 - stripes(r * 1.91 + 0.5, w));
    return mix(q, uAccent2, nose);
  }
  if (uPattern == 5) {
    float x = stripes(s * 5.0 + 0.25, ws * 5.0) , y = stripes(c * 1.75 + 0.1, wc * 1.75);
    return mix(mix(uTop, uAccent, x * (1.0 - y) + y * (1.0 - x)), uAccent2, nose);
  }
  if (uPattern == 6) {
    float ridge = 0.30 + 0.34 * tri(s * 2.1 + 0.5) + 0.12 * tri(s * 5.3 + 0.2) + 0.05 * tri(s * 13.0);
    float snow = 0.10 + 0.07 * tri(s * 9.0 + 0.4) + 0.05 * tri(s * 21.0), w = max(wc, 0.004);
    vec3 q = mix(uTop, uTop * 0.55, smoothstep(0.5, 0.0, c));
    float back = 0.22 + 0.36 * tri(s * 3.4 + 0.1) + 0.08 * tri(s * 8.0);
    q = mix(q, mix(uTop, uAccent, 0.45), smoothstep(back - w, back + w, c));
    q = mix(q, uAccent2, smoothstep(ridge - w, ridge + w, c));
    return mix(q, uAccent, smoothstep(ridge + snow - w, ridge + snow + w, c));
  }
  if (uPattern == 7) return mix(mix(uTop, uAccent, 0.35 + 0.3 * sin(s * 9.0 + c * 5.0)), uAccent2, max(nose, tip));
  if (uPattern == 8) {
    vec3 q = mix(uTop, uAccent2, smoothstep(0.35, 1.0, c) * 0.8);
    vec2 g = vec2(s * 21.0, c * 6.0), id = floor(g), f = fract(g) - 0.5;
    float h = fract(sin(dot(id, vec2(127.1, 311.7))) * 43758.5453), k = fract(h * 91.7);
    f -= vec2(h - 0.5, k - 0.5) * 0.7;
    float d = length(f * vec2(0.27, 0.42)), size = 0.012 + 0.030 * k * k;
    float w = fwidth(g.x) * 0.27;
    q = mix(q, uAccent, step(0.45, h) * smoothstep(size + w, size - w * 0.5, d) * min(1.0, size / max(w, 1e-4)));
    // the moon near one tip
    vec2 m = vec2((s - 0.55) * 5.4, (c - 0.45) * 2.4);
    return mix(q, uAccent, smoothstep(0.50, 0.46, length(m)) * smoothstep(0.42, 0.46, length(m - vec2(0.2, -0.12))));
  }
  return uTop;
}

float band(float x, float a, float b, float w) { return smoothstep(a - w, a + w, x) * (1.0 - smoothstep(b - w, b + w, x)); }

void main() {
  float s = vSc.x, c = vSc.y, a = abs(s), side = vSc.z;
  float cell = (s * 0.5 + 0.5) * uCells, f = fract(cell);
  float fw = max(fwidth(cell), 1e-4), ws = max(fwidth(a), 0.002), wc = max(fwidth(c), 0.002);
  vec3 col, over; // of the cloth one looks at, and of the upper one
  if (uPattern == 0) {
    // leading-edge band, sweeping stripes and tips
    float k = a + (c - 0.5) * 0.22, stripe = max(band(k, 0.42, 0.62, ws), smoothstep(0.86 - ws, 0.86 + ws, k)), line = band(k, 0.62, 0.66, ws);
    over = mix(mix(uTop, uAccent, stripe), uAccent2, line);
    col = side > 0.0 ? mix(over, uAccent2, 1.0 - smoothstep(0.055, 0.075, c)) : mix(mix(mix(uBottom, uTop, 0.25), uAccent, stripe), uAccent2, line);
  } else {
    // printed on the upper cloth, paler where one sees it from below
    col = over = livery(s, c, a, ws, wc);
    if (side < 0.0) col = mix(uBottom, col, 0.72);
  }
  float seam = smoothstep(0.5 - 0.6 * fw - 0.02, 0.5 - 0.1 * fw, abs(f - 0.5));
  seam = max(seam, 0.8 * smoothstep(0.6 * fw + 0.02, 0.1 * fw, abs(f - 0.5)) * smoothstep(0.835, 0.845, c)); // small ribs keep the trailing edge flat
  float seen = 1.0 - smoothstep(0.35, 1.2, fw);
  // ---- cell openings under the nose
  float mouth = side < 0.0 ? band(c, 0.012, 0.055, 0.004) * step(a, 0.9) * band(f, 0.1, 0.9, 0.04 + fw * 0.5) : 0.0;

  vec3 n = normalize(vN);
  vec3 t = normalize(vT);
  n = normalize(n + t * (cos(PI * f) * -0.42 * seen * (1.0 - smoothstep(0.7, 1.0, c)) + 0.16 * (texture(uDetail, vec2(cell * 0.11, c * 0.45)).b - 0.5)));
  vec3 v = normalize(vRel);
  vec3 world = vRel + uCam;
  float sun = sunAt(world) * vSun;
  float nl = dot(n, uSunDir);
  // Nylon: soft gloss on the lit side, and plenty of light shining through from behind.
  vec3 lit = uSunLight * sun * max(nl, 0.0) * 0.92 + uAmbient * (0.8 + 0.4 * n.y) + uSunLight * uSunDir.y * vec3(0.075, 0.08, 0.055) * (0.5 - 0.5 * n.y);
  // Against the light one sees the inside: ribs, the tapes along the line rows with the slanting ribs that rise from them, the stiffened nose.
  vec3 row = abs(c - vec3(0.10, 0.31, 0.56));
  float ribs = dot(1.6 - 0.6 * smoothstep(0.004, 0.007 + wc, row) - smoothstep(-0.004, 0.006 + wc, row - 0.11 * abs(fract(cell * 0.5) - 0.5)), vec3(1.0));
  vec3 through = uSunLight * sun * max(-nl, 0.0) * 0.66 * (1.0 - seen * (0.30 * seam + 0.13 * ribs + 0.22 * (1.0 - smoothstep(0.05, 0.075, c))));
  vec3 color = col * lit + col * sqrt(mix(col, over, 0.6)) * through; // tinted by both cloths
  color *= 1.0 - 0.32 * seam * seen;
  float h = pow(max(dot(reflect(v, n), uSunDir), 0.0), 26.0);
  color += uSunLight * h * 0.10 * sun + uAmbient * 0.30 * pow(max(1.0 - abs(dot(v, n)), 0.0), 3.0);
  if (uPattern == 7) { // metal
    vec3 r = reflect(v, n);
    color = mix(color, col * skyRadiance(normalize(vec3(r.x, max(r.y, 0.02), r.z))) * 1.6 + col * uSunLight * sun * pow(max(dot(r, uSunDir), 0.0), 40.0) * 3.0, 0.55);
  }
  color = mix(color, color * 0.12, mouth);
  color = color * vExt + vIns;
  fragColor = vec4(finish(color), 1.0);
}
`;

/** Lines are ribbons with their real thickness, covering as much of a pixel as they would: the same at every resolution, and no flicker far away. */
const LINE_VERT = SHAPE + /* glsl */ `
in vec4 position; // this end: s, c, t (0 riser .. 1 cloth), row 0 A 1 B 2 C 3 brake
in vec4 aOther;   // the other end
in float aSide;   // 1 left or right, 2 the same at the far end
in vec4 color;    // and thickness, mm
uniform vec3 uRiser[8];
uniform float uPx; // size of a pixel at 1 m
out vec3 vColor;
out vec3 vWide;    // across, pixel, thickness, m
out vec3 vExt;
out vec3 vIns;
vec3 end(vec4 k) {
  int row = int(k.w + 0.5), sd = k.x < 0.0 ? 0 : 1;
  vec3 p = mix(uRiser[sd * 4 + row], canopy(k.x, k.y, -1.0, 0.0), k.z);
  p.z += uLie * uLie * 1.3 * k.z * (1.0 - k.z); // they hang through while nothing pulls at them
  return (modelViewMatrix * vec4(p, 1.0)).xyz * mat3(viewMatrix);
}
void main() {
  vec3 rel = end(position), dir = normalize(end(aOther) - rel + vec3(0.0, 1e-5, 0.0)), across = cross(dir, normalize(rel));
  float d = length(rel), px = d * uPx, w = color.w * 0.001 * mix(1.0, 3.4, smoothstep(1.5, 15.0, d)), h = 0.5 * w + 0.6 * px;
  rel += across / max(length(across), 1e-3) * h * sign(aSide);
  vWide = vec3(abs(aSide) > 1.5 ? -h * sign(aSide) : h * aSide, px, w);
  float lit = length(cross(dir, uSunDir));
  vColor = color.rgb * (uSunLight * 0.72 * lit * sunAt(rel + uCam) + uAmbient);
  gl_Position = project(rel);
  aerialThrough(rel, uSunSeen, vExt, vIns);
}
`;
const LINE_FRAG = /* glsl */ `
in vec3 vColor;
in vec3 vWide;
in vec3 vExt;
in vec3 vIns;
uniform vec4 uCtl;
out vec4 fragColor;
void main() {
  float x = vWide.x / vWide.y, h = 0.5 * vWide.z / vWide.y, cover = clamp(x + 0.5, -h, h) - clamp(x - 0.5, -h, h);
  fragColor = vec4(finish(vColor * vExt + vIns), cover * mix(0.6, 1.0, uCtl.w));
}
`;

/** Depth-only version for the shadow on the ground. */
const SHADOW_VERT = SHAPE + /* glsl */ `
in vec3 position;
void main() { gl_Position = projectionMatrix * modelViewMatrix * vec4(canopy(position.x, position.y, position.z, 0.0), 1.0); }
`;
const SHADOW_FRAG = /* glsl */ `
out vec4 fragColor;
void main() { fragColor = vec4(1.0); }
`;

function canopyGeometry(cells: number, chordSteps: number): THREE.BufferGeometry {
  const per = 3, S = cells * per, C = chordSteps;
  const pos: number[] = [], idx: number[] = [];
  const cOf = (j: number) => Math.pow(j / C, 1.7);
  for (const side of [1, -1]) {
    const base = pos.length / 3;
    for (let i = 0; i <= S; i++) for (let j = 0; j <= C; j++) pos.push((i / S) * 2 - 1, cOf(j), side);
    for (let i = 0; i < S; i++) for (let j = 0; j < C; j++) {
      const a = base + i * (C + 1) + j, b = a + 1, c = a + C + 1, d = c + 1;
      if (side > 0) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
    }
  }
  // close the tips
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(pos.length / 3 > 65535 ? new THREE.BufferAttribute(new Uint32Array(idx), 1) : new THREE.BufferAttribute(new Uint16Array(idx), 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 4, 0), 12);
  return g;
}

function lineGeometry(high: boolean): THREE.BufferGeometry {
  const at: number[] = [], other: number[] = [], side: number[] = [], col: number[] = [], idx: number[] = [];
  const rows = [
    { c: 0.1, color: lin('#c8202c'), mains: 3, tips: 4 },
    { c: 0.31, color: lin('#e8b71a'), mains: 3, tips: 4 },
    { c: 0.56, color: lin('#2459a8'), mains: 3, tips: high ? 4 : 3 },
  ];
  /** From s, c, t to s, c, t; thickness in mm. */
  const add = (s0: number, c0: number, t0: number, s1: number, c1: number, t1: number, row: number, color: number[], mm: number) => {
    const n = side.length, a = [s0, c0, t0, row], b = [s1, c1, t1, row];
    at.push(...a, ...a, ...b, ...b); other.push(...b, ...b, ...a, ...a);
    side.push(1, -1, -2, 2); // seen from there, left is right
    for (let i = 0; i < 4; i++) col.push(...color, mm);
    idx.push(n, n + 1, n + 2, n + 2, n + 1, n + 3);
  };
  for (const sd of [-1, 1]) {
    rows.forEach((r, row) => {
      for (let m = 0; m < r.mains; m++) {
        const a = 0.03 + (m / r.mains) * 0.94, b = 0.03 + ((m + 1) / r.mains) * 0.94, mid = (a + b) / 2;
        add(sd * mid, r.c, 0, sd * mid, r.c, 0.62, row, r.color, 1.8);
        for (let k = 0; k < r.tips; k++) {
          const s = a + ((k + 0.5) / r.tips) * (b - a);
          if (high && k % 2 === 0) {
            // second fork just under the cloth
            const s2 = a + ((k + 1) / r.tips) * (b - a);
            add(sd * mid, r.c, 0.62, sd * s2, r.c, 0.85, row, r.color, 1.3);
            add(sd * s2, r.c, 0.85, sd * s, r.c, 1, row, r.color, 0.9);
            add(sd * s2, r.c, 0.85, sd * (a + ((k + 1.5) / r.tips) * (b - a)), r.c, 1, row, r.color, 0.9);
          } else if (!high) add(sd * mid, r.c, 0.62, sd * s, r.c, 1, row, r.color, 1.1);
        }
      }
    });
    const bc = lin('#e0561f');
    add(sd * 0.5, 1, 0, sd * 0.5, 1, 0.45, 3, bc, 1.9);
    for (const m of [0.3, 0.68]) {
      add(sd * 0.5, 1, 0.45, sd * m, 1, 0.74, 3, bc, 1.3);
      for (let k = -2; k <= 2; k++) add(sd * m, 1, 0.74, sd * (m + k * 0.075), 1, 1, 3, bc, 0.9);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(at), 4));
  g.setAttribute('aOther', new THREE.BufferAttribute(new Float32Array(other), 4));
  g.setAttribute('aSide', new THREE.BufferAttribute(new Float32Array(side), 1));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 4));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 4, 0), 12);
  return g;
}

/** Height of the hang point above the pilot's centre of mass, m. */
export const HANG = 0.3;

export class CanopyView {
  readonly group = new THREE.Group();
  readonly shadow: THREE.Mesh;
  private readonly u: Record<string, THREE.IUniform>;
  private readonly lines: THREE.Mesh;

  constructor(readonly spec: WingSpec, g: Glider, high: boolean) {
    const rootChord = g.chord * 1.24;
    this.u = {
      uInfl: { value: new Array(STRIPS).fill(1) },
      uGeo: { value: new THREE.Vector4(g.arcRadius, g.canopyY - g.arcRadius, g.arcHalf, rootChord) },
      uCtl: { value: new THREE.Vector4(0, 0, 0, 1) },
      uLife: { value: new THREE.Vector2() }, uLie: { value: 0 }, uDrape: { value: Array.from({ length: 9 }, () => new THREE.Vector3()) },
      uCells: { value: spec.cells },
      uPattern: { value: spec.colors.pattern ?? 0 },
      uTop: { value: new THREE.Vector3(...lin(spec.colors.top)) },
      uAccent: { value: new THREE.Vector3(...lin(spec.colors.accent)) },
      uAccent2: { value: new THREE.Vector3(...lin(spec.colors.accent2)) },
      uBottom: { value: new THREE.Vector3(...lin(spec.colors.bottom)) },
      uRiser: { value: Array.from({ length: 8 }, () => new THREE.Vector3()) },
      uPx: { value: 1e-3 }, uSun: { value: new THREE.Vector3(0, 1, 0) },
    };
    const hy = g.pilotY + HANG;
    const rowZ = [-0.075, -0.03, 0.03, 0.07];
    for (let sd = 0; sd < 2; sd++) for (let r = 0; r < 4; r++) {
      (this.u.uRiser.value as THREE.Vector3[])[sd * 4 + r].set((sd ? 1 : -1) * (r === 3 ? 0.265 : 0.25), hy + (r === 3 ? 0.44 : 0.55), rowZ[r]);
    }
    const geo = canopyGeometry(spec.cells, high ? 18 : 11);
    const body = new THREE.Mesh(geo, sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: this.u, side: THREE.DoubleSide }));
    body.frustumCulled = false;
    const thread = sharedMaterial({ vertexShader: LINE_VERT, fragmentShader: LINE_FRAG, uniforms: this.u, transparent: true, depthWrite: false, side: THREE.DoubleSide }), size = new THREE.Vector4();
    this.lines = new THREE.Mesh(lineGeometry(high), thread);
    this.lines.onBeforeRender = (r, _s, cam) => {
      this.u.uPx.value = 2 / (cam.projectionMatrix.elements[5] * r.getCurrentViewport(size).w);
      thread.uniformsNeedUpdate = true;
    };
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 20;
    this.group.add(body, this.lines);
    this.shadow = new THREE.Mesh(geo, sharedMaterial({ vertexShader: SHADOW_VERT, fragmentShader: SHADOW_FRAG, uniforms: this.u, side: THREE.DoubleSide, depthTest: false }));
    this.shadow.frustumCulled = false;
  }

  /** `inflation` 0..1 shapes the canopy while it is being pulled up or collapsing on the ground, `turn` its attitude, `lie` is 1 when it lies there. */
  update(g: Glider, time: number, rough: number, inflation: number, turn: THREE.Quaternion, lie = 0) {
    (this.u.uSun.value as THREE.Vector3).copy(shared.uSunDir.value).applyQuaternion(turn.clone().conjugate());
    this.u.uLie.value = lie;
    const infl = this.u.uInfl.value as number[];
    for (let i = 0; i < STRIPS; i++) infl[i] = g.infl[i];
    (this.u.uCtl.value as THREE.Vector4).set(g.brakeL, g.brakeR, -g.bar * 0.09, inflation);
    (this.u.uLife.value as THREE.Vector2).set(time % 1000, Math.min(2, rough));
  }

  /** Lay it over uneven ground. `place` turns its own coordinates into the world's. */
  drape(place: THREE.Matrix4, ground: (x: number, z: number) => number) {
    const D = this.u.uDrape.value as THREE.Vector3[], G = this.u.uGeo.value as THREE.Vector4, p = new THREE.Vector3(), steep = Math.max(0.3, -place.elements[9]);
    for (let i = 0; i < 9; i++) {
      const s = i / 4 - 1, phi = s * G.z, ch = G.w * Math.sqrt(Math.max(0.004, 1 - Math.pow(0.955 * Math.abs(s), 2.5)));
      for (let c = 0; c < 3; c++) {
        const r = G.x + (0.35 - c * 0.47) * ch;
        let up = 0;
        for (let k = 0; k < 2; k++) {
          p.set(Math.sin(phi) * r - Math.sign(s) * s * s * 0.5, Math.cos(phi) * r + G.y, -up).applyMatrix4(place);
          up = Math.min(1.6, Math.max(-5, up + (ground(p.x, p.z) - p.y + 0.03) * steep));
        }
        D[i].setComponent(c, up);
      }
    }
  }

  /** Where it lies, for the grass under it. */
  lain(place: THREE.Matrix4, down: number) {
    const G = this.u.uGeo.value as THREE.Vector4, at = shared.uLain.value, e = place.elements, l = Math.hypot(e[4], e[6]) || 1;
    at.set(e[4] * G.y + e[12], e[6] * G.y + e[14], e[4] / l, e[6] / l);
    shared.uLainGeo.value.set(G.x, G.z, G.w, down);
  }

  /** Colour of the cloth, for the light that shines through it. */
  get color() {
    return this.u.uTop.value as THREE.Vector3;
  }

  setLinesVisible(v: boolean) {
    this.lines.visible = v;
  }

  dispose() {
    for (const o of this.group.children as THREE.Mesh[]) { o.geometry.dispose(); (o.material as THREE.Material).dispose(); }
    (this.shadow.material as THREE.Material).dispose();
  }
}
