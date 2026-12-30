/** Names of peaks, villages and turnpoints drawn over the view, hidden when terrain is in the way. */
import * as THREE from 'three';
import { clamp01, damp } from '../core/math';
import type { Units } from '../game/store';
import type { World } from '../game/world';

interface Item {
  name: string;
  ele: number;
  x: number;
  y: number;
  z: number;
  weight: number;
  peak: boolean;
  alpha: number;
  /** Not hidden by the terrain, and not in the way of a more important name. */
  seen: boolean;
  on: boolean;
  /** Pixels between its place and the name. */
  lift: number;
  /** Second line, instead of the height. */
  sub?: string;
  check: number;
  mine?: boolean;
  text?: { key: string; img: HTMLCanvasElement; w: number; scale: number };
}

/** A friend in the air. */
export interface Person {
  id: string;
  name: string;
  /** Second line: how far, how fast up. */
  text: string;
  x: number;
  y: number;
  z: number;
}

export class Labels {
  readonly canvas = document.createElement('canvas');
  private readonly g = this.canvas.getContext('2d')!;
  private items: Item[] = [];
  private known = 0;
  private world: World | null = null;
  enabled = true;
  /** Is this mountain in the player's collection? */
  owned: (name: string, x: number, z: number) => boolean = () => false;
  private readonly v = new THREE.Vector3();
  /** Friends have their names over their gliders, whether or not the landscape shows its own. */
  people: Person[] = [];
  private readonly folk = new Map<string, Item>();

  constructor(parent: HTMLElement, private readonly units: Units) {
    this.canvas.className = 'labels';
    parent.append(this.canvas);
  }

  attach(world: World | null) {
    this.world = world;
    this.items = [];
    this.known = 0;
    if (!world) return;
    for (const p of world.site.peaks) {
      const l = world.geo.toLocal(p);
      this.add(p.name, p.ele, l.x, l.z, true, 5);
    }
  }

  private add(name: string, ele: number, x: number, z: number, peak: boolean, weight: number) {
    if (this.items.some((i) => i.peak === peak && (i.name === name || Math.hypot(i.x - x, i.z - z) < (peak ? 700 : 400)))) return;
    this.items.push({ name, ele: peak ? ele : 0, x, y: ele, z, weight, peak, alpha: 0, seen: false, on: false, lift: 0, check: Math.random() * 0.5 });
  }

