/**
 * What the pilot holds and hangs from, modelled closely because in the cockpit view it is right in
 * front of the eyes: gloves with fingers round the brake handles, sleeves with folds, webbing with
 * stitching, quick links, pulleys and carabiners.
 */
import * as THREE from 'three';
import { smoothstep } from '../core/math';
import { box, ellipsoid, facets, limb, lin, mesh, tint, union, type Sdf, type V3 } from './sdf';

const V = THREE.Vector3;

/**
 * Merge parts and keep the extra attribute that tells the shader what a surface is: webbing has u, v in metres and 1, padded
 * straps 2; see `trim` for the others.
 */
export function join(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let nv = 0, ni = 0;
  for (const g of list) { nv += g.attributes.position.count; ni += g.index!.count; }
  const p = new Float32Array(nv * 3), n = new Float32Array(nv * 3), c = new Uint8Array(nv * 4), d = new Float32Array(nv * 4), ix = new Uint32Array(ni);
  let a = 0, b = 0;
  for (const g of list) {
    p.set(g.attributes.position.array as Float32Array, a * 3);
    n.set(g.attributes.normal.array as Float32Array, a * 3);
    c.set(g.attributes.color.array as Uint8Array, a * 4);
    if (g.attributes.detail) d.set(g.attributes.detail.array as Float32Array, a * 4);
    const src = g.index!.array;
    for (let i = 0; i < src.length; i++) ix[b + i] = src[i] + a;
    a += g.attributes.position.count; b += src.length;
  }
  const o = new THREE.BufferGeometry();
  o.setAttribute('position', new THREE.BufferAttribute(p, 3));
  o.setAttribute('normal', new THREE.BufferAttribute(n, 3));
  o.setAttribute('color', new THREE.BufferAttribute(c, 4, true));
  o.setAttribute('detail', new THREE.BufferAttribute(d, 4));
  o.setIndex(new THREE.BufferAttribute(ix, 1));
  return o;
}

/**
 * Panels in the accent colour with clean edges: painted into the vertices they would be torn along the triangles. `edge` is the
 * distance to the border in metres, positive inside; or with `half` the distance to the middle of a stripe that is twice as wide.
 * `zip`: distance to a zip. Kind 5, the pod, and 6, the seat, fold down when the pilot stands.
 */
export function trim(g: THREE.BufferGeometry, edge: Sdf, half?: Sdf, zip?: Sdf, kind = half ? 4 : 3): THREE.BufferGeometry {
  const p = g.attributes.position.array, n = p.length / 3, d = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
    d.set([edge(x, y, z), half ? half(x, y, z) : 0, kind, zip ? zip(x, y, z) : 1], i * 4);
  }
  g.setAttribute('detail', new THREE.BufferAttribute(d, 4));
  return g;
}

/** Folds of cloth round a limb along y: deep where it bends, faint elsewhere. */
export const folds = (f: Sdf, amp: number, len: number, phase: number): Sdf => (x, y, z) => {
  const a = Math.atan2(z, x), t = y / len, bend = 0.35 + 0.65 * (smoothstep(0.35, 0, t) + smoothstep(0.7, 1, t));
  const w = Math.sin(y * 88 + 1.9 * Math.sin(a + phase) + phase) * 0.6 + Math.sin(y * 141 - 2.6 * Math.sin(a * 2 + phase * 1.7)) * 0.4;
  return f(x, y, z) - amp * w * bend;
};

/**
 * A gloved fist round a handle. The wrist is at the origin and the hand points along +y; the palm
 * faces -x and the thumb is on the +z side. Mirrored for the left hand.
 */
