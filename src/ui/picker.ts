/** A map of the world to choose one's own launch on. */
import { clamp } from '../core/math';
import { metres, names, scout, type Name, type Scout } from '../game/anywhere';
import { SITES, type Site } from '../game/sites';
import type { Units } from '../game/store';
import { EARTH, mercX, mercY, type LatLon } from '../world/geo';
import { IMAGERY, MAPS, fill } from '../world/sources';
import { drawn, quit, topo } from './topo';
import { ICON, alone, compass, h, svg } from './dom';

const SWISS = MAPS.swisstopo!.url;
/** Around Switzerland, in Mercator metres: there the national map lies on top. */
const CH = [mercX(5.95), mercY(47.82), mercX(10.5), mercY(45.8)];
/** Well inside Switzerland, where the national map covers what is below. */
const inSwiss = (x: number, y: number) => x > mercX(6.9) && x < mercX(9.2) && y > mercY(47.45) && y < mercY(46.35);
const latOf = (my: number) => (Math.atan(Math.sinh(2 * Math.PI * (0.5 - my / EARTH))) * 180) / Math.PI;
const lonOf = (mx: number) => (mx / EARTH - 0.5) * 360;

const TAP = matchMedia('(pointer: coarse)').matches ? 'tap' : 'click';

interface Place { name: string; latitude: number; longitude: number; country?: string; admin1?: string; elevation?: number }

export class Picker {
  readonly root: HTMLElement;
  private readonly cv = h('canvas', { class: 'world', tabindex: '0', 'aria-label': 'Map of the world. Choose a mountainside to launch from it. The arrow keys move the map, plus and minus zoom, Enter chooses the middle.' });
  private readonly info = h('div', { class: 'info', 'aria-live': 'polite' });
  private readonly found = h('ul', { class: 'found' });
  private readonly field: HTMLInputElement;
  /** Middle of the map in Mercator metres, and metres per CSS pixel. */
  private x: number;
  private y: number;
  private m: number;
  private readonly cache = new Map<string, HTMLImageElement>();
  private readonly texts = new Map<string, Name[] | null>();
  private point: LatLon | null = null;
  private result: Scout | null = null;
  private asked = 0;
  private dirty = true;
  /** The map is moved with the keys, and Enter chooses its middle: mark it. */
  private cross = false;
  private raf = 0;
  private readonly release: () => void;
  private readonly fingers = new Map<number, { x: number; y: number }>();
  private moved = 0;

