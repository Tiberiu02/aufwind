/** Pictures of foliage: painted by a worker the first time, then kept for every place that needs them and for the next visit. */
import * as THREE from 'three';
import { cores } from '../../core/device';
import { kept } from '../../core/kept';
import address from '../../workers/leaves.worker?worker&url';
import { LEAF_SIZE, type Level, type Species } from './leaves';

type Bytes = Uint8Array<ArrayBuffer>;
const known = new Map<string, Promise<Level[]>>(), waiting = new Map<string, (d: Bytes) => void>(), painters: Worker[] = [];
let turn = 0;

function paint(sp: Species, bare: boolean) {
  const k = turn++ % (cores >= 6 ? 2 : 1);
  if (!painters[k]) {
    const w = (painters[k] = new Worker(address, { type: 'module' }));
    w.onmessage = (e: MessageEvent<{ sp: Species; bare: boolean; all: Bytes }>) => {
      const key = `${e.data.sp}/${e.data.bare}`;
      waiting.get(key)?.(e.data.all);
      waiting.delete(key);
      if (!waiting.size) { for (const p of painters) p?.terminate(); painters.length = 0; }
    };
  }
  painters[k].postMessage({ sp, bare });
  return new Promise<Bytes>((r) => waiting.set(`${sp}/${bare}`, r));
}

function levels(sp: Species, bare: boolean) {
  const key = `${sp}/${bare}`;
  let p = known.get(key);
  if (!p) known.set(key, (p = kept(address, key, () => paint(sp, bare)).then((d) => {
    const out: Level[] = [];
    for (let n = LEAF_SIZE, o = 0; n >= 1; o += n * n * 4, n >>= 1) out.push({ data: d.subarray(o, o + n * n * 4), width: n, height: n });
    return out;
  })));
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
