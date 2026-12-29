/** Close-up surfaces of the ground as two stacked pictures, painted in a worker once per visit. */
import * as THREE from 'three';
import { LAYERS, type MaterialReply } from '../workers/material.worker';

const blank = (v: number[]) => {
  const t = new THREE.DataArrayTexture(new Uint8Array(LAYERS.flatMap(() => v)), 1, 1, LAYERS.length);
  t.needsUpdate = true;
  return t;
};

export const groundMaterials = {
  /** Colour relative to the average (square root / 2) and height. */
  uMatC: { value: blank([128, 128, 128, 128]) as THREE.Texture },
  /** Relief x, relief z, openness. */
  uMatR: { value: blank([128, 128, 255, 255]) as THREE.Texture },
};

let asked = 0;
export function paintGround(size: number, anisotropy: number, ready?: () => void) {
  if (asked >= size) { ready?.(); return; }
  asked = size;
  const w = new Worker(new URL('../workers/material.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e: MessageEvent<MaterialReply>) => {
    const { size: S, color, relief } = e.data;
    w.terminate();
    const make = (d: Uint8Array) => {
      const t = new THREE.DataArrayTexture(d as Uint8Array<ArrayBuffer>, S, S, LAYERS.length);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = Math.min(4, anisotropy);
      t.needsUpdate = true;
      return t;
    };
    groundMaterials.uMatC.value = make(color);
    groundMaterials.uMatR.value = make(relief);
    ready?.();
  };
  w.postMessage({ size });
}
