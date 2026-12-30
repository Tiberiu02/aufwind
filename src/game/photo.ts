/** Photo mode: the flight stands still while the camera moves freely, with a lens, light and time of day to play with. */
import * as THREE from 'three';
import { DEG, clamp, damp } from '../core/math';
import { hours } from '../world/season';
import type { Stage } from '../render/stage';
import { clock, h, svg } from '../ui/dom';
import { attribution } from '../world/sources';
import { lens } from './camera';
import type { World } from './world';

const CLOSE = '<path d="M5 5l14 14M19 5L5 19"/>';

export class PhotoMode {
  readonly root: HTMLElement;
  private yaw: number;
  private pitch: number;
  private dist: number;
  private fov: number;
  /** Tilt asked for, and the present one, which begins with that of the flight. */
  private roll = 0;
  private tilt: number;
  /** Where the camera heads to; it follows softly. */
  private readonly want: { yaw: number; pitch: number; dist: number; fov: number };
  private readonly pan = new THREE.Vector3();
  private readonly goal = new THREE.Vector3();
  private readonly keys = new Set<string>();
  private readonly pointers = new Map<number, { x: number; y: number }>();
  private pinch = 0;
  private busy = false;
  private readonly time0: number;
  private readonly status: HTMLElement;
  private readonly panel: HTMLElement;
  private lift = 0;

  constructor(parent: HTMLElement, private readonly stage: Stage, private readonly world: World, private readonly subject: THREE.Vector3, private readonly frame: () => void, private readonly leave: () => void) {
    // The first picture is the one that was there, seen from the pilot's place it is one from behind.
    const cam = stage.camera, back = cam.getWorldDirection(new THREE.Vector3()).negate(), d = new THREE.Vector3().subVectors(cam.position, subject), near = d.length() < 3;
    this.dist = near ? 14 : clamp(d.dot(back), 3, 400);
    this.yaw = Math.atan2(back.x, back.z);
    this.pitch = near ? 0.2 : Math.asin(clamp(back.y, -0.99, 0.99));
    this.fov = near ? lens(58, cam.aspect) : cam.fov;
    this.tilt = near ? 0 : Math.asin(clamp(new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion).y, -0.5, 0.5));
    if (!near) this.pan.copy(d).addScaledVector(back, -this.dist);
    this.goal.copy(this.pan);
    this.want = { yaw: this.yaw, pitch: this.pitch, dist: this.dist, fov: this.fov };
    this.time0 = world.cond.time;

