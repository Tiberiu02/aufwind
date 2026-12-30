/** Moving map: the national topographic map, or one drawn here where there is none. */
import { clamp } from '../core/math';
import type { TrackPoint } from '../game/session';
import type { Site } from '../game/sites';
import type { GeoFrame } from '../world/geo';
import { names, type Name } from '../game/anywhere';
import { MAPS, fill } from '../world/sources';
import { drawn, topo } from './topo';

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
  /** Friends who fly along. */
  friends?: { x: number; z: number; course: number; name: string; color: string }[];
  line?: { x: number; z: number }[];
  /** Summits, and whether they are in the collection. */
  peaks?: { x: number; z: number; mine: boolean }[];
}

const ORDER: Record<string, number> = { city: 0, town: 1, village: 3, suburb: 4, hamlet: 5 };
const rank = (n: Name) => (n.kind === 'peak' ? 3.4 - n.ele / 2500 : (ORDER[n.cls] ?? 9) + n.rank / 30);

export class MapView {
  private readonly cache = new Map<string, HTMLImageElement>();
  private readonly url: string | null;
  private readonly labels = new Map<string, Name[] | null>();

  constructor(site: Site, private readonly geo: GeoFrame) {
    this.url = MAPS[site.imagery]?.url ?? null;
  }

  private tile(z: number, x: number, y: number): CanvasImageSource | null {
    if (!this.url) return topo(z, x, y);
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

  /** @param mpp metres per canvas pixel
   *  @param fine zoom levels finer than the size of the picture asks for */
  draw(g: CanvasRenderingContext2D, w: number, hgt: number, cx: number, cz: number, mpp: number, m: MapMarks, scale = 1, fine = 0) {
    const { geo } = this;
    const z = clamp(Math.round(Math.log2(geo.tileSize(0) / (this.url ? 256 : 512) / mpp) - (this.url ? 0.25 - fine : 0)), 6, 16);
    const size = geo.tileSize(z), px = size / mpp;
    g.fillStyle = '#d9ddd4';
    g.fillRect(0, 0, w, hgt);
    const a = geo.tileAt(z, cx - (w / 2) * mpp, cz - (hgt / 2) * mpp), b = geo.tileAt(z, cx + (w / 2) * mpp, cz + (hgt / 2) * mpp);
    g.imageSmoothingEnabled = true;
    for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) {
      const o = geo.tileOrigin(z, x, y), i = this.tile(z, x, y);
      if (i) { g.drawImage(i, (o.x - cx) / mpp + w / 2, (o.z - cz) / mpp + hgt / 2, px + 0.6, px + 0.6); continue; }
      if (!this.url) for (let up = 1; up < 5; up++) {
        const q = drawn(z - up, x >> up, y >> up), f = 512 / 2 ** up;
        if (q) { g.drawImage(q, (x & (2 ** up - 1)) * f, (y & (2 ** up - 1)) * f, f, f, (o.x - cx) / mpp + w / 2, (o.z - cz) / mpp + hgt / 2, px + 0.6, px + 0.6); break; }
      }
    }
    const X = (x: number) => (x - cx) / mpp + w / 2, Y = (zz: number) => (zz - cz) / mpp + hgt / 2;
    g.lineJoin = g.lineCap = 'round';
    if (!this.url) this.write(g, w, hgt, cx, cz, mpp, X, Y, scale);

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
    // pieces of one colour go in one stroke, and none that lie outside: after a long flight there are thousands
    let color = '';
    for (let i = step; i < t.length; i += step) {
      const ax = X(t[i - step].x), ay = Y(t[i - step].z), bx = X(t[i].x), by = Y(t[i].z), c = climbColor(t[i].climb);
      const out = (ax < 0 && bx < 0) || (ay < 0 && by < 0) || (ax > w && bx > w) || (ay > hgt && by > hgt);
      if (color && (out || c !== color)) { g.stroke(); color = ''; }
      if (out) continue;
      if (!color) { g.strokeStyle = color = c; g.beginPath(); g.moveTo(ax, ay); }
      g.lineTo(bx, by);
    }
    if (color) g.stroke();
    if (m.launch) this.dot(g, X(m.launch.x), Y(m.launch.z), 4 * scale, '#fff', '#000');
    if (m.target) {
      const x = X(m.target.x), y = Y(m.target.z);
      for (const [r, c] of [[9, '#fff'], [6.5, '#d52b1e'], [3, '#fff']] as const) { g.beginPath(); g.arc(x, y, r * scale, 0, 7); g.fillStyle = c; g.fill(); }
      g.beginPath(); g.arc(x, y, 9 * scale, 0, 7); g.strokeStyle = '#000'; g.lineWidth = scale; g.stroke();
    }
    for (const o of m.peaks ?? []) {
      const x = X(o.x), y = Y(o.z), r = (o.mine ? 8 : 5.5) * scale;
      if (x < -r || y < -r || x > w + r || y > hgt + r) continue;
      g.beginPath(); g.moveTo(x, y - r); g.lineTo(x + r * 0.95, y + r * 0.7); g.lineTo(x - r * 0.95, y + r * 0.7); g.closePath();
      g.lineJoin = 'round'; g.lineWidth = 2 * scale; g.strokeStyle = '#000'; g.stroke(); g.fillStyle = o.mine ? '#f5c400' : '#fff'; g.fill();
    }
    for (const o of m.others ?? []) this.dot(g, X(o.x), Y(o.z), 3 * scale, '#1b5fa8', '#fff');

    for (const f of m.friends ?? []) {
      const x = X(f.x), y = Y(f.z);
      if (x < -20 || y < -20 || x > w + 20 || y > hgt + 20) continue;
      this.wing(g, x, y, f.course, scale * 0.8, f.color);
      this.text(g, f.name, x, y + 14 * scale, scale * 0.9, 'center');
    }
    this.wing(g, X(m.x), Y(m.z), m.course, scale, '#f5c400');
  }

