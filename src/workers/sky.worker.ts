/// <reference lib="webworker" />
import { computeSky, type SkyRequest } from '../world/atmosphere';

self.onmessage = (e: MessageEvent<SkyRequest>) => {
  const r = computeSky(e.data);
  (self as unknown as DedicatedWorkerGlobalScope).postMessage(r, [r.lut.buffer]);
};
