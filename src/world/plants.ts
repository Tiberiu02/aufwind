/** Tree shapes and the shader that draws thousands of them. All shapes are one unit tall. */
import * as THREE from 'three';
import { noise3 } from '../core/math';
import { sharedMaterial } from '../render/shared';

type Buf = { p: number[]; n: number[]; s: number[]; i: number[] };
const buf = (): Buf => ({ p: [], n: [], s: [], i: [] });

function finish(b: Buf) {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(b.p), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(b.n), 3));
  g.setAttribute('shade', new THREE.BufferAttribute(new Float32Array(b.s), 2)); // brightness, 1 = trunk
  g.setIndex(b.i);
  return g;
}

function trunk(b: Buf, h: number, r: number, sides = 4) {
  const o = b.p.length / 3;
  for (let j = 0; j < 2; j++) for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    b.p.push(Math.cos(a) * r * (1 - j * 0.5), j * h - 0.02, Math.sin(a) * r * (1 - j * 0.5));
    b.n.push(Math.cos(a), 0, Math.sin(a));
    b.s.push(0.7, 1);
  }
  for (let i = 0; i < sides; i++) {
    const k = (i + 1) % sides;
    b.i.push(o + i, o + sides + i, o + k, o + k, o + sides + i, o + sides + k);
  }
}

/** Spruce: overlapping skirts of drooping branches. */
function conifer(layers: number, points: number, width: number, base: number): THREE.InstancedBufferGeometry {
  const b = buf();
  if (layers > 3) trunk(b, base + 0.1, 0.018);
  for (let l = 0; l < layers; l++) {
    const t = l / layers, y = base + (1 - base) * t * 0.94, top = Math.min(1, y + (1 - base) * (1.55 / layers) * (1 - 0.25 * t));
    const r = width * Math.pow(1 - t * 0.97, 0.9);
    const apex = b.p.length / 3;
    b.p.push(0, top, 0); b.n.push(0, 1, 0); b.s.push(0.62 + 0.5 * t, 0);
    for (let i = 0; i < points * 2; i++) {
      const a = (i / (points * 2)) * Math.PI * 2 + l * 1.1, tip = i % 2 === 0, k = tip ? 1 : 0.62;
      const rr = r * k * (0.86 + 0.28 * Math.abs(Math.sin(i * 12.9898 + l * 4.1)));
      b.p.push(Math.cos(a) * rr, y - (tip ? 0.022 : 0), Math.sin(a) * rr);
      b.n.push(Math.cos(a) * 0.86, 0.5, Math.sin(a) * 0.86);
      b.s.push((tip ? 1.0 : 0.5) * (0.62 + 0.5 * t), 0);
    }
    for (let i = 0; i < points * 2; i++) b.i.push(apex, apex + 1 + ((i + 1) % (points * 2)), apex + 1 + i);
  }
  return finish(b);
}

/** Broad crown: several overlapping lumps rather than one ball. */
function broadleaf(lumps: number, detail: number, w: number, y0: number, seed: number): THREE.InstancedBufferGeometry {
  const b = buf();
  if (lumps > 2) trunk(b, y0 + 0.25, 0.024);
  const g = new THREE.IcosahedronGeometry(1, detail);
  const src = g.attributes.position;
  for (let l = 0; l < lumps; l++) {
    // the first lump is the core, the others sit around and above it
    const a = l * 2.4 + seed, ring = l === 0 ? 0 : 0.52, up = l === 0 ? 0.42 : 0.3 + 0.42 * ((l * 0.618) % 1);
    const cx = Math.cos(a) * ring * w, cz = Math.sin(a) * ring * w, cy = y0 + (1 - y0) * up;
    const r = (l === 0 ? 0.78 : 0.55) * w, ry = (l === 0 ? 0.42 : 0.30) * (1 - y0);
    const o = b.p.length / 3, map = new Map<string, number>();
    for (let i = 0; i < src.count; i++) {
      const x = src.getX(i), y = src.getY(i), z = src.getZ(i);
      const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
      let k = map.get(key);
      if (k === undefined) {
        k = map.size;
        map.set(key, k);
        const d = 1 + 0.34 * noise3(x * 1.7 + seed + l * 7.3, y * 1.7, z * 1.7);
        const px = cx + x * d * r, py = Math.min(1, cy + y * d * ry), pz = cz + z * d * r;
        b.p.push(px, py, pz);
        const nx = x * 0.7 + px / w, ny = y * 0.8 + (py - y0) * 0.5, nz = z * 0.7 + pz / w, m = 1 / Math.hypot(nx, ny, nz);
        b.n.push(nx * m, ny * m, nz * m);
        const h = (py - y0) / (1 - y0);
        b.s.push((0.42 + 0.62 * h) * (0.88 + 0.34 * noise3(x * 2.7 + seed, y * 2.7 + l, z * 2.7)), 0);
      }
      b.i.push(o + k);
    }
  }
  return finish(b);
}