export function glove(left: boolean, accent: string): THREE.BufferGeometry {
  const m = left ? -1 : 1, parts: Sdf[] = [];
  const zs = [0.031, 0.0105, -0.0105, -0.0305], len = [[0.040, 0.027, 0.020], [0.043, 0.029, 0.021], [0.040, 0.027, 0.020], [0.033, 0.022, 0.018]], rad = [0.0112, 0.0117, 0.0112, 0.0102];
  zs.forEach((z, i) => {
    const [a, b, c] = len[i], r = rad[i], y0 = [0.088, 0.092, 0.089, 0.082][i], k: V3 = [0.004, y0, z];
    const p1: V3 = [k[0] - a * 0.93, k[1] + a * 0.28, z * 0.97], p2: V3 = [p1[0] - b * 0.16, p1[1] - b * 0.98, z * 0.95], p3: V3 = [p2[0] + c * 0.86, p2[1] - c * 0.46, z * 0.94];
    parts.push(union(0.004, limb(k, p1, r * 1.08, r), limb(p1, p2, r, r * 0.95), limb(p2, p3, r * 0.95, r * 0.86)));
  });
  const fingers = union(0.0025, ...parts);
  const palm = box([0.002, 0.046, 0], [0.0165, 0.044, 0.0405], 0.0150), thumb = union(0.006, limb([-0.002, 0.018, 0.028], [-0.017, 0.050, 0.047], 0.0165, 0.0135), limb([-0.017, 0.050, 0.047], [-0.038, 0.071, 0.041], 0.013, 0.0118), limb([-0.038, 0.071, 0.041], [-0.049, 0.077, 0.022], 0.0116, 0.0102));
  const cuff = limb([0, -0.052, 0], [0, -0.004, 0], 0.0385, 0.0325);
  const hand = union(0.012, union(0.007, palm, fingers), thumb, limb([0, -0.03, 0], [0, 0.03, 0], 0.029, 0.028));
  const f: Sdf = (x, y, z) => Math.min(hand(x * m, y, z), folds(cuff, 0.0014, 0.06, 2)(x * m, y, z));
  const dark = lin('#2b2e33'), grip = lin('#4a4d52'), acc = lin(accent), strap = lin('#16181b');
  return mesh(f, [-0.075, -0.1, -0.066], [0.075, 0.13, 0.072], 0.0052, (X, y, z) => {
    const x = X * m;
    let c: V3 = x < -0.006 && y > -0.004 ? grip : dark, g = 0.07;
    // padded knuckles and a coloured panel on the back of the hand
    if (x > 0.004 && y > 0.022 && y < 0.074 && Math.abs(z) < 0.027) c = acc;
    if (x > -0.03 && y > 0.084 && Math.abs(((z + 0.2) % 0.0207) - 0.0104) < 0.0062) { c = strap; g = 0.12; }
    if (y < 0.002 && y > -0.022) { c = strap; g = 0.09; }
    if (y < -0.044) c = acc;
    return [c[0], c[1], c[2], g];
  });
}

export function sleeve(jacket: string, upper: boolean): THREE.BufferGeometry {
  const j = lin(jacket), L = upper ? 0.27 : 0.205;
  const f = folds(limb([0, 0, 0], [0, L, 0], upper ? 0.066 : 0.056, upper ? 0.055 : 0.0415), 0.0042, L, upper ? 0.4 : 1.6);
  return trim(mesh(f, [-0.09, -0.085, -0.09], [0.09, L + 0.07, 0.09], 0.0105, (_x, y) => {
    const d = upper ? 1 : 1 - 0.3 * smoothstep(L - 0.012, L + 0.004, y);
    return [j[0] * d, j[1] * d, j[2] * d, 0.05];
  }), (_x, _y, z) => z, () => 0.009);
}

