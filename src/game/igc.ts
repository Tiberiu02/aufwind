/** Flight recorder files in the IGC format that real flight-analysis tools read. */
import type { GeoFrame } from '../world/geo';
import type { TrackPoint } from './session';
import type { Site } from './sites';

const two = (n: number) => String(Math.floor(n)).padStart(2, '0');

export function toIgc(site: Site, geo: GeoFrame, track: readonly TrackPoint[], glider: string, solarStart: number, date = new Date()): string {
  const utc0 = ((solarStart - site.launch.lon / 15) * 3600 + 86400) % 86400;
  const lines = [
    'AXXXAUFWIND Aufwind paragliding simulator',
    `HFDTEDATE:${two(date.getDate())}${two(date.getMonth() + 1)}${two(date.getFullYear() % 100)},01`,
    'HFPLTPILOTINCHARGE:Simulated flight',
    `HFGTYGLIDERTYPE:${glider}`,
    `HFSITSITE:${site.name}, ${site.place}`,
    'HFDTM100GPSDATUM:WGS-1984',
    'HFFTYFRTYPE:Aufwind (simulator, not a real flight)',
  ];
  const deg = (v: number, w: number, p: string, n: string) => {
    const a = Math.abs(v), d = Math.floor(a), m = Math.round((a - d) * 60000);
    return `${String(d).padStart(w, '0')}${String(Math.min(59999, m)).padStart(5, '0')}${v >= 0 ? p : n}`;
  };
  const t0 = track[0]?.t ?? 0;
  for (const p of track) {
    const ll = geo.toLatLon(p.x, p.z), t = (utc0 + p.t - t0) % 86400;
    const alt = String(Math.max(0, Math.round(p.y))).padStart(5, '0');
    lines.push(`B${two(t / 3600)}${two((t % 3600) / 60)}${two(t % 60)}${deg(ll.lat, 2, 'N', 'S')}${deg(ll.lon, 3, 'E', 'W')}A${alt}${alt}`);
  }
  return lines.join('\r\n') + '\r\n';
}
