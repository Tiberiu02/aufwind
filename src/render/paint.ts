/** Pictures worked out in the browser: several workers paint at once, away from the page. */
import { cores } from '../core/device';
import { kept } from '../core/kept';
import type { MaterialRequest } from '../workers/material.worker';
import address from '../workers/material.worker?worker&url';

/** The first take-off waits for them, and phones have small cores to spare. */
const MOST = cores >= 6 ? 3 : 2;
const jobs: { ask: MaterialRequest; done: (d: Uint8Array<ArrayBuffer>) => void }[] = [];
let busy = 0;

export const painted = (ask: MaterialRequest) => kept(address, Object.entries(ask).map((p) => p.join('=')).join('&'), () => new Promise((done) => { jobs.push({ ask, done }); hire(); }));

function hire() {
  if (busy >= MOST || !jobs.length) return;
  busy++;
  const w = new Worker(address, { type: 'module' }), leave = () => { w.terminate(); busy--; };
  const next = () => {
    const j = jobs.shift();
    if (!j) { leave(); return; }
    w.onmessage = (e: MessageEvent<Uint8Array<ArrayBuffer>>) => { j.done(e.data); next(); };
    w.onerror = () => { jobs.unshift(j); leave(); setTimeout(hire, 3000); }; // its program did not arrive
    w.postMessage(j.ask);
  };
  next();
}