/** A flat strap from a to b that shows its broad side towards `face`. */
export function strap(a: THREE.Vector3, b: THREE.Vector3, wide: number, thick: number, c: V3, face: THREE.Vector3): THREE.BufferGeometry {
  const y = b.clone().sub(a), L = y.length();
  y.normalize();
  const x = new V().crossVectors(y, face).normalize(), z = new V().crossVectors(x, y), n = Math.max(1, Math.round(L / 0.08));
  const pos: number[] = [], nor: number[] = [], det: number[] = [], idx: number[] = [], kind = wide > 0.03 ? 2 : 1;
  // broad faces are slightly domed: three columns each
  for (const s of [1, -1]) {
    const o = pos.length / 3;
    for (let i = 0; i <= n; i++) for (const u of [-1, 0, 1]) {
      const p = a.clone().addScaledVector(y, (i / n) * L).addScaledVector(x, u * wide * 0.5).addScaledVector(z, s * thick * (u ? 0.32 : 0.5)), q = z.clone().multiplyScalar(s).addScaledVector(x, u * 0.45).normalize();
      pos.push(p.x, p.y, p.z); nor.push(q.x, q.y, q.z); det.push(u, (i / n) * L, kind, 0);
    }
    for (let i = 0; i < n; i++) for (let k = 0; k < 2; k++) {
      const q = o + i * 3 + k;
      if (s > 0) idx.push(q, q + 1, q + 3, q + 1, q + 4, q + 3); else idx.push(q, q + 3, q + 1, q + 1, q + 3, q + 4);
    }
  }
  const g = new THREE.BufferGeometry(), N = pos.length / 3, col = new Uint8Array(N * 4);
  for (let i = 0; i < N; i++) col.set([c[0] * 255, c[1] * 255, c[2] * 255, 8], i * 4);
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(nor), 3));
  g.setAttribute('color', new THREE.BufferAttribute(col, 4, true));
  g.setAttribute('detail', new THREE.BufferAttribute(new Float32Array(det), 4));
  g.setIndex(idx);
  return g;
}

/** Bent rod of metal along a closed path. */
function ring(path: [number, number, number][], r: number, c: V3, gloss = 0.8): THREE.BufferGeometry {
  const curve = new THREE.CatmullRomCurve3(path.map((p) => new V(...p)), true, 'catmullrom', 0.5);
  return tint(new THREE.TubeGeometry(curve, facets(36), r, facets(8), true), c[0], c[1], c[2], gloss);
}

/** Top ends of the risers relative to the hang point; right side, mirrored for the left. */
export const RISER_TOPS: V3[] = [[0.25, 0.55, -0.075], [0.25, 0.55, -0.03], [0.25, 0.55, 0.03], [0.262, 0.44, 0.07]];
/** Where the brake line runs through its pulley. */
export const PULLEY: V3 = [0.268, 0.425, 0.088];

export function risers(accent: string): THREE.BufferGeometry {
  const list: THREE.BufferGeometry[] = [], steel: V3 = [0.42, 0.43, 0.46], cols: V3[] = [lin(accent), lin('#3a3f46'), lin('#2a5a9c'), lin('#3a3f46')];
  for (const s of [-1, 1]) {
    const face = new V(-s * 0.55, 0, 0.83), foot = new V(0.22 * s, 0.062, 0);
    RISER_TOPS.forEach((t, r) => {
      const b = new V(t[0] * s, t[1], t[2]), a = foot.clone().add(new V(0, 0, (r - 1.5) * 0.004));
      list.push(strap(a, b, 0.0165, 0.0032, cols[r], face));
      // reinforced, sewn ends
      const d = b.clone().sub(a).normalize();
      list.push(strap(a.clone(), a.clone().addScaledVector(d, 0.055), 0.0172, 0.0062, cols[r].map((v) => v * 0.75) as V3, face));
      list.push(strap(b.clone().addScaledVector(d, -0.05), b.clone(), 0.0172, 0.0062, cols[r].map((v) => v * 0.75) as V3, face));
      // quick link and the bundle of lines in it
      const h = 0.019, w = 0.0105;
      const link = ring([[-w, 0, 0], [-w * 0.8, h, 0], [0, h * 1.5, 0], [w * 0.8, h, 0], [w, 0, 0], [0, -0.004, 0]], 0.0021, steel);
      const q = new THREE.Quaternion().setFromUnitVectors(new V(0, 1, 0), d);
      link.applyQuaternion(q).translate(b.x, b.y, b.z);
      list.push(link);
    });
    // loop round the carabiner that holds all four together
    list.push(strap(new V(0.22 * s, 0.03, 0.0), foot.clone().add(new V(0, 0.012, 0)), 0.021, 0.013, lin('#2a2d33'), face));
    // carabiner: a tall D of aluminium with a gate
    const x = 0.22 * s, D = [[0, 0.056, 0.004], [0, 0.052, 0.020], [0, 0.030, 0.0265], [0, -0.020, 0.0265], [0, -0.044, 0.018], [0, -0.048, 0.0], [0, -0.036, -0.018], [0, 0.0, -0.0225], [0, 0.038, -0.019], [0, 0.054, -0.008]] as V3[];
    const c = ring(D, 0.0058, [0.30, 0.33, 0.38], 0.75);
    c.translate(x, 0, 0);
    const gate = new THREE.CylinderGeometry(0.0074, 0.0074, 0.034, 12);
    gate.translate(x, 0.006, 0.0268);
    list.push(c, tint(gate, 0.50, 0.17, 0.03, 0.6));
    // pulley for the brake line
    const wheel = new THREE.TorusGeometry(0.0085, 0.0036, 8, 18);
    wheel.rotateY(Math.PI / 2 - 0.5 * s).translate(PULLEY[0] * s, PULLEY[1], PULLEY[2]);
    list.push(tint(wheel, 0.05, 0.05, 0.055, 0.5));
    list.push(strap(new V(0.262 * s, 0.43, 0.070), new V(PULLEY[0] * s, PULLEY[1] + 0.012, PULLEY[2]), 0.010, 0.003, lin('#2a2d33'), face));
  }
  return join(list);
}