  /** A glider: a small canopy seen from above. */
  private wing(g: CanvasRenderingContext2D, x: number, y: number, course: number, scale: number, color: string) {
    g.save();
    g.translate(x, y);
    g.rotate(course);
    g.scale(scale, scale);
    g.beginPath();
    g.moveTo(-11, 4); g.quadraticCurveTo(0, -9, 11, 4); g.quadraticCurveTo(0, -1, -11, 4); g.closePath();
    g.fillStyle = color; g.strokeStyle = '#000'; g.lineWidth = 1.6; g.fill(); g.stroke();
    g.beginPath(); g.moveTo(0, -6); g.lineTo(0, -15); g.stroke();
    g.restore();
  }

  /** Names of peaks and places, on maps drawn here. */
  private write(g: CanvasRenderingContext2D, w: number, hgt: number, cx: number, cz: number, mpp: number, X: (x: number) => number, Y: (z: number) => number, s: number) {
    const { geo } = this, z = clamp(Math.floor(Math.log2(geo.tileSize(0) / 512 / mpp)), 7, 12), a = geo.tileAt(z, cx - (w / 2) * mpp, cz - (hgt / 2) * mpp), b = geo.tileAt(z, cx + (w / 2) * mpp, cz + (hgt / 2) * mpp), all: Name[] = [];
    for (let y = Math.floor(a.y); y <= Math.floor(b.y); y++) for (let x = Math.floor(a.x); x <= Math.floor(b.x); x++) {
      const k = `${z}/${x}/${y}`, have = this.labels.get(k);
      if (have) all.push(...have);
      else if (have === undefined) { this.labels.set(k, null); names(z, x, y).then((l) => this.labels.set(k, l.sort((p, q) => rank(p) - rank(q))), () => this.labels.delete(k)); }
    }
    const boxes: number[][] = [];
    for (const n of all.sort((p, q) => rank(p) - rank(q))) {
      const p = geo.toLocal(n), x = X(p.x), y = Y(p.z), peak = n.kind === 'peak', t = peak && n.ele ? `${n.name} ${Math.round(n.ele)}` : n.name, half = t.length * 3.4 * s;
      if (x < half || y < 12 * s || x > w - half || y > hgt - 12 * s || (!peak && !/city|town|village|hamlet|suburb/.test(n.cls))) continue;
      const q = [x - half - 6, y - 15 * s, x + half + 6, y + 9 * s];
      if (boxes.some((o) => q[0] < o[2] && q[2] > o[0] && q[1] < o[3] && q[3] > o[1])) continue;
      boxes.push(q);
      if (boxes.length > 26) break;
      if (peak) { g.beginPath(); g.moveTo(x, y - 12 * s); g.lineTo(x + 4 * s, y - 5.5 * s); g.lineTo(x - 4 * s, y - 5.5 * s); g.closePath(); g.fillStyle = '#5b3a1c'; g.fill(); }
      this.text(g, t, x, y + (peak ? 2 * s : 0), s * (peak || n.cls === 'hamlet' ? 0.85 : 1), 'center');
    }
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
