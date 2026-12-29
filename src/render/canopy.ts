/**
 * The canopy and its lines. The shape lives in the vertex shader as a function of span and
 * chord, driven by the physics: every strip's inflation, both brakes and the speed bar. The
 * lines follow the same function, so they always meet the cloth.
 */
import * as THREE from 'three';
import { STRIPS, type Glider } from '../sim/glider';
import type { WingSpec } from '../sim/wings';
import { sharedMaterial } from './shared';
import { lin } from './sdf';

const SHAPE = /* glsl */ `
uniform mat4 modelMatrix;
uniform mat4 modelViewMatrix;
uniform float uInfl[${STRIPS}];
uniform vec4 uGeo;   // arc radius, arc centre height, half angle, root chord
uniform vec4 uCtl;   // brake left, brake right, bar pitch, inflation
uniform vec2 uLife;  // time, roughness

float inflAt(float s) {
  float f = clamp((s * 0.5 + 0.5) * float(${STRIPS}) - 0.5, 0.0, float(${STRIPS - 1}));
  int i = int(floor(f));
  return mix(uInfl[i], uInfl[min(i + 1, ${STRIPS - 1})], fract(f));
}
float chordAt(float s) { return uGeo.w * sqrt(max(0.004, 1.0 - pow(0.955 * abs(s), 2.5))); }

vec3 canopy(float s, float c, float side, float bulge) {
  float phi = s * uGeo.z, infl = inflAt(s) * uCtl.w;
  vec3 n0 = vec3(sin(phi), cos(phi), 0.0);
  float ch = chordAt(s);
  float yt = 0.86 * (0.2969 * sqrt(c) - 0.1260 * c - 0.3516 * c * c + 0.2843 * c * c * c - 0.1036 * c * c * c * c);
  vec2 f = vec2(c, 0.12 * c * (1.0 - c) * (1.0 - 0.55 * c) + side * yt * (side > 0.0 ? 1.0 : 0.62));
  float b = s < 0.0 ? uCtl.x : uCtl.y, a = abs(s);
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
    p -= n0 * d * ch * (0.62 - 0.25 * c);
    p.z += d * ch * 0.4;
    p.x -= sign(s) * d * a * 0.9;
    p += d * 0.13 * vec3(sin(uLife.x * 19.0 + s * 23.0 + c * 5.0), cos(uLife.x * 23.0 + s * 17.0 + c * 3.0), sin(uLife.x * 17.0 + c * 9.0 + s * 11.0));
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
uniform float uCells;
uniform vec3 uTop;
uniform vec3 uAccent;
uniform vec3 uAccent2;
uniform vec3 uBottom;
out vec4 fragColor;

float band(float x, float a, float b, float w) { return smoothstep(a - w, a + w, x) * (1.0 - smoothstep(b - w, b + w, x)); }

void main() {
  float s = vSc.x, c = vSc.y, a = abs(s), side = vSc.z;
  float cell = (s * 0.5 + 0.5) * uCells, f = fract(cell);
  float fw = max(fwidth(cell), 1e-4), ws = max(fwidth(a), 0.002);
  // ---- livery: leading-edge band, sweeping stripes and tips
  vec3 col = side > 0.0 ? uTop : mix(uBottom, uTop, 0.25);
  float k = a + (c - 0.5) * 0.22;
  col = mix(col, uAccent, band(k, 0.42, 0.62, ws));
  col = mix(col, uAccent2, band(k, 0.62, 0.66, ws));
  col = mix(col, uAccent, smoothstep(0.86 - ws, 0.86 + ws, k));
  if (side > 0.0) col = mix(col, uAccent2, 1.0 - smoothstep(0.055, 0.075, c));
  float seam = smoothstep(0.5 - 0.6 * fw - 0.02, 0.5 - 0.1 * fw, abs(f - 0.5));
  float seen = 1.0 - smoothstep(0.35, 1.2, fw);
  // ---- cell openings under the nose
  float mouth = side < 0.0 ? band(c, 0.012, 0.055, 0.004) * step(a, 0.9) * band(f, 0.1, 0.9, 0.04 + fw * 0.5) : 0.0;

  vec3 n = normalize(vN);
  vec3 t = normalize(vT);
  n = normalize(n + t * cos(PI * f) * -0.42 * seen * (1.0 - smoothstep(0.7, 1.0, c)));
  vec3 v = normalize(vRel);
  vec3 world = vRel + uCam;
  float sun = cloudShade(world.xz) * terrainShade(world.xz);
  float nl = dot(n, uSunDir);
  // Nylon: soft gloss on the lit side, and plenty of light shining through from behind.
  vec3 lit = uSunLight * sun * max(nl, 0.0) * 0.92 + uAmbient * (0.8 + 0.4 * n.y);
  vec3 through = uSunLight * sun * max(-nl, 0.0) * 0.62 * mix(1.0, 0.72, seam * seen);
  vec3 color = col * lit + col * sqrt(col) * through;
  color *= 1.0 - 0.32 * seam * seen;
  float h = pow(max(dot(reflect(v, n), uSunDir), 0.0), 26.0);
  color += uSunLight * h * 0.10 * sun;
  color = mix(color, color * 0.12, mouth);
  color = color * vExt + vIns;
  fragColor = vec4(finish(color), 1.0);
}
`;

