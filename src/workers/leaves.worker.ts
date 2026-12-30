/// <reference lib="webworker" />
/** Paints foliage away from the page, which stays free while a place loads. */
import { leafLevels, type Species } from '../world/flora/leaves';

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (e: MessageEvent<{ sp: Species; bare: boolean }>) => {
  const levels = leafLevels(e.data.sp, e.data.bare), all = new Uint8Array(levels.reduce((n, l) => n + l.data.length, 0));
  let o = 0;
  for (const l of levels) { all.set(l.data, o); o += l.data.length; }
  ctx.postMessage({ ...e.data, all }, [all.buffer]);
};
