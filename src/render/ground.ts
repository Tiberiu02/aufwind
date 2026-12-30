/** Close-up surfaces of the ground as one stack of pictures, painted in a worker once per visit. */
import * as THREE from 'three';
import { DEPTH } from '../workers/layout';
import type { MaterialReply } from '../workers/material.worker';

const blank = (() => {
  const t = new THREE.DataArrayTexture(new Uint8Array(DEPTH * 4).fill(128), 1, 1, DEPTH);
  t.needsUpdate = true;
  return t;
})();

export const groundMaterials = {
  /** Relief x, relief z, light and dark (square root / 2), openness. */
  uMat: { value: blank as THREE.Texture },
  /** Pixels a side, as a power of two. */
  uMatN: { value: 0 },
};

/** Have the surfaces been painted? */
export const groundPainted = () => groundMaterials.uMat.value !== blank;

let asked = 0;
export function paintGround(size: number, ready?: () => void) {
  if (asked >= size) { ready?.(); return; }
  asked = size;
  const w = new Worker(new URL('../workers/material.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<MaterialReply>) => {
    const { size: S, data } = e.data;
    w.terminate();
    const t = new THREE.DataArrayTexture(data as Uint8Array<ArrayBuffer>, S, S, DEPTH);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    if (groundMaterials.uMat.value !== blank) groundMaterials.uMat.value.dispose();
    groundMaterials.uMat.value = t;
    groundMaterials.uMatN.value = Math.log2(S);
    ready?.();
  };
  w.postMessage({ size });
}