const LINE_VERT = SHAPE + /* glsl */ `
in vec4 position; // s, c, t (0 riser .. 1 cloth), row 0 A 1 B 2 C 3 brake 4 toggle
in vec3 color;
uniform vec3 uRiser[8];
uniform vec3 uHand[2];
out vec3 vColor;
out float vFade;
out vec3 vExt;
out vec3 vIns;
void main() {
  int row = int(position.w + 0.5), sd = position.x < 0.0 ? 0 : 1;
  vec3 p;
  if (row == 4) p = mix(uHand[sd], uRiser[sd * 4 + 3], position.z);
  else p = mix(uRiser[sd * 4 + row], canopy(position.x, position.y, -1.0, 0.0), position.z);
  vec3 rel = (modelViewMatrix * vec4(p, 1.0)).xyz * mat3(viewMatrix);
  gl_Position = project(rel);
  float d = length(rel);
  vFade = mix(0.9, 0.3, smoothstep(4.0, 16.0, d)) * clamp(30.0 / d, 0.0, 1.0) * uCtl.w;
  vColor = color;
  aerialThrough(rel, uSunSeen, vExt, vIns);
}
`;
const LINE_FRAG = /* glsl */ `
in vec3 vColor;
in float vFade;
in vec3 vExt;
in vec3 vIns;
out vec4 fragColor;
void main() {
  vec3 c = vColor * (uSunLight * 0.6 * max(uSunDir.y, 0.15) + uAmbient) * vExt + vIns;
  fragColor = vec4(finish(c), vFade);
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
  const pos: number[] = [], col: number[] = [];
  const rows = [
    { c: 0.1, color: lin('#c8202c'), mains: 3, tips: 4 },
    { c: 0.31, color: lin('#e8b71a'), mains: 3, tips: 4 },
    { c: 0.56, color: lin('#2459a8'), mains: 3, tips: high ? 4 : 3 },
  ];
  const add = (s0: number, c0: number, t0: number, s1: number, c1: number, t1: number, row: number, color: number[]) => {
    pos.push(s0, c0, t0, row, s1, c1, t1, row);
    col.push(...color, ...color);
  };
  for (const sd of [-1, 1]) {
    rows.forEach((r, row) => {
      for (let m = 0; m < r.mains; m++) {
        const a = 0.03 + (m / r.mains) * 0.94, b = 0.03 + ((m + 1) / r.mains) * 0.94, mid = (a + b) / 2;
        add(sd * mid, r.c, 0, sd * mid, r.c, 0.62, row, r.color);
        for (let k = 0; k < r.tips; k++) {
          const s = a + ((k + 0.5) / r.tips) * (b - a);
          if (high && k % 2 === 0) {
            // second fork just under the cloth
            const s2 = a + ((k + 1) / r.tips) * (b - a);
            add(sd * mid, r.c, 0.62, sd * s2, r.c, 0.85, row, r.color);
            add(sd * s2, r.c, 0.85, sd * s, r.c, 1, row, r.color);
            add(sd * s2, r.c, 0.85, sd * (a + ((k + 1.5) / r.tips) * (b - a)), r.c, 1, row, r.color);
          } else if (!high) add(sd * mid, r.c, 0.62, sd * s, r.c, 1, row, r.color);
        }
      }
    });
    const bc = lin('#e0561f');
    add(sd * 0.5, 1, 0, sd * 0.5, 1, 0.45, 3, bc);
    for (const m of [0.3, 0.68]) {
      add(sd * 0.5, 1, 0.45, sd * m, 1, 0.74, 3, bc);
      for (let k = -2; k <= 2; k++) add(sd * m, 1, 0.74, sd * (m + k * 0.075), 1, 1, 3, bc);
    }
    add(sd * 0.5, 1, 0, sd * 0.5, 1, 1, 4, bc);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 4));
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(col), 3));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 4, 0), 12);
  return g;
}

/** Height of the hang point above the pilot's centre of mass, m. */
export const HANG = 0.3;

export class CanopyView {
  readonly group = new THREE.Group();
  readonly shadow: THREE.Mesh;
  private readonly u: Record<string, THREE.IUniform>;
  private readonly lines: THREE.LineSegments;

  constructor(readonly spec: WingSpec, g: Glider, high: boolean) {
    const rootChord = g.chord * 1.24;
    this.u = {
      uInfl: { value: new Array(STRIPS).fill(1) },
      uGeo: { value: new THREE.Vector4(g.arcRadius, g.canopyY - g.arcRadius, g.arcHalf, rootChord) },
      uCtl: { value: new THREE.Vector4(0, 0, 0, 1) },
      uLife: { value: new THREE.Vector2() },
      uCells: { value: spec.cells },
      uTop: { value: new THREE.Vector3(...lin(spec.colors.top)) },
      uAccent: { value: new THREE.Vector3(...lin(spec.colors.accent)) },
      uAccent2: { value: new THREE.Vector3(...lin(spec.colors.accent2)) },
      uBottom: { value: new THREE.Vector3(...lin(spec.colors.bottom)) },
      uRiser: { value: Array.from({ length: 8 }, () => new THREE.Vector3()) },
      uHand: { value: [new THREE.Vector3(), new THREE.Vector3()] },
    };
    const hy = g.pilotY + HANG;
    const rowZ = [-0.075, -0.03, 0.03, 0.07];
    for (let sd = 0; sd < 2; sd++) for (let r = 0; r < 4; r++) {
      (this.u.uRiser.value as THREE.Vector3[])[sd * 4 + r].set((sd ? 1 : -1) * (r === 3 ? 0.265 : 0.25), hy + (r === 3 ? 0.44 : 0.55), rowZ[r]);
    }
    const geo = canopyGeometry(spec.cells, high ? 18 : 11);
    const body = new THREE.Mesh(geo, sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: this.u, side: THREE.DoubleSide }));
    body.frustumCulled = false;
    this.lines = new THREE.LineSegments(lineGeometry(high), sharedMaterial({ vertexShader: LINE_VERT, fragmentShader: LINE_FRAG, uniforms: this.u, transparent: true, depthWrite: false }));
    this.lines.frustumCulled = false;
    this.lines.renderOrder = 20;
    this.group.add(body, this.lines);
    this.shadow = new THREE.Mesh(geo, sharedMaterial({ vertexShader: SHADOW_VERT, fragmentShader: SHADOW_FRAG, uniforms: this.u, side: THREE.DoubleSide, depthTest: false }));
    this.shadow.frustumCulled = false;
  }

  /** `inflation` 0..1 shapes the canopy while it is being pulled up or collapsing on the ground. */
  update(g: Glider, time: number, rough: number, inflation: number, hands: [THREE.Vector3, THREE.Vector3]) {
    const infl = this.u.uInfl.value as number[];
    for (let i = 0; i < STRIPS; i++) infl[i] = g.infl[i];
    (this.u.uCtl.value as THREE.Vector4).set(g.brakeL, g.brakeR, -g.bar * 0.09, inflation);
    (this.u.uLife.value as THREE.Vector2).set(time % 1000, Math.min(2, rough));
    (this.u.uHand.value as THREE.Vector3[])[0].copy(hands[0]);
    (this.u.uHand.value as THREE.Vector3[])[1].copy(hands[1]);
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
