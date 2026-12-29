import { Glider, type GliderInput } from '../src/sim/glider';
import { wingById } from '../src/sim/wings';
const D = 180 / Math.PI;
export function run(id: string, label: string, T: number, f: (t: number, i: GliderInput, g: Glider) => void, every = 1, wind?: (t: number, g: Glider) => void) {
  const g = new Glider(wingById(id));
  g.reset(0, 1000, 0, 0);
  const inp: GliderInput = { brakeL: 0, brakeR: 0, shift: 0, bar: 0 };
  const dt = 1 / 240;
  console.log(`\n--- ${id}: ${label}`);
  let h0 = 0, turned = 0, ph = 0, next = 0;
  // settle
  for (let i = 0; i < 240 * 12; i++) { g.updateControls(inp, dt); g.step(dt, 1.1116); }
  h0 = g.heading; ph = h0;
  let gmax = 0;
  for (let i = 0; i <= T * 240; i++) {
    const t = i * dt;
    f(t, inp, g); wind?.(t, g);
    g.updateControls(inp, dt); g.step(dt, 1.1116);
    let dh = g.heading - ph; if (dh > Math.PI) dh -= 2 * Math.PI; if (dh < -Math.PI) dh += 2 * Math.PI; turned += dh; ph = g.heading;
    gmax = Math.max(gmax, g.gLoad);
    if (t >= next - 1e-9) {
      next += every;
      console.log(`t=${t.toFixed(1).padStart(5)} v=${(g.airspeed * 3.6).toFixed(1).padStart(5)} vz=${g.vel[1].toFixed(2).padStart(6)} bank=${(g.bank * D).toFixed(1).padStart(6)} pitch=${(g.pitch * D).toFixed(1).padStart(6)} yawrate=${(-g.w[1] * D).toFixed(1).padStart(6)} turned=${(turned * D).toFixed(0).padStart(5)} aoa=${(g.alphaMid * D).toFixed(1).padStart(5)} G=${g.gLoad.toFixed(2)} col=${g.collapsed.toFixed(2)} st=${g.stalled.toFixed(2)}`);
    }
  }
  return g;
}
const which = process.argv[2] ?? 'all';
const W = process.argv[3] ?? 'kite';
const S: Record<string, () => void> = {
  shift: () => run(W, 'full weight shift right, no brake', 30, (t, i) => { i.shift = 1; }, 2),
  turn30: () => run(W, '30% right brake + weight shift', 24, (t, i) => { i.shift = 1; i.brakeR = 0.3; }, 1),
  brakeonly: () => run(W, '30% right brake only', 24, (t, i) => { i.brakeR = 0.3; }, 1),
  spiral: () => { run(W, '65% right brake + shift held 14 s then release', 30, (t, i) => { i.shift = t < 14 ? 1 : 0; i.brakeR = t < 14 ? 0.65 : 0; }, 1); },
  flare: () => { run(W, 'flare: full brakes in 1 s from trim', 5, (t, i) => { i.brakeL = i.brakeR = Math.min(1, t); }, 0.25); },
  pitch: () => { run(W, 'brakes 60% for 2.5 s then release', 30, (t, i) => { i.brakeL = i.brakeR = t < 2.5 ? 0.6 : 0; }, 0.5); },
  bar: () => { run(W, 'full bar 8 s then release', 18, (t, i) => { i.bar = t < 8 ? 1 : 0; }, 1); },
  stall: () => { run(W, 'full stall 4 s, release', 16, (t, i) => { i.brakeL = i.brakeR = t < 5 ? 1 : 0; }, 0.5); },
  gust: () => { run(W, 'enter 3 m/s thermal symmetric', 10, () => { }, 0.5, (t, g) => { const w = t > 1 ? 3 : 0; for (let k = 0; k < 14; k++) g.windS[k * 3 + 1] = w; g.windP[1] = w; }); },
  sink: () => { run(W, 'fall out of 3 m/s lift', 10, () => { }, 0.5, (t, g) => { const w = t < 1 ? 3 : -1; for (let k = 0; k < 14; k++) g.windS[k * 3 + 1] = w; g.windP[1] = w; }); },
  asym: () => { run(W, 'thermal on right half only', 10, () => { }, 0.5, (t, g) => { const w = t > 1 && t < 3 ? 2.5 : 0; for (let k = 7; k < 14; k++) g.windS[k * 3 + 1] = w; }); },
};
if (which === 'all') for (const k in S) S[k](); else S[which]();
