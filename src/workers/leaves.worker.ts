/// <reference lib="webworker" />
/** Paints foliage away from the page, which stays free while a place loads. */
import { leafLevels, type Species } from '../world/flora/leaves';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (e: MessageEvent<{ sp: Species; bare: boolean }>) => {
  const levels = leafLevels(e.data.sp, e.data.bare);
  ctx.postMessage({ ...e.data, levels }, levels.map((l) => l.data.buffer));
};