/** Brake handle: a stiffened grip in the fist and a strap that meets above it. Origin in the grip, +y to the pulley, z along the grip. */
export function handle(accent: string): THREE.BufferGeometry {
  const c = lin(accent), out = new V(1, 0, 0), apex = 0.118;
  const grip = new THREE.CapsuleGeometry(0.0085, 0.088, 4, 10);
  grip.rotateX(Math.PI / 2);
  const swivel = new THREE.CylinderGeometry(0.0036, 0.0036, 0.016, 10);
  swivel.translate(0, apex + 0.010, 0);
  return join([
    tint(grip, c[0] * 0.8, c[1] * 0.8, c[2] * 0.8, 0.09),
    strap(new V(0, -0.004, 0.050), new V(0, apex, 0.0045), 0.018, 0.003, c, out), strap(new V(0, -0.004, -0.050), new V(0, apex, -0.0045), 0.018, 0.003, c, out),
    strap(new V(0, apex - 0.030, 0), new V(0, apex + 0.004, 0), 0.019, 0.007, c.map((v) => v * 0.8) as V3, out),
    tint(swivel, 0.5, 0.5, 0.53, 0.8),
  ]);
}

/** Flight deck: padded cloth with piping, a zip, and the instrument with its buttons. */
export function deck(accent: string): THREE.BufferGeometry {
  const cloth = lin('#30343a'), pipe = lin(accent), body = box([0, 0, 0], [0.172, 0.030, 0.118], 0.026), dome = ellipsoid([0, 0.004, 0.0], [0.165, 0.040, 0.125]);
  const g = trim(mesh(union(0.03, body, dome), [-0.2, -0.05, -0.15], [0.2, 0.07, 0.15], 0.0095, () => [cloth[0], cloth[1], cloth[2], 0.05]),
    (x, _y, z) => Math.max(Math.abs(x) - 0.150, Math.abs(z) - 0.096), (_x, y) => 0.0032 * smoothstep(0, 0.008, y), (x, _y, z) => Math.max(Math.abs(z - 0.080), Math.abs(x) - 0.13));
  const shell = mesh(box([0, 0.054, -0.026], [0.083, 0.0125, 0.058], 0.011), [-0.1, 0.03, -0.1], [0.1, 0.08, 0.05], 0.0055, () => [0.022, 0.023, 0.026, 0.35]);
  const list = [g, shell];
  for (const [x, w] of [[-0.045, 0.012], [0, 0.015], [0.045, 0.012]]) list.push(mesh(box([x, 0.066, 0.0235], [w, 0.0035, 0.0035], 0.003), [x - 0.02, 0.058, 0.014], [x + 0.02, 0.074, 0.033], 0.0032, () => [pipe[0], pipe[1], pipe[2], 0.25]));
  return join(list);
}
