import { Glider } from '../src/sim/glider';
import { WINGS } from '../src/sim/wings';
const D = 180 / Math.PI;
for (const w of WINGS) {
  const g = new Glider(w);
  const c = g.coefficients;
  console.log(`\n== ${w.name} cd0=${c.cd0.toFixed(4)} cdBar=${c.cdBar.toFixed(4)} iota=${c.iota0.toFixed(2)} bar=${c.iotaBar.toFixed(2)} I=${c.inertia.map((x) => x.toFixed(0))} am=${c.addedMass.map((x) => x.toFixed(1))} cy=${c.canopyY.toFixed(2)} py=${c.pilotY.toFixed(2)} R=${c.arcRadius.toFixed(2)}`);
  for (const [b, bar] of [[0, 0], [0.15, 0], [0.3, 0], [0.45, 0], [0.6, 0], [0.75, 0], [0.9, 0], [1, 0], [0, 0.5], [0, 1]] as const) {
    const r = g.steady(b, bar);
    console.log(`brake ${b} bar ${bar}: ${(r.speed * 3.6).toFixed(1)} km/h  glide ${r.glide.toFixed(2)}  sink ${r.sink.toFixed(2)}  aoa ${(r.alpha * D).toFixed(1)}  pitch ${(r.pitch * D).toFixed(1)} ${r.ok ? '' : 'NOT CONVERGED'}`);
  }
}