  /**
   * @param W size of the picture on the page
   * @param clear world position and radius in metres that names must not cover (the glider)
   * @param covered parts of the window where names must not go: left, top, right, bottom
   * @param left pixels at the left edge that are covered by panels, `right` likewise
   */
  update(dt: number, cam: THREE.PerspectiveCamera, W: number, H: number, clear?: { x: number; y: number; z: number; r: number }, left = 0, right = 0, covered: [number, number, number, number][] = []) {
    const { canvas: c, g, world } = this;
    // An empty sheet over the whole picture would cost time all the same.
    if (!world || (!this.enabled && !this.people.length) || left >= W) { if (!c.hidden) c.hidden = true; return; }
    if (c.hidden) c.hidden = false;
    const pr = Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(W * pr) || c.height !== Math.round(H * pr)) { c.width = Math.round(W * pr); c.height = Math.round(H * pr); }
    g.setTransform(pr, 0, 0, pr, 0, 0);
    g.clearRect(0, 0, W, H);
    const src = world.scenery.labels;
    for (; this.known < src.length; this.known++) {
      const l = src[this.known];
      if (l.kind === 'peak') { if (l.ele > 900 && l.rank <= 4) this.add(l.name, l.ele, l.x, l.z, true, 3 - l.rank * 0.4); }
      else if (l.kind === 'place' && /city|town|village/.test(l.cls)) this.add(l.name, 0, l.x, l.z, false, l.cls === 'city' ? 4 : l.cls === 'town' ? 3 : 1);
    }
    const p = cam.position;
    const shown: { i: Item; sx: number; sy: number; d: number; score: number }[] = [];
    for (const i of this.enabled ? this.items : []) {
      const d = Math.hypot(i.x - p.x, i.z - p.z);
      const far = i.peak ? 60000 : 9000 * (0.6 + i.weight * 0.35);
      if (!i.peak && !i.y) { i.y = world.heightAt(i.x, i.z) + 25; if (i.y < 26) i.y = 0; }
      this.v.set(i.x, i.y - (d * d) / 14866000, i.z);
      const depth = this.v.applyMatrix4(cam.matrixWorldInverse).z;
      if (depth > -300 || d > far) { i.alpha = 0; i.on = false; continue; }
      this.v.applyMatrix4(cam.projectionMatrix);
      const sx = (this.v.x * 0.5 + 0.5) * W, sy = (-this.v.y * 0.5 + 0.5) * H;
      if (sx < -40 || sx > W + 40 || sy < 30 || sy > H - 10) { i.alpha = 0; i.on = false; continue; }
      i.check -= dt;
      if (i.check <= 0) { if (i.peak && !i.mine && this.owned(i.name, i.x, i.z)) { i.mine = true; i.text = undefined; } i.check = 0.45; i.seen = this.visible(i, p, d, world); }
      // what is on show has the first claim to its place, or two names would keep changing over
      if (i.seen || i.alpha > 0.03) shown.push({ i, sx, sy, d, score: i.weight * 9000 + (i.peak ? i.y * 3 : 0) - d * 0.4 + (i.on ? 6000 : 0) });
    }
    shown.sort((a, b) => b.score - a.score);
    const boxes: [number, number, number, number][] = covered.slice();
    if (clear) {
      this.v.set(clear.x, clear.y, clear.z);
      const depth = -this.v.applyMatrix4(cam.matrixWorldInverse).z;
      if (depth > 1) {
        this.v.applyMatrix4(cam.projectionMatrix);
        const r = (clear.r / depth) * cam.projectionMatrix.elements[5] * 0.5 * H, x = (this.v.x * 0.5 + 0.5) * W, y = (-this.v.y * 0.5 + 0.5) * H;
        boxes.push([x - r, y - r, x + r, y + r]);
      }
    }
    const small = W < 700 || H < 420, size = small ? 11 : 13, max = small ? 9 : 16;
    let n = 0;
    if (this.people.length) this.friends(dt, cam, W, H, size, boxes, world);
    for (const { i, sx, sy, d } of shown) {
      const t = this.text(i, size), w = t.w, hh = i.ele ? size * 2.4 : size * 1.4, usual = i.peak ? 26 : 16;
      let lift = usual;
      // Under the instrument at the top the name moves closer to its peak, if there is room.
      for (const q of covered) if (q[1] < H * 0.3 && sx - w / 2 < q[2] && sx + w / 2 > q[0] && sy - lift - hh < q[3] + 2 && sy - 6 > q[3] + 2 + hh) lift = Math.min(lift, sy - q[3] - 3 - hh);
      i.lift = i.alpha > 0.03 ? damp(i.lift, lift, 8, dt) : lift;
      const y = sy - i.lift, gap = i.on ? 0 : 7; // a newcomer needs a little more room
      const b: [number, number, number, number] = [sx - w / 2, y - hh, sx + w / 2, y + 4];
      i.on = i.seen && n < max && b[1] >= 4 && !(left && b[0] < left + 6 + gap) && !(right && b[2] > W - right - 6 - gap) && !boxes.some((q) => b[0] - gap < q[2] && b[2] + gap > q[0] && b[1] - gap < q[3] && b[3] + gap > q[1]);
      if (i.on) { boxes.push(b); n++; }
      i.alpha = damp(i.alpha, i.on ? 1 : 0, i.on ? 5 : 10, dt);
      if (i.alpha < 0.03) continue;
      g.globalAlpha = i.alpha * clamp01(1.25 - d / (i.peak ? 60000 : 16000)) * clamp01((sy - 30) / 25);
      g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(sx, y + 4); g.lineTo(sx, sy - 2); g.stroke();
      g.drawImage(t.img, sx - t.img.width / t.scale / 2, y + 6 - t.img.height / t.scale, t.img.width / t.scale, t.img.height / t.scale);
    }
    g.globalAlpha = 1;
  }

  /** Names of friends come before those of mountains, and are pale while something stands in between. */
  private friends(dt: number, cam: THREE.PerspectiveCamera, W: number, H: number, size: number, boxes: [number, number, number, number][], world: World) {
    const { g, folk: all } = this, p = cam.position;
    for (const q of this.people) {
      let i = all.get(q.id);
      if (!i) all.set(q.id, (i = { name: q.name, ele: 0, x: 0, y: 0, z: 0, weight: 9, peak: false, alpha: 0, seen: true, on: true, lift: 0, check: 0 }));
      i.name = q.name; i.x = q.x; i.y = q.y; i.z = q.z;
      if ((i.check -= dt) <= 0) { i.check = 0.4; i.sub = q.text; i.seen = this.visible(i, p, Math.hypot(q.x - p.x, q.z - p.z), world); }
      const d = Math.hypot(q.x - p.x, q.z - p.z), depth = this.v.set(q.x, q.y - (d * d) / 14866000, q.z).applyMatrix4(cam.matrixWorldInverse).z;
      this.v.applyMatrix4(cam.projectionMatrix);
      const sx = (this.v.x * 0.5 + 0.5) * W, sy = (-this.v.y * 0.5 + 0.5) * H, inside = depth < -2 && sx > -30 && sx < W + 30 && sy > 10 && sy < H + 60;
      i.alpha = damp(i.alpha, inside ? (i.seen ? 1 : 0.45) * (1 - 0.4 * clamp01((d - 1500) / 9000)) : 0, 7, dt);
      if (!inside || i.alpha < 0.03) continue;
      const t = this.text(i, size + 1), w = t.w, hh = (size + 1) * (i.sub ? 2.4 : 1.4), y = Math.max(sy - 13, hh + 4);
      boxes.push([sx - w / 2, y - hh, sx + w / 2, y + 4]);
      g.globalAlpha = i.alpha;
      if (y < sy - 6) { g.strokeStyle = 'rgba(255,255,255,.75)'; g.lineWidth = 1; g.beginPath(); g.moveTo(sx, y + 4); g.lineTo(sx, sy - 2); g.stroke(); }
      g.drawImage(t.img, sx - t.img.width / t.scale / 2, y + 6 - t.img.height / t.scale, t.img.width / t.scale, t.img.height / t.scale);
    }
    if (all.size > this.people.length) for (const id of all.keys()) if (!this.people.some((q) => q.id === id)) all.delete(id);
  }

  /** 0.5 once the typeface is there; asking is slow. */
  private lettered = 0;

  /** Name and height as a small picture, drawn once: writing text is slow. */
  private text(i: Item, size: number) {
    const scale = Math.min(2, devicePixelRatio || 1), sub = i.sub ?? (i.ele ? this.units.altText(i.ele) : ''), key = `${i.name} ${size} ${scale} ${this.lettered ||= document.fonts?.check('700 13px "Istok Web"') ? 0.5 : 0} ${sub}`;
    if (i.text?.key === key) return i.text;
    const img = document.createElement('canvas'), g = img.getContext('2d')!, bold = `700 ${size}px "Istok Web", sans-serif`, thin = `400 ${size - 1}px "Istok Web", sans-serif`;
    g.font = bold;
    g.font = thin;
    const second = sub ? g.measureText(sub).width : 0;
    g.font = bold;
    const w = Math.max(g.measureText(i.name).width, second, 30) + (i.mine ? size * 2 + 12 : 12), h = (sub ? size * 2.4 : size * 1.4) + 6;
    img.width = Math.ceil(w * scale); img.height = Math.ceil(h * scale);
    g.scale(scale, scale);
    g.textAlign = 'center'; g.textBaseline = 'alphabetic'; g.lineJoin = 'round';
    g.lineWidth = 3; g.strokeStyle = 'rgba(8,20,34,.68)'; g.fillStyle = '#fff';
    const base = h - 6, up = sub ? base - size * 1.05 : base;
    g.font = bold; g.strokeText(i.name, w / 2, up); g.fillText(i.name, w / 2, up);
    if (i.mine) { // a small flag beside the name
      const x = w / 2 - g.measureText(i.name).width / 2 - 5; g.beginPath(); g.moveTo(x, up); g.lineTo(x, up - size * 0.95); g.lineTo(x - size * 0.75, up - size * 0.65); g.lineTo(x, up - size * 0.35); g.stroke(); g.fillStyle = '#f5c400'; g.fill(); g.fillStyle = '#fff';
    }
    if (sub) { g.font = thin; g.strokeText(sub, w / 2, base); g.fillText(sub, w / 2, base); }
    return (i.text = { key, img, w, scale });
  }

  /** March from the camera to the label and see whether the ground is in between. */
  private visible(i: Item, p: THREE.Vector3, d: number, world: World) {
    const fog = world.cond.fog;
    if (fog && (i.peak ? i.y : i.y - 25) < fog && p.y > fog - 60) return false;
    if (fog && i.y > fog && p.y < fog - 30) return false;
    const y1 = (i.peak ? Math.min(i.y, world.heightAt(i.x, i.z) + 60) : i.y) + 25;
    for (let k = 1; k < 26; k++) {
      const t = (k / 26) ** 1.4;
      if (d * (1 - t) < (i.peak ? 900 : 200)) break;
      const x = p.x + (i.x - p.x) * t, z = p.z + (i.z - p.z) * t, y = p.y + (y1 - p.y) * t;
      const s = d * t;
      if (world.heightAt(x, z) > y + ((d - s) * s) / 14866000 * -1 + 8) return false;
    }
    return true;
  }
}
