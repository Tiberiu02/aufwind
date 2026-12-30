/** Pictures of foliage: painted once per visit in a worker, then kept for every place that needs them. */
import * as THREE from 'three';
import type { Level, Species } from './leaves';

const kept = new Map<string, Promise<Level[]>>(), waiting = new Map<string, (l: Level[]) => void>();
let worker: Worker | null = null;

function levels(sp: Species, bare: boolean) {
  const key = `${sp}/${bare}`;
  let p = kept.get(key);
  if (!p) {
    if (!worker) {
      worker = new Worker(new URL('../../workers/leaves.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (e: MessageEvent<{ sp: Species; bare: boolean; levels: Level[] }>) => {
        const k = `${e.data.sp}/${e.data.bare}`;
        waiting.get(k)?.(e.data.levels);
        waiting.delete(k);
        if (!waiting.size) { worker!.terminate(); worker = null; }
      };
    }
    p = new Promise((r) => waiting.set(key, r));
    kept.set(key, p);
    worker.postMessage({ sp, bare });
  }
  return p;
}

/** Nothing to see through it: stands in until the picture is there. */
export function noLeaf() {
  const t = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  t.needsUpdate = true;
  return t;
}

export async function leafTexture(sp: Species, bare = false): Promise<THREE.DataTexture> {
  const l = await levels(sp, bare), t = new THREE.DataTexture(l[0].data as Uint8Array<ArrayBuffer>, l[0].width, l[0].height, THREE.RGBAFormat);
  t.mipmaps = l as unknown as THREE.DataTexture['mipmaps'];
  t.generateMipmaps = false;
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
