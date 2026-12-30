/** Reads the 3D tiles swisstopo publishes its buildings in: batched glTF, compressed with Draco. */
import { DEG } from '../core/math';
import type { GeoFrame } from '../world/geo';
import type { Part } from './solids';

/** The part of the Draco decoder that is used here. */
export interface Draco {
  DecoderBuffer: new () => { Init(b: Int8Array, n: number): void };
  Decoder: new () => {
    DecodeBufferToMesh(b: object, m: object): { ok(): boolean };
    GetAttributeByUniqueId(m: object, id: number): object;
    GetAttributeDataArrayForAllPoints(m: object, a: object, type: number, bytes: number, ptr: number): boolean;
    GetTrianglesUInt32Array(m: object, bytes: number, ptr: number): boolean;
  };
  Mesh: new () => { num_points(): number; num_faces(): number };
  DT_FLOAT32: number;
  HEAPF32: Float32Array;
  HEAPU32: Uint32Array;
  _malloc(n: number): number;
  _free(p: number): void;
  destroy(o: object): void;
}

interface Gltf {
  nodes: { mesh?: number; translation?: number[]; rotation?: number[]; scale?: number[]; matrix?: number[] }[];
  meshes: { primitives: { material?: number; extensions: { KHR_draco_mesh_compression: { bufferView: number; attributes: Record<string, number> } } }[] }[];
  materials?: { pbrMetallicRoughness?: { baseColorFactor?: number[] } }[];
  bufferViews: { byteOffset?: number; byteLength: number }[];
}
export interface SolidTile { parts: Part[]; /** Height of the ground at every building, NaN where the survey does not say. */ ground: number[] }

const AXIS = 6378137, E2 = 0.0066943799901413165;