  constructor(parent: HTMLElement, private readonly units: Units, from: LatLon, private readonly choose: (s: Site) => void) {
    this.x = mercX(from.lon); this.y = mercY(from.lat); this.m = 90;
    this.field = h('input', { type: 'search', placeholder: 'Mountain, village or coordinates', 'aria-label': 'Search', enterkeyhint: 'search', autocomplete: 'off', autocorrect: 'off', spellcheck: 'false' });
    const form = h('form', { class: 'search', onsubmit: (e: Event) => { e.preventDefault(); void this.search(this.field.value.trim()); } }, this.field, h('button', { class: 'plain', type: 'submit' }, 'Search'), this.found);
    const zoom = (k: number) => () => { this.zoom(k, innerWidth / 2, innerHeight / 2); };
    this.root = h('div', { class: 'picker', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Choose your own launch' }, this.cv,
      h('div', { class: 'bar' }, h('button', { class: 'tool', 'aria-label': 'Back', onclick: () => this.close() }, svg(ICON.back)), form),
      h('div', { class: 'zoom' }, h('button', { class: 'tool', 'aria-label': 'Closer', onclick: zoom(0.5) }, '+'), h('button', { class: 'tool', 'aria-label': 'Further away', onclick: zoom(2) }, '−')),
      this.info, h('p', { class: 'src' }, 'Map: EOX Sentinel-2 cloudless, swisstopo, Mapterhorn, OpenStreetMap contributors'));
    this.tell();
    parent.append(this.root);
    this.release = alone(this.root);
    if (TAP === 'click') this.field.focus(); // on a phone the keyboard would cover the map
    this.wire();
    const loop = () => { this.raf = requestAnimationFrame(loop); if (this.dirty) { this.dirty = false; this.draw(); } };
    loop();
    addEventListener('resize', this.touch);
    addEventListener('keydown', this.key, true);
  }

  private readonly touch = () => { this.dirty = true; };
  private readonly key = (e: KeyboardEvent) => {
    if (e.key === 'Escape') { e.stopPropagation(); if (this.found.childElementCount) this.found.replaceChildren(); else this.close(); return; }
    const hits = [...this.found.querySelectorAll('button')], at = hits.indexOf(document.activeElement as HTMLButtonElement);
    if (hits.length && (at >= 0 || e.target === this.field) && /^Arrow(Up|Down)$/.test(e.key)) { // through what the search has found
      (hits[at + (e.key === 'ArrowDown' ? 1 : -1)] ?? this.field).focus();
      e.preventDefault(); e.stopPropagation();
      return;
    }
    if (e.target instanceof HTMLInputElement) { e.stopPropagation(); return; }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (d) { this.x += d[0] * 90 * this.m; this.y += d[1] * 90 * this.m; this.cross = this.dirty = true; }
    else if (e.key === '+') this.zoom(0.5, innerWidth / 2, innerHeight / 2);
    else if (e.key === '-') this.zoom(2, innerWidth / 2, innerHeight / 2);
    else if (e.key === 'Enter' && e.target === this.cv) void this.pick({ lat: latOf(this.y), lon: lonOf(this.x) });
    else if (e.key !== 'Tab' && e.key !== 'Enter' && e.key !== ' ') return;
    e.stopPropagation();
  };

  close() {
    cancelAnimationFrame(this.raf);
    removeEventListener('resize', this.touch);
    removeEventListener('keydown', this.key, true);
    quit(this.touch);
    this.asked++;
    this.release();
    this.root.remove();
  }

  // ------------------------------------------------------------------ moving about

  private zoom(k: number, sx: number, sy: number) {
    const m = clamp(this.m * k, 2.2, 40000), dx = sx - innerWidth / 2, dy = sy - innerHeight / 2;
    this.x += dx * (this.m - m); this.y += dy * (this.m - m);
    this.m = m;
    this.y = clamp(this.y, 0, EARTH);
    this.dirty = true;
  }

  private wire() {
    const c = this.cv, f = this.fingers;
    c.addEventListener('pointerdown', (e) => { c.setPointerCapture(e.pointerId); this.found.replaceChildren(); this.cross = false; if (!f.size) this.moved = 0; f.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
    c.addEventListener('pointermove', (e) => {
      const p = f.get(e.pointerId);
      if (!p) return;
      const others = [...f.entries()].filter(([id]) => id !== e.pointerId).map(([, q]) => q), dx = e.clientX - p.x, dy = e.clientY - p.y;
      this.moved += Math.abs(dx) + Math.abs(dy);
      if (others.length) {
        const o = others[0], a = Math.hypot(p.x - o.x, p.y - o.y), b = Math.hypot(e.clientX - o.x, e.clientY - o.y);
        if (a > 8 && b > 8) this.zoom(a / b, (e.clientX + o.x) / 2, (e.clientY + o.y) / 2);
        this.x -= (dx / 2) * this.m; this.y -= (dy / 2) * this.m;
        this.moved += 99;
      } else if (this.moved > 5) { this.x -= dx * this.m; this.y -= dy * this.m; }
      p.x = e.clientX; p.y = e.clientY;
      this.dirty = true;
    });
    const up = (e: PointerEvent) => {
      const was = f.delete(e.pointerId);
      if (!was || e.type === 'pointercancel' || f.size || this.moved > 5) return;
      void this.pick({ lat: latOf(this.y + (e.clientY - innerHeight / 2) * this.m), lon: lonOf(this.x + (e.clientX - innerWidth / 2) * this.m) });
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(2 ** clamp(e.deltaY * (e.deltaMode ? 0.05 : 0.0022), -1, 1), e.clientX, e.clientY); }, { passive: false });
  }

  // ------------------------------------------------------------------ choosing

  private tell(...c: (Node | string)[]) {
    this.info.replaceChildren(...(c.length ? c : [h('p', {}, h('b', {}, 'Your own launch. '), `Find a mountain and ${TAP} the slope you want to take off from.`)]));
  }

  private async pick(p: LatLon) {
    const turn = ++this.asked;
    if (this.m > 260) { // too far out to mean a slope
      this.x = mercX(p.lon); this.y = mercY(p.lat); this.m = Math.max(24, this.m / 8);
      this.dirty = true;
      return;
    }
    this.point = p;
    this.result = null;
    this.dirty = true;
    this.tell(h('p', {}, 'Looking at the slope and for a field to land on'));
    let r: Scout;
    try { r = await scout(p); } catch { r = { ok: false, why: 'The elevation data does not load. Check the connection and try again.' }; }
    if (turn !== this.asked) return;
    this.result = r;
    this.dirty = true;
    if (!r.ok) { this.tell(h('p', {}, r.why)); return; }
    const { launch: L, landing: T, site: s } = r, u = this.units;
    this.tell(
      h('h2', {}, s.name), s.place ? h('p', {}, s.place) : '',
      h('p', {}, `Launch at ${u.altText(L.altitude)}, facing ${compass(L.heading)}, ${Math.round(L.slope)}° steep${L.moved > 60 ? `, ${u.dist(L.moved)} from there` : ''}. Landing ${u.dist(T.distance)} away and ${u.altText(L.altitude - T.altitude)} lower.`),
      s.imagery === 'sentinel' ? h('p', { class: 'note' }, 'Only satellite pictures exist here: the ground looks coarse from close by.') : '',
      h('button', { class: 'go', onclick: () => { this.close(); this.choose(s); } }, 'Fly here'));
    if (document.activeElement === this.cv) this.info.querySelector<HTMLElement>('.go')!.focus({ preventScroll: true });
    // show both ends
    const lx = mercX(L.lon), ly = mercY(L.lat), tx = mercX(T.lon), ty = mercY(T.lat), room = Math.min(innerWidth - 60, 620), need = Math.max(Math.abs(lx - tx) / room, Math.abs(ly - ty) / Math.max(220, innerHeight - 380));
    if (need > this.m || Math.abs(tx - this.x) > innerWidth * 0.42 * this.m || Math.abs(ty - this.y) > innerHeight * 0.34 * this.m) { this.m = Math.max(this.m, need * 1.15); this.x = (lx + tx) / 2; this.y = (ly + ty) / 2 + (innerHeight < 700 ? 90 * this.m : 0); }
  }

  /** Coordinates, a known site, or a name for the search service. */
  private async search(q: string) {
    if (!q) return;
    if (TAP === 'tap') this.field.blur();
    const go = (p: LatLon, m = 28) => { this.cv.focus({ preventScroll: true }); this.x = mercX(p.lon); this.y = mercY(p.lat); this.m = m; this.found.replaceChildren(); this.dirty = true; };
    const c = /^\s*(-?\d{1,2}(?:[.,]\d+)?)°?\s*([NS])?\s*[,;\s]\s*(-?\d{1,3}(?:[.,]\d+)?)°?\s*([EWO])?\s*$/i.exec(q);
    if (c) {
      const lat = Number(c[1].replace(',', '.')) * (/s/i.test(c[2] ?? '') ? -1 : 1), lon = Number(c[3].replace(',', '.')) * (/w/i.test(c[4] ?? '') ? -1 : 1);
      if (Math.abs(lat) < 84 && Math.abs(lon) <= 180) { go({ lat, lon }, 12); void this.pick({ lat, lon }); return; }
    }
    const row = (name: string, sub: string, p: LatLon) => h('li', {}, h('button', { type: 'button', onclick: () => go(p) }, h('b', {}, name), h('span', {}, sub)));
    const like = q.toLowerCase(), peaks = SITES.flatMap((s) => [...s.peaks.map((k) => ({ name: k.name, sub: `${this.units.altText(k.ele)}, ${s.country}`, lat: k.lat, lon: k.lon })), { name: s.name, sub: `${s.place}, ${s.country}`, lat: s.launch.lat, lon: s.launch.lon }]).filter((k) => k.name.toLowerCase().includes(like)).slice(0, 4);
    const own = peaks.map((k) => row(k.name, k.sub, k));
    this.found.replaceChildren(...own, h('li', { class: 'wait' }, 'Searching'));
    try {
      const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=8&language=en&format=json`);
      if (!r.ok) throw new Error(String(r.status));
      const l = ((await r.json()) as { results?: Place[] }).results ?? [];
      const rows = l.map((p) => row(p.name, [p.elevation ? this.units.altText(p.elevation) : '', p.admin1, p.country].filter(Boolean).join(', '), { lat: p.latitude, lon: p.longitude }));
      this.found.replaceChildren(...own, ...rows, ...(own.length + rows.length ? [] : [h('li', { class: 'wait' }, 'Nothing found. Move the map there by hand.')]));
    } catch {
      this.found.replaceChildren(...own, h('li', { class: 'wait' }, own.length ? 'The search service does not answer.' : 'The search service does not answer. Move the map there by hand, or type coordinates.'));
    }
  }

  // ------------------------------------------------------------------ drawing

  private tile(url: string, z: number, x: number, y: number) {
    const k = `${url.length}/${z}/${x}/${y}`;
    let i = this.cache.get(k);
    if (!i) {
      if (this.cache.size > 420) this.cache.delete(this.cache.keys().next().value!);
      i = new Image();
      i.decoding = 'async';
      i.onload = this.touch;
      i.src = fill(url, z, x, y);
      this.cache.set(k, i);
    }
    return i.complete && i.naturalWidth ? i : null;
  }

  private layer(g: CanvasRenderingContext2D, url: string, maxZ: number, minZ: number, box?: number[]) {
    const W = innerWidth, H = innerHeight, z = clamp(Math.round(Math.log2(EARTH / 256 / this.m) + 0.15), minZ, maxZ), s = EARTH / 2 ** z, n = 2 ** z;
    const x0 = this.x - (W / 2) * this.m, y0 = this.y - (H / 2) * this.m;
    for (let y = Math.floor(y0 / s); y * s < y0 + H * this.m; y++) for (let x = Math.floor(x0 / s); x * s < x0 + W * this.m; x++) {
      if (y < 0 || y >= n) continue;
      const wx = ((x % n) + n) % n;
      if (box && ((wx + 1) * s < box[0] || wx * s > box[2] || (y + 1) * s < box[1] || y * s > box[3])) continue;
      const px = (x * s - x0) / this.m, py = (y * s - y0) / this.m, w = s / this.m, i = this.tile(url, z, wx, y);
      if (i) { g.drawImage(i, px, py, w + 0.6, w + 0.6); continue; }
      // the next picture up, until the right one is here
      for (let up = 1; up < 5 && z - up >= minZ; up++) {
        const q = this.cache.get(`${url.length}/${z - up}/${wx >> up}/${y >> up}`);
        if (!q?.complete || !q.naturalWidth) continue;
        const f = q.naturalWidth / 2 ** up;
        g.drawImage(q, (wx & (2 ** up - 1)) * f, (y & (2 ** up - 1)) * f, f, f, px, py, w + 0.6, w + 0.6);
        break;
      }
    }
  }

  /** The map drawn here, over the satellite picture. */
  private contours(g: CanvasRenderingContext2D) {
    const W = innerWidth, H = innerHeight, z = clamp(Math.round(Math.log2(EARTH / 512 / this.m) + 0.2), 10, 15), s = EARTH / 2 ** z, n = 2 ** z, x0 = this.x - (W / 2) * this.m, y0 = this.y - (H / 2) * this.m;
    for (let y = Math.floor(y0 / s); y * s < y0 + H * this.m; y++) for (let x = Math.floor(x0 / s); x * s < x0 + W * this.m; x++) {
      if (y < 0 || y >= n) continue;
      const wx = ((x % n) + n) % n, px = (x * s - x0) / this.m, py = (y * s - y0) / this.m, w = s / this.m;
      if (wx * s > CH[0] && (wx + 1) * s < CH[2] && y * s > CH[1] && (y + 1) * s < CH[3] && inSwiss(wx * s + s / 2, y * s + s / 2)) continue;
      const i = topo(z, wx, y, this.touch);
      if (i) { g.drawImage(i, px, py, w + 0.6, w + 0.6); continue; }
      for (let up = 1; up < 5; up++) { const q = drawn(z - up, wx >> up, y >> up), f = 512 / 2 ** up; if (q) { g.drawImage(q, (wx & (2 ** up - 1)) * f, (y & (2 ** up - 1)) * f, f, f, px, py, w + 0.6, w + 0.6); break; } }
    }
  }

  /** Dark letters on a light map. */
  private light = false;

  private draw() {
    const c = this.cv, W = innerWidth, H = innerHeight, pr = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(W * pr) || c.height !== Math.round(H * pr)) { c.width = Math.round(W * pr); c.height = Math.round(H * pr); }
    const g = c.getContext('2d')!;
    g.setTransform(pr, 0, 0, pr, 0, 0);
    g.fillStyle = '#0d1f33'; g.fillRect(0, 0, W, H);
    const map = this.m < 75, mid = this.x > CH[0] && this.x < CH[2] && this.y > CH[1] && this.y < CH[3] && this.m < 700; // close enough for contour lines; on the national map
    this.light = map || mid;
    this.layer(g, IMAGERY.sentinel.url, 13, 0);
    if (map) this.contours(g);
    if (this.m < 700) this.layer(g, SWISS, 16, 8, CH);
    const X = (lon: number) => (mercX(lon) - this.x) / this.m + W / 2, Y = (lat: number) => (mercY(lat) - this.y) / this.m + H / 2;
    if (!mid) this.labels(g, X, Y);
    const dot = (x: number, y: number, r: number, f: string, s: string) => { g.beginPath(); g.arc(x, y, r, 0, 7); g.fillStyle = f; g.fill(); g.lineWidth = 2; g.strokeStyle = s; g.stroke(); };
    for (const s of SITES) { const x = X(s.launch.lon), y = Y(s.launch.lat); if (x > -20 && y > -20 && x < W + 20 && y < H + 20) { dot(x, y, 5, '#f5c400', '#000'); if (this.m < 1500) this.text(g, s.name, x + 9, y, 13, 'left'); } }
    const r = this.result;
    if (r?.ok) {
      const { launch: L, landing: T } = r, a = [X(L.lon), Y(L.lat)], b = [X(T.lon), Y(T.lat)], hd = (L.heading * Math.PI) / 180;
      g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.setLineDash([7, 6]); g.lineWidth = 4; g.strokeStyle = '#fff'; g.stroke(); g.lineWidth = 2; g.strokeStyle = '#d52b1e'; g.stroke(); g.setLineDash([]);
      for (const [q, f] of [[10, '#fff'], [7, '#d52b1e'], [3.2, '#fff']] as const) { g.beginPath(); g.arc(b[0], b[1], q, 0, 7); g.fillStyle = f; g.fill(); }
      g.save(); g.translate(a[0], a[1]); g.rotate(hd);
      g.beginPath(); g.moveTo(0, -30); g.lineTo(8, -14); g.lineTo(-8, -14); g.closePath(); g.fillStyle = '#f5c400'; g.fill(); g.lineWidth = 1.6; g.strokeStyle = '#000'; g.stroke();
      g.restore();
      dot(a[0], a[1], 8, '#f5c400', '#000');
    } else if (this.point) dot(X(this.point.lon), Y(this.point.lat), 7, '#fff', '#000');
    if (this.cross) for (const [w, col] of [[5, '#fff'], [2, '#000']] as const) { g.beginPath(); g.moveTo(W / 2 - 14, H / 2); g.lineTo(W / 2 + 14, H / 2); g.moveTo(W / 2, H / 2 - 14); g.lineTo(W / 2, H / 2 + 14); g.lineWidth = w; g.strokeStyle = col; g.stroke(); }
  }

  /** Names over the satellite picture. */
  private labels(g: CanvasRenderingContext2D, X: (lon: number) => number, Y: (lat: number) => number) {
    const W = innerWidth, H = innerHeight, z = clamp(Math.floor(Math.log2(EARTH / 512 / this.m)), 0, 13), s = EARTH / 2 ** z, n = 2 ** z, all: Name[] = [];
    const x0 = Math.floor((this.x - (W / 2) * this.m) / s), x1 = Math.floor((this.x + (W / 2) * this.m) / s), y0 = Math.max(0, Math.floor((this.y - (H / 2) * this.m) / s)), y1 = Math.min(n - 1, Math.floor((this.y + (H / 2) * this.m) / s));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const wx = ((x % n) + n) % n, k = `${z}/${wx}/${y}`, have = this.texts.get(k);
      if (have) all.push(...have);
      else if (have === undefined) { this.texts.set(k, null); names(z, wx, y).then((l) => { this.texts.set(k, l); this.dirty = true; }, () => this.texts.delete(k)); }
    }
    const order: Record<string, number> = { continent: 0, country: 1, state: 4, city: 2, town: 3, village: 5 };
    const list = all.filter((q) => q.kind === 'peak' ? z >= 9 : q.cls in order && (q.cls !== 'state' || z < 6)).map((q) => ({ q, v: q.kind === 'peak' ? 3.4 - q.ele / 3000 : order[q.cls] + q.rank / 30 })).sort((a, b) => a.v - b.v);
    const boxes: number[][] = [];
    let left = 60;
    for (const { q } of list) {
      if (!left) break;
      const x = X(q.lon), y = Y(q.lat), size = q.cls === 'country' ? 15 : q.cls === 'city' ? 14 : 12.5;
      if (x < 0 || y < 0 || x > W || y > H) continue;
      const t = q.kind === 'peak' && q.ele ? `${q.name} ${this.units.alt(q.ele)}` : q.name, w = t.length * size * 0.56, b = [x - w / 2 - 6, y - 11, x + w / 2 + 6, y + 12];
      if (boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1])) continue;
      boxes.push(b);
      left--;
      if (q.kind === 'peak') { g.beginPath(); g.moveTo(x, y - 13); g.lineTo(x + 4.5, y - 6); g.lineTo(x - 4.5, y - 6); g.closePath(); g.fillStyle = this.light ? '#5b3a1c' : '#fff'; g.fill(); }
      this.text(g, t, x, y + (q.kind === 'peak' ? 3 : 0), size, 'center');
    }
  }

  private text(g: CanvasRenderingContext2D, t: string, x: number, y: number, size: number, al: CanvasTextAlign) {
    g.font = `700 ${size}px "Istok Web", sans-serif`;
    g.textAlign = al; g.textBaseline = 'middle'; g.lineJoin = 'round';
    g.lineWidth = 3; g.strokeStyle = this.light ? 'rgba(255,255,255,.85)' : 'rgba(6,18,32,.72)'; g.strokeText(t, x, y);
    g.fillStyle = this.light ? '#111' : '#fff'; g.fillText(t, x, y);
  }

  /** For tests: where things stand. */
  get state() {
    const r = this.result;
    return { point: this.point, ok: r?.ok, why: r && !r.ok ? r.why : undefined, launch: r?.ok ? r.launch : undefined, landing: r?.ok ? r.landing : undefined, site: r?.ok ? r.site : undefined, away: r?.ok && this.point ? metres(this.point, r.launch) : undefined };
  }
}
