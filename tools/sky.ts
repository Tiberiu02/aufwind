import { computeSky, sunDirection, SKY_W, SKY_H, skyElevation } from '../src/world/atmosphere';
for (const el of [60, 30, 10, 3, 0, -4]) {
  const t = performance.now();
  const r = computeSky({ sunY: Math.sin((el * Math.PI) / 180), altitude: 1500, haze: 5 });
  const at = (deg: number, u: number) => { let b = 0, bd = 9; for (let j = 0; j < SKY_H; j++) { const d = Math.abs(skyElevation((j + 0.5) / SKY_H) - (deg * Math.PI) / 180); if (d < bd) { bd = d; b = j; } } const o = (b * SKY_W + Math.floor(u * SKY_W)) * 4; return Array.from(r.lut.slice(o, o + 3)).map((v) => v.toFixed(4)).join(','); };
  console.log(el, 'ms', (performance.now() - t).toFixed(0), 'sun', r.sun.map((v) => v.toFixed(3)).join(','), 'amb', r.ambient.map((v) => v.toFixed(4)).join(','), 'zenith', at(89, 0.9), 'hor opp', at(3, 0.95), 'hor sun', at(3, 0.1));
}
console.log(sunDirection(46.7, 196, 12), sunDirection(46.7, 196, 8), sunDirection(-45, 15, 12));
