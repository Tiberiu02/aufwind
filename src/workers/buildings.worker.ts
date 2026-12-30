/// <reference lib="webworker" />
/** Fetches surveyed buildings, unpacks them and hands over only what can be seen. */
import create from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js';
import wasm from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url';
import { download } from '../core/net';
import { GeoFrame, type LatLon } from '../world/geo';
import type { Pt } from './houses';
import { rebuild, type SolidMesh } from './solids';
import { readTile, type Draco } from './tiles3d';

export interface BuildingRequest {
  id: number;
  url: string;
  origin: LatLon;
  /** Corner of the piece in local metres. */
  ox: number;
  oz: number;
  /** Strips for take-off and landing, local metres and half the width. */
  free: { ax: number; az: number; bx: number; bz: number; r: number }[];
}
export interface BuildingReply {
  id: number;
  /** Null if there is no such piece. */
  mesh: SolidMesh | null;
  failed: boolean;
}

const ctx = self as unknown as DedicatedWorkerGlobalScope;
let decoder: Promise<Draco> | null = null;

ctx.onmessage = async (e: MessageEvent<BuildingRequest>) => {
  const m = e.data, out: BuildingReply = { id: m.id, mesh: null, failed: false };
  try {
    const file = await download(m.url, (r) => r.arrayBuffer(), undefined, 2);
    if (file) {
      const draco = await (decoder ??= download(wasm, (r) => r.arrayBuffer()).then((b) => create({ wasmBinary: b! })));
      const t = readTile(file, draco, new GeoFrame(m.origin), m.ox, m.oz);
      out.mesh = rebuild(t.parts, t.ground, (ring: Pt[]) => !m.free.some((c) => ring.some(([x, z]) => { const dx = c.bx - c.ax, dz = c.bz - c.az, u = m.ox + x - c.ax, v = m.oz + z - c.az, k = Math.min(1, Math.max(0, (u * dx + v * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(u - dx * k, v - dz * k) < c.r - 6; })));
    }
  } catch { out.failed = true; }
  const s = out.mesh;
  ctx.postMessage(out, s ? [s.position.buffer, s.normal.buffer, s.wall.buffer, s.color.buffer, s.index.buffer, s.info.buffer, s.tips.buffer, s.boxes.buffer, s.mask.on.buffer] : []);
};
