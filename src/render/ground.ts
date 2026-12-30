/** Close-up surfaces of the ground as one stack of pictures, painted by workers (see paint.ts). */
import * as THREE from 'three';
import { DEPTH } from '../workers/layout';
import { painted } from './paint';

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

/** Those that take longest come first, so that the painters finish together: rock, meadow, litter, turf, stones, asphalt, sand, snow, hummocks. */
const ORDER = [4, 1, 2, 0, 3, 7, 6, 5, 8];
let asked = 0;
export function paintGround(size: number, ready?: () => void) {
  if (asked >= size) { ready?.(); return; }
  asked = size;
  const n = size * size * 4, data = new Uint8Array(n * DEPTH);
  void Promise.all(ORDER.map((layer) => painted({ size, layer }).then((d) => data.set(d, layer * n)))).then(() => {
    if (size < asked) return;
    const t = new THREE.DataArrayTexture(data, size, size, DEPTH);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.needsUpdate = true;
    if (groundMaterials.uMat.value !== blank) groundMaterials.uMat.value.dispose();
    groundMaterials.uMat.value = t;
    groundMaterials.uMatN.value = Math.log2(size);
    ready?.();
  });
}
