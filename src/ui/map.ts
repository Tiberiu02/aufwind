/** Moving map. In Switzerland it is the national map; elsewhere the aerial photo. */
import { clamp } from '../core/math';
import type { TrackPoint } from '../game/session';
import type { Site } from '../game/sites';
import type { GeoFrame } from '../world/geo';
import { IMAGERY, fill } from '../world/sources';

export interface MapMarks {
  x: number;
  z: number;
  /** Direction of flight, radians. */
  course: number;
  track: readonly TrackPoint[];
  target?: { x: number; z: number };
  launch?: { x: number; z: number };
  circles?: { x: number; z: number; r: number; color: string; label?: string; fill?: boolean }[];
  others?: { x: number; z: number }[];
  line?: { x: number; z: number }[];
}

export class MapView {
  private readonly cache = new Map<string, HTMLImageElement>();
  private readonly url: string;
  private readonly maxZ: number;
  /** A drawn map, not a photo. */
  private readonly drawn: boolean;

  constructor(site: Site, private readonly geo: GeoFrame) {
    this.drawn = site.swiss;
    if (site.swiss) {
      this.url = 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg';
      this.maxZ = 16;
    } else {
      this.url = IMAGERY[site.imagery].url;
      this.maxZ = Math.min(16, IMAGERY[site.imagery].maxZoom);
    }
  }

  private tile(z: number, x: number, y: number) {
    const k = `${z}/${x}/${y}`;
    let i = this.cache.get(k);
    if (!i) {
      if (this.cache.size > 160) this.cache.delete(this.cache.keys().next().value!);
      i = new Image();
      i.decoding = 'async';
      i.src = fill(this.url, z, x, y);
      this.cache.set(k, i);
    }
    return i.complete && i.naturalWidth ? i : null;
  }

  /** @param mpp metres per canvas pixel */
  draw(g: CanvasRenderingContext2D, w: number, hgt: number, cx: number, cz: number, mpp: number, m: MapMarks, scale = 1) {
    const { geo } = this;
    let z = Math.round(Math.log2(geo.tileSize(0) / 256 / mpp) - 0.25);
    z = clamp(z, 6, this.maxZ);
    const size = geo.tileSize(z), px = size / mpp;
    g.fillStyle = '#d9ddd4';
    g.fillRect(0, 0, w, hgt);
    const a = geo.tileAt(z, cx - (w / 2) * mpp, cz - (hgt / 2) * mpp), b = geo.tileAt(z, cx + (w / 2) * mpp, cz + (hgt / 2) * mpp);
    g.imageSmoothingEnabled = true;
    for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) {
      const o = geo.tileOrigin(z, x, y), i = this.tile(z, x, y);
      if (i) g.drawImage(i, (o.x - cx) / mpp + w / 2, (o.z - cz) / mpp + hgt / 2, px + 0.6, px + 0.6);
    }
    if (!this.drawn) { g.globalCompositeOperation = 'screen'; g.fillStyle = 'rgb(58,60,50)'; g.fillRect(0, 0, w, hgt); g.globalCompositeOperation = 'source-over'; } // photos are dark next to a drawn map
    const X = (x: number) => (x - cx) / mpp + w / 2, Y = (zz: number) => (zz - cz) / mpp + hgt / 2;
    g.lineJoin = g.lineCap = 'round';

    for (const c of m.circles ?? []) {
      g.beginPath();
      g.arc(X(c.x), Y(c.z), Math.max(2, c.r / mpp), 0, 7);
      g.strokeStyle = c.color; g.lineWidth = 2 * scale;
      if (c.fill) { g.globalAlpha = 0.28; g.fillStyle = c.color; g.fill(); g.globalAlpha = 1; }
      g.stroke();
      if (c.label) this.text(g, c.label, X(c.x), Y(c.z) - (c.label.length > 1 ? Math.max(2, c.r / mpp) + 9 * scale : 0), scale, 'center');
    }
    if (m.line && m.line.length > 1) {
      g.beginPath();
      m.line.forEach((p, i) => (i ? g.lineTo(X(p.x), Y(p.z)) : g.moveTo(X(p.x), Y(p.z))));
      g.strokeStyle = 'rgba(255,255,255,.8)'; g.lineWidth = 4 * scale; g.stroke();
      g.strokeStyle = '#000'; g.setLineDash([6 * scale, 5 * scale]); g.lineWidth = 1.5 * scale; g.stroke(); g.setLineDash([]);
    }

    // ---- track, coloured by climb
    const t = m.track;
    const step = Math.max(1, Math.floor(t.length / 1400));
    g.lineWidth = 5 * scale; g.strokeStyle = 'rgba(255,255,255,.85)';
    g.beginPath();
    for (let i = 0; i < t.length; i += step) i ? g.lineTo(X(t[i].x), Y(t[i].z)) : g.moveTo(X(t[i].x), Y(t[i].z));
    g.lineTo(X(m.x), Y(m.z));
    if (t.length) g.stroke();
    g.lineWidth = 2.6 * scale;
    for (let i = step; i < t.length; i += step) {
      g.strokeStyle = climbColor(t[i].climb);
      g.beginPath(); g.moveTo(X(t[i - step].x), Y(t[i - step].z)); g.lineTo(X(t[i].x), Y(t[i].z)); g.stroke();
    }
    if (m.launch) this.dot(g, X(m.launch.x), Y(m.launch.z), 4 * scale, '#fff', '#000');
    if (m.target) {
      const x = X(m.target.x), y = Y(m.target.z);
      for (const [r, c] of [[9, '#fff'], [6.5, '#d52b1e'], [3, '#fff']] as const) { g.beginPath(); g.arc(x, y, r * scale, 0, 7); g.fillStyle = c; g.fill(); }
      g.beginPath(); g.arc(x, y, 9 * scale, 0, 7); g.strokeStyle = '#000'; g.lineWidth = scale; g.stroke();
    }
    for (const o of m.others ?? []) this.dot(g, X(o.x), Y(o.z), 3 * scale, '#1b5fa8', '#fff');

    // ---- the glider: a small canopy seen from above
    g.save();
    g.translate(X(m.x), Y(m.z));
    g.rotate(m.course);
    g.scale(scale, scale);
    g.beginPath();
    g.moveTo(-11, 4); g.quadraticCurveTo(0, -9, 11, 4); g.quadraticCurveTo(0, -1, -11, 4); g.closePath();
    g.fillStyle = '#f5c400'; g.strokeStyle = '#000'; g.lineWidth = 1.6; g.fill(); g.stroke();
    g.beginPath(); g.moveTo(0, -6); g.lineTo(0, -15); g.stroke();
    g.restore();
  }

  private dot(g: CanvasRenderingContext2D, x: number, y: number, r: number, f: string, s: string) {
    g.beginPath(); g.arc(x, y, r, 0, 7);
    g.fillStyle = f; g.fill(); g.strokeStyle = s; g.lineWidth = 1.5; g.stroke();
  }

  private text(g: CanvasRenderingContext2D, t: string, x: number, y: number, s: number, al: CanvasTextAlign) {
    g.font = `700 ${12 * s}px "Istok Web", sans-serif`;
    g.textAlign = al; g.textBaseline = 'middle';
    g.lineWidth = 3 * s; g.strokeStyle = '#fff'; g.strokeText(t, x, y);
    g.fillStyle = '#000'; g.fillText(t, x, y);
  }
}

export function climbColor(v: number) {
  if (v > 0.2) return v > 2 ? '#00702e' : '#2f9e4f';
  if (v > -1.3) return '#33383d';
  return v < -3 ? '#a5160c' : '#d9762b';
}