/** @param ox corner of the piece in local metres; what comes back is relative to it, heights are above sea level */
export function readTile(file: ArrayBuffer, draco: Draco, geo: GeoFrame, ox: number, oz: number): SolidTile {
  const v = new DataView(file), text = (at: number, n: number) => new TextDecoder().decode(new Uint8Array(file, at, n)).replace(/\0+$/, '');
  if (v.getUint32(0, true) !== 0x6d643362) throw new Error('not a tile of buildings');
  const fj = v.getUint32(12, true), fb = v.getUint32(16, true), bj = v.getUint32(20, true), bb = v.getUint32(24, true);
  const feature = JSON.parse(text(28, fj)) as { BATCH_LENGTH: number; RTC_CENTER?: number[] }, batch = JSON.parse(text(28 + fj + fb, bj) || '{}') as Record<string, unknown[]>;
  const at = 28 + fj + fb + bj + bb, jl = v.getUint32(at + 12, true), g = JSON.parse(text(at + 20, jl)) as Gltf, bin = at + 28 + jl;
  const C = feature.RTC_CENTER ?? [0, 0, 0];
  // ---- the way from the centre of the earth to the local frame: level at the middle of the tile
  let frame: ((x: number, y: number, z: number, out: Float64Array, o: number) => void) | null = null;
  const place = (X: number, Y: number, Z: number) => {
    const p = Math.hypot(X, Y), lon = Math.atan2(Y, X);
    let lat = Math.atan2(Z, p * (1 - E2)), h = 0;
    for (let i = 0; i < 6; i++) { const N = AXIS / Math.sqrt(1 - E2 * Math.sin(lat) ** 2); h = p / Math.cos(lat) - N; lat = Math.atan2(Z, p * (1 - (E2 * N) / (N + h))); }
    const sa = Math.sin(lat), ca = Math.cos(lat), so = Math.sin(lon), co = Math.cos(lon), W = Math.sqrt(1 - E2 * sa * sa), rn = AXIS / W + h, rm = (AXIS * (1 - E2)) / W ** 3 + h;
    const q = (e: number, n: number) => geo.toLocal({ lat: (lat + n / rm) / DEG, lon: (lon + e / (rn * ca)) / DEG }), o0 = q(0, 0), kx = (q(1000, 0).x - q(-1000, 0).x) / 2000, kz = (q(0, 1000).z - q(0, -1000).z) / 2000;
    frame = (x, y, z, out, o) => {
      const e = -so * x + co * y, n = -sa * co * x - sa * so * y + ca * z, u = ca * co * x + ca * so * y + sa * z;
      out[o] = o0.x + e * kx - ox; out[o + 1] = h + u + (e * e + n * n) / (2 * AXIS); out[o + 2] = o0.z + n * kz - oz;
    };
  };
  const parts: Part[] = [];
  let T0: number[] | null = null; // the first node says where the middle is
  for (const node of g.nodes) {
    if (node.mesh === undefined) continue;
    const [qx, qy, qz, qw] = node.rotation ?? [0, 0, 0, 1], T = node.translation ?? [0, 0, 0], S = node.scale ?? [1, 1, 1];
    const R = [1 - 2 * (qy * qy + qz * qz), 2 * (qx * qy - qz * qw), 2 * (qx * qz + qy * qw), 2 * (qx * qy + qz * qw), 1 - 2 * (qx * qx + qz * qz), 2 * (qy * qz - qx * qw), 2 * (qx * qz - qy * qw), 2 * (qy * qz + qx * qw), 1 - 2 * (qx * qx + qy * qy)];
    if (!T0) { T0 = T; place(C[0] + T[0], C[1] - T[2], C[2] + T[1]); }
    const dx = T[0] - T0[0], dy = T[1] - T0[1], dz = T[2] - T0[2];
    for (const p of g.meshes[node.mesh].primitives) {
      const x = p.extensions.KHR_draco_mesh_compression, view = g.bufferViews[x.bufferView];
      const { points, index, id } = unpack(draco, new Int8Array(file, bin + (view.byteOffset ?? 0), view.byteLength), x.attributes);
      const n = points.length / 3, out = new Float64Array(n * 3);
      for (let i = 0; i < n; i++) {
        const a = points[i * 3] * S[0], b = points[i * 3 + 1] * S[1], c = points[i * 3 + 2] * S[2];
        // glTF has y up; relative to the middle of the tile
        const gx = R[0] * a + R[1] * b + R[2] * c, gy = R[3] * a + R[4] * b + R[5] * c, gz = R[6] * a + R[7] * b + R[8] * c;
        frame!(gx + dx, -gz - dz, gy + dy, out, i * 3);
      }
      const col = g.materials?.[p.material ?? 0]?.pbrMetallicRoughness?.baseColorFactor ?? [1, 1, 1];
      parts.push({ roof: col[0] > 0.5 && col[1] < 0.5 * col[0], p: out, index, id });
    }
  }
  const low = (batch.GELAENDEPUNKT ?? []) as number[], ground: number[] = [];
  for (let i = 0; i < feature.BATCH_LENGTH; i++) ground.push(Number(low[i] ?? NaN));
  return { parts, ground };
}

function unpack(d: Draco, data: Int8Array, ids: Record<string, number>) {
  const buf = new d.DecoderBuffer(), dec = new d.Decoder(), mesh = new d.Mesh();
  try {
    buf.Init(data, data.byteLength);
    if (!dec.DecodeBufferToMesh(buf, mesh).ok()) throw new Error('damaged tile');
    const n = mesh.num_points(), f = mesh.num_faces() * 3;
    const take = (id: number, size: number) => {
      const bytes = n * size * 4, ptr = d._malloc(bytes);
      dec.GetAttributeDataArrayForAllPoints(mesh, dec.GetAttributeByUniqueId(mesh, id), d.DT_FLOAT32, bytes, ptr);
      const out = new Float32Array(d.HEAPF32.buffer, ptr, n * size).slice();
      d._free(ptr);
      return out;
    };
    const points = take(ids.POSITION, 3), id = take(ids._BATCHID, 1), ptr = d._malloc(f * 4);
    dec.GetTrianglesUInt32Array(mesh, f * 4, ptr);
    const index = new Uint32Array(d.HEAPF32.buffer, ptr, f).slice();
    d._free(ptr);
    return { points, index, id };
  } finally { d.destroy(mesh); d.destroy(dec); d.destroy(buf); }
}
