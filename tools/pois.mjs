// Lists paragliding launches and landings from OpenStreetMap vector tiles around given points.
import { VectorTile } from '@mapbox/vector-tile';
import { PbfReader } from 'pbf';
const tj = await (await fetch('https://tiles.openfreemap.org/planet')).json();
const T = tj.tiles[0];
const D = Math.PI / 180;
const t = (lat, lon, z) => [((lon + 180) / 360) * 2 ** z, ((1 - Math.asinh(Math.tan(lat * D)) / Math.PI) / 2) * 2 ** z];
const ll = (x, y, z) => [Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / 2 ** z))) / D, (x / 2 ** z) * 360 - 180];
const sites = process.argv.slice(2).map((s) => { const [n, a, b, r] = s.split(','); return { n, lat: +a, lon: +b, r: +(r ?? 3) }; });
for (const s of sites) {
  const [cx, cy] = t(s.lat, s.lon, 14).map(Math.floor);
  const found = new Map();
  const jobs = [];
  for (let y = cy - s.r; y <= cy + s.r; y++) for (let x = cx - s.r; x <= cx + s.r; x++) jobs.push([x, y]);
  await Promise.all(Array.from({ length: 10 }, async () => {
    while (jobs.length) {
      const [x, y] = jobs.pop();
      const r = await fetch(T.replace('{z}', 14).replace('{x}', x).replace('{y}', y)).catch(() => null);
      if (!r?.ok) continue;
      const vt = new VectorTile(new PbfReader(new Uint8Array(await r.arrayBuffer())));
      for (const l of ['poi', 'landuse', 'park']) {
        const L = vt.layers[l]; if (!L) continue;
        for (let i = 0; i < L.length; i++) {
          const f = L.feature(i), p = f.properties;
          const str = JSON.stringify(p).toLowerCase();
          if (!/free_flying|paraglid|gleitschirm|startplatz|landeplatz|parapente|d[eé]collage|atterrissage|voo livre|vuelo libre|hang_gliding/.test(str)) continue;
          const g = f.loadGeometry()[0][0];
          const [la, lo] = ll(x + g.x / L.extent, y + g.y / L.extent, 14);
          found.set(la.toFixed(5) + lo.toFixed(5), `${la.toFixed(5)},${lo.toFixed(5)} ${p.class}/${p.subclass ?? ''} ${p.name ?? ''}`);
        }
      }
    }
  }));
  console.log(`## ${s.n}`); for (const v of found.values()) console.log('  ', v);
}