function palm(): THREE.InstancedBufferGeometry {
  const b = buf();
  trunk(b, 0.86, 0.022, 5);
  for (let f = 0; f < 9; f++) {
    const a = (f / 9) * Math.PI * 2 + (f % 2) * 0.2, c = Math.cos(a), s = Math.sin(a), up = f % 2 ? 0.11 : 0.05;
    const o = b.p.length / 3;
    const pts = [[0, 0.86, 0], [0.13, 0.86 + up, 0.045], [0.13, 0.86 + up, -0.045], [0.27, 0.80 + up * 0.6, 0.04], [0.27, 0.80 + up * 0.6, -0.04], [0.36, 0.66, 0]];
    for (const [x, y, z] of pts) { b.p.push(x * c - z * s, y, x * s + z * c); b.n.push(c * 0.35, 0.93, s * 0.35); b.s.push(0.75 + x, 0); }
    for (const [i, j, k] of [[0, 1, 2], [1, 3, 2], [2, 3, 4], [3, 5, 4]]) b.i.push(o + i, o + j, o + k, o + k, o + j, o + i);
  }
  return finish(b);
}

export type PlantKind = 'spruce' | 'pine' | 'broad' | 'palm' | 'bush';

/** [near, far] shapes per kind. */
export function makePlants(): Record<PlantKind, [THREE.InstancedBufferGeometry, THREE.InstancedBufferGeometry]> {
  return {
    spruce: [conifer(6, 6, 0.185, 0.07), conifer(2, 4, 0.19, 0.03)],
    pine: [conifer(4, 6, 0.25, 0.34), conifer(2, 4, 0.25, 0.3)],
    broad: [broadleaf(7, 1, 0.42, 0.12, 3.3), broadleaf(3, 0, 0.44, 0.1, 3.3)],
    palm: [palm(), palm()],
    bush: [broadleaf(4, 0, 0.8, 0, 9.1), broadleaf(1, 0, 0.8, 0, 9.1)],
  };
}

const VERT = /* glsl */ `
in vec3 position;
in vec3 normal;
in vec2 shade;
in vec4 iPos;  // x, y, z in the chunk, height
in vec4 iTint; // colour, random
uniform mat4 modelViewMatrix;
uniform float uFar;
uniform float uWind;
out vec3 vCol;
out vec3 vExt;
out vec3 vIns;
void main() {
  vec3 rel = (modelViewMatrix * vec4(iPos.xyz, 1.0)).xyz * mat3(viewMatrix);
  float d = length(rel.xz), f = 1.0 - smoothstep(uFar * 0.8, uFar, d);
  if (f <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float a = iTint.a * 6.2831853, c = cos(a), s = sin(a), w = iPos.w * (0.84 + 0.32 * fract(iTint.a * 7.31));
  vec3 p = position * vec3(w, iPos.w * f, w);
  p = vec3(p.x * c - p.z * s, p.y, p.x * s + p.z * c);
  vec3 n = vec3(normal.x * c - normal.z * s, normal.y, normal.x * s + normal.z * c);
  p.xz += uWind * position.y * position.y * iPos.w * 0.02 * vec2(sin(uTime * 1.7 + iTint.a * 40.0), cos(uTime * 1.3 + iTint.a * 53.0));
  vec3 world = rel + uCam;
  float sun = terrainShade(world.xz) * cloudShade(world.xz);
  // leaves scatter: wrapped light, plus some glow when looking towards the sun
  float nl = max(dot(n, uSunDir) * 0.62 + 0.38, 0.0);
  rel += p;
  float back = pow(max(dot(normalize(rel), uSunDir), 0.0), 4.0) * 0.35;
  vec3 light = uSunLight * (nl + back) * sun + uAmbient * (0.7 + 0.5 * n.y);
  vec3 base = mix(iTint.rgb * iTint.rgb, vec3(0.06, 0.045, 0.03), shade.y);
  vCol = base * shade.x * light;
  gl_Position = project(rel);
  aerial(rel, vExt, vIns);
}
`;
const FRAG = /* glsl */ `
in vec3 vCol;
in vec3 vExt;
in vec3 vIns;
out vec4 fragColor;
void main() { fragColor = vec4(finish(vCol * vExt + vIns), 1.0); }
`;

export function plantMaterial() {
  return sharedMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: { uFar: { value: 800 }, uWind: { value: 0.3 } }, side: THREE.DoubleSide });
}