    const slider = (label: string, min: number, max: number, step: number, value: number, text: (v: number) => string, put: (v: number) => void) => {
      const out = h('output', {}, text(value)), i = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': label });
      i.value = String(value);
      i.addEventListener('pointerup', () => i.blur()); // so that the keys move the camera again
      i.addEventListener('input', () => { const v = Number(i.value); out.textContent = text(v); put(v); });
      return h('label', {}, h('span', {}, label), i, out);
    };
    let timer = 0;
    this.status = h('p', { class: 'status', role: 'status' });
    const pad = h('div', { class: 'pad' });
    this.root = h('div', { class: 'photo' }, pad,
      this.panel = h('div', { class: 'panel' },
        slider('Zoom', 8, 95, 1, Math.round(103 - this.fov), (v) => `${Math.round(18 / Math.tan(((103 - v) * DEG) / 2))} mm`, (v) => (this.want.fov = 103 - v)),
        slider('Tilt', -45, 45, 1, 0, (v) => `${v}°`, (v) => (this.roll = v * DEG)),
        slider('Brightness', 0.5, 1.8, 0.02, 1, (v) => `${Math.round(v * 100)} %`, (v) => (stage.sky.gain = v)),
        slider('Time of day', ...hours(world.site.launch.lat, world.cond.dayOfYear), 0.1, this.time0, clock, (v) => { clearTimeout(timer); timer = window.setTimeout(() => world.relight(v), 40); }),
        h('div', { class: 'acts' }, h('button', { class: 'go', onclick: () => void this.save() }, 'Save picture'), h('button', { class: 'plain', onclick: () => this.root.classList.add('bare') }, 'Hide controls'), h('button', { class: 'plain', onclick: () => this.leave() }, 'Back to the flight')),
        this.status),
      h('button', { class: 'tool show', 'aria-label': 'Show the controls', onclick: () => this.root.classList.remove('bare') }, svg('<path d="M4 17h16M4 12h16M4 7h16"/>')),
      h('button', { class: 'tool out', 'aria-label': 'Back to the flight', onclick: () => this.leave() }, svg(CLOSE)));
    parent.append(this.root);
    this.status.textContent = matchMedia('(pointer: coarse)').matches ? 'One finger turns, two fingers move and zoom' : 'Drag to turn, right button or arrow keys to move, wheel to come closer';
    pad.addEventListener('pointerdown', (e) => { pad.setPointerCapture(e.pointerId); this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY }); this.pinch = 0; });
    pad.addEventListener('pointermove', (e) => this.move(e));
    for (const n of ['pointerup', 'pointercancel'] as const) pad.addEventListener(n, (e) => { this.pointers.delete(e.pointerId); this.pinch = 0; });
    pad.addEventListener('contextmenu', (e) => e.preventDefault());
    pad.addEventListener('wheel', (e) => { e.preventDefault(); this.want.dist = clamp(this.want.dist * Math.exp(e.deltaY * 0.0012), 1.2, 1500); }, { passive: false });
    addEventListener('keydown', this.down);
    addEventListener('keyup', this.up);
  }

  private readonly down = (e: KeyboardEvent) => {
    if (e.code === 'KeyH') { this.root.classList.toggle('bare'); return; }
    if (e.code === 'Enter' && !(e.target instanceof HTMLButtonElement)) { void this.save(); return; }
    if (/^(Arrow|Key[WASDQE]|Page)/.test(e.code) && !(e.target instanceof HTMLInputElement)) { this.keys.add(e.code); e.preventDefault(); }
  };
  private readonly up = (e: KeyboardEvent) => { this.keys.delete(e.code); };

  private move(e: PointerEvent) {
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    if (this.pointers.size > 1) {
      const [a, b] = [...this.pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinch > 0) this.want.dist = clamp((this.want.dist * this.pinch) / Math.max(20, d), 1.2, 1500);
      this.pinch = d;
      this.shift(-dx / 2, dy / 2);
    } else if (e.buttons & 2 || e.shiftKey) this.shift(-dx, dy);
    else { const k = 0.0045 * Math.min(1, this.fov / 50); this.want.yaw -= dx * k; this.want.pitch = clamp(this.want.pitch + dy * k, -1.45, 1.5); }
  }

  /** Move sideways and up by pixels of the view. */
  private shift(x: number, y: number) {
    const k = (2 * this.dist * Math.tan((this.fov * DEG) / 2)) / this.stage.height, c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    this.goal.x += c * x * k; this.goal.z -= s * x * k; this.goal.y += y * k;
    this.goal.clampLength(0, 3000);
  }

  /** Place the camera; call after everything else has moved. */
  apply(dt: number) {
    const w = this.want, cam = this.stage.camera, k = this.keys, v = 420 * dt;
    if (k.size) {
      const x = (k.has('ArrowRight') || k.has('KeyD') ? 1 : 0) - (k.has('ArrowLeft') || k.has('KeyA') ? 1 : 0), y = (k.has('KeyE') || k.has('PageUp') ? 1 : 0) - (k.has('KeyQ') || k.has('PageDown') ? 1 : 0), f = (k.has('ArrowUp') || k.has('KeyW') ? 1 : 0) - (k.has('ArrowDown') || k.has('KeyS') ? 1 : 0);
      this.shift(x * v, y * v);
      const m = f * dt * Math.max(4, this.dist * 0.8);
      this.goal.x -= Math.sin(this.yaw) * m; this.goal.z -= Math.cos(this.yaw) * m;
    }
    this.pan.lerp(this.goal, 1 - Math.exp(-12 * dt));
    this.tilt = damp(this.tilt, this.roll, 12, dt);
    this.yaw = damp(this.yaw, w.yaw, 14, dt); this.pitch = damp(this.pitch, w.pitch, 14, dt);
    this.dist = damp(this.dist, w.dist, 12, dt); this.fov = damp(this.fov, w.fov, 12, dt);
    const t = new THREE.Vector3().addVectors(this.subject, this.pan), cp = Math.cos(this.pitch);
    cam.position.set(t.x + Math.sin(this.yaw) * cp * this.dist, t.y + Math.sin(this.pitch) * this.dist, t.z + Math.cos(this.yaw) * cp * this.dist);
    const g = this.world.heightAt(cam.position.x, cam.position.z) + 0.5;
    if (cam.position.y < g) cam.position.y = g;
    cam.up.set(0, 1, 0);
    cam.lookAt(t);
    cam.rotateZ(this.tilt);
    cam.fov = this.fov; cam.near = 0.2;
    // the subject stays in the middle of what the controls leave free
    const cover = this.busy || this.root.classList.contains('bare') ? 0 : this.panel.offsetHeight + 18;
    this.lift = this.busy ? 0 : damp(this.lift, cover > this.stage.height * 0.24 ? cover / 2 : 0, 8, dt);
    if (this.lift > 0.5) cam.setViewOffset(this.stage.width, this.stage.height, 0, this.lift, this.stage.width, this.stage.height); else cam.clearViewOffset();
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  /** Render once more in high resolution and hand the picture over. */
  private async save() {
    if (this.busy) return;
    this.busy = true;
    this.status.textContent = 'Developing the picture';
    const { stage } = this, r = stage.renderer, coarse = matchMedia('(pointer: coarse)').matches, long = Math.min(coarse ? 2560 : 3840, r.capabilities.maxTextureSize);
    const auto = stage.pace.auto;
    stage.pace.auto = false;
    try {
      r.setPixelRatio(long / Math.max(stage.width, stage.height));
      r.setSize(stage.width, stage.height, false);
      // clouds and finer ground settle over a few pictures
      for (let i = 0; i < 26; i++) { this.frame(); await new Promise((f) => setTimeout(f, 12)); }
      this.frame();
      const cv = document.createElement('canvas'), W = (cv.width = r.domElement.width), H = (cv.height = r.domElement.height), c = cv.getContext('2d')!;
      c.drawImage(r.domElement, 0, 0);
      const { site } = this.world, px = Math.round(Math.max(W, H) / 150);
      c.font = `400 ${px}px "Istok Web", sans-serif`;
      c.textAlign = 'right'; c.textBaseline = 'bottom';
      c.shadowColor = 'rgba(0,0,0,.8)'; c.shadowBlur = px / 2;
      c.fillStyle = 'rgba(255,255,255,.92)';
      c.fillText(`${[site.name, site.place].filter(Boolean).join(', ')}. Aufwind. Map data ${attribution(site.imagery)}`, W - px, H - px * 0.7);
      const blob = await new Promise<Blob | null>((f) => cv.toBlob(f, 'image/jpeg', 0.94));
      if (!blob) throw new Error('no picture');
      const name = `aufwind-${site.id.replace(/[^\w.-]+/g, '-')}-${new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[T:]/g, '-')}.jpg`, file = new File([blob], name, { type: 'image/jpeg' });
      if (coarse && navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file] }).catch(() => {}); this.status.textContent = 'Done'; }
      else {
        const a = h('a', { href: URL.createObjectURL(blob), download: name });
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 8000);
        this.status.textContent = `Saved, ${W} × ${H} pixels`;
      }
    } catch {
      this.status.textContent = 'This browser could not make the picture. A smaller window may help.';
    } finally {
      stage.pace.auto = auto;
      stage.resize();
      this.busy = false;
    }
  }

  dispose() {
    removeEventListener('keydown', this.down);
    removeEventListener('keyup', this.up);
    this.root.remove();
    this.stage.camera.clearViewOffset();
    this.stage.sky.gain = 1;
    if (Math.abs(this.world.lightTime - this.time0) > 0.01) this.world.relight(this.time0);
  }
}
