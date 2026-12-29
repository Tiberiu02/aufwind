import { Glider, TUNE, type GliderInput } from '../src/sim/glider';
import { wingById } from '../src/sim/wings';
const D = 180 / Math.PI;
function sim(id: string, T: number, f: (t: number, i: GliderInput) => void, probe?: (t: number, g: Glider, turned: number) => void) {
  const g = new Glider(wingById(id)); g.reset(0, 1000, 0, 0);
  const inp: GliderInput = { brakeL: 0, brakeR: 0, shift: 0, bar: 0 }; const dt = 1 / 240;
  for (let i = 0; i < 240 * 15; i++) { g.updateControls(inp, dt); g.step(dt, 1.1116); }
  let ph = g.heading, turned = 0;
  for (let i = 0; i <= T * 240; i++) {
    const t = i * dt; f(t, inp); g.updateControls(inp, dt); g.step(dt, 1.1116);
    let dh = g.heading - ph; if (dh > Math.PI) dh -= 2 * Math.PI; if (dh < -Math.PI) dh += 2 * Math.PI; turned += dh; ph = g.heading;
    probe?.(t, g, turned * D);
  }
  return g;
}
export function metrics(id: string) {
  const turn = (b: number, s: number, T = 30) => {
    let y0 = 0, t0 = 0, a0 = 0, bank = 0, n = 0, bmin = 99, bmax = -99, r = { bank: 0, t360: 0, sink: 0, osc: 0, g: 0 }, gm = 0;
    sim(id, T, (_, i) => { i.shift = s; i.brakeR = b; }, (t, g, a) => {
      if (t < T / 2) { y0 = g.pos[1]; t0 = t; a0 = a; return; }
      bank += g.bank * D; n++; bmin = Math.min(bmin, g.bank * D); bmax = Math.max(bmax, g.bank * D); gm = Math.max(gm, g.gLoad);
      r = { bank: bank / n, t360: 360 / Math.max(0.01, (a - a0) / (t - t0)), sink: (y0 - g.pos[1]) / (t - t0), osc: bmax - bmin, g: gm };
    });
    return `${r.bank.toFixed(0)}°±${(r.osc / 2).toFixed(0)} ${r.t360.toFixed(1)}s ${r.sink.toFixed(1)}m/s ${r.g.toFixed(1)}G`;
  };
  // roll reversal time: from steady to 30 deg
  let t30 = 0; sim(id, 8, (_, i) => { i.shift = 1; i.brakeR = 0.4; }, (t, g) => { if (!t30 && g.bank * D > 30) t30 = t; });
  let dive = 0, zoom = 0; sim(id, 10, (t, i) => { i.brakeL = i.brakeR = t < 2.5 ? 0.6 : 0; }, (t, g) => { if (t > 2.5) dive = Math.min(dive, g.pitch * D); else zoom = Math.max(zoom, g.pitch * D); });
  // phugoid damping: vz amplitude late after release
  let amp = 0, late = 0; sim(id, 26, (t, i) => { i.brakeL = i.brakeR = t < 2.5 ? 0.6 : 0; }, (t, g) => { const e = Math.abs(g.vel[1] + 1.08); if (t > 4 && t < 12) amp = Math.max(amp, e); if (t > 18) late = Math.max(late, e); });
  let flare = 9; sim(id, 3, (t, i) => { i.brakeL = i.brakeR = Math.min(1, t * 1.4); }, (t, g) => { flare = Math.min(flare, Math.hypot(g.vel[0], g.vel[2]) * 3.6 + Math.max(0, -g.vel[1]) * 20); });
  return { ws: turn(0, 1, 40), b30: turn(0.3, 0), b20ws: turn(0.2, 1), b30ws: turn(0.3, 1), b45ws: turn(0.45, 1), b65ws: turn(0.65, 1, 20), t30: t30.toFixed(2), dive: dive.toFixed(0), zoom: zoom.toFixed(0), phug: `${amp.toFixed(1)}->${late.toFixed(2)}` };
}
const sets = JSON.parse(process.argv[2] ?? '[{}]');
const id = process.argv[3] ?? 'kite';
const base = { ...TUNE };
for (const s of sets) {
  Object.assign(TUNE, base, s);
  console.log(JSON.stringify(s)); console.log('  ', Object.entries(metrics(id)).map(([k, v]) => `${k}: ${v}`).join(' | '));
}
