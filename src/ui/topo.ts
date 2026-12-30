/** Topographic map tiles drawn in the browser, for places whose survey publishes no map. */
import type { MapJob, MapReply } from '../workers/map.worker';

let worker: Worker | null = null;
const tiles = new Map<string, ImageBitmap | null>();
const waits = new Set<() => void>();

/** A 512 pixel tile, or null while it is being drawn. `ready` is called whenever a tile arrives. */
export function topo(z: number, x: number, y: number, ready?: () => void): ImageBitmap | null {
  const key = `${z}/${x}/${y}`, have = tiles.get(key);
  if (have !== undefined) { if (have) { tiles.delete(key); tiles.set(key, have); } return have; }
  if (!worker) {
    worker = new Worker(new URL('../workers/map.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<MapReply>) => {
      if (e.data.image) tiles.set(e.data.key, e.data.image); else setTimeout(() => tiles.delete(e.data.key), 20000); // try again some time
      for (const f of waits) f();
    };
  }
  if (ready) waits.add(ready);
  tiles.set(key, null);
  worker.postMessage({ key, z, x, y } satisfies MapJob);
  if (tiles.size > 90) for (const [k, t] of tiles) { if (tiles.size <= 90) break; if (t) { t.close(); tiles.delete(k); } }
  return null;
}
/** A coarser tile that is already there, to show in the meantime. */
export const drawn = (z: number, x: number, y: number) => tiles.get(`${z}/${x}/${y}`) ?? null;
export const quit = (ready: () => void) => waits.delete(ready);
