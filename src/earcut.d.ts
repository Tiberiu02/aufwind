declare module 'three/src/extras/lib/earcut.js' {
  export default function earcut(data: ArrayLike<number>, holes?: number[], dim?: number): number[];
}
declare module 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js' {
  const create: (o: { wasmBinary: ArrayBuffer }) => Promise<import('./workers/tiles3d').Draco>;
  export default create;
}
