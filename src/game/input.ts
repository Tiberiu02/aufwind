/**
 * Controls. Whatever the device, everything ends up as the four things a paraglider pilot has:
 * left brake, right brake, weight shift and speed bar, plus legs for launching.
 */
import { approach, clamp, clamp01, damp } from '../core/math';
import type { PilotInput } from './session';
import { Centring, easeHands, LEVEL, Steering, type Feel } from './steering';

export interface TouchZone {
  id: number;
  side: 0 | 1;
  x0: number;
  y0: number;
  x: number;
  y: number;
}

export type Action = 'camera' | 'pause' | 'map' | 'restart' | 'recentre' | 'labels' | 'mute' | 'fast' | 'help' | 'ears' | 'photo' | 'smoke';

const KEYMAP: Record<string, Action> = {
  KeyC: 'camera', KeyV: 'recentre', Escape: 'pause', KeyP: 'pause', KeyM: 'map', KeyR: 'restart', KeyL: 'labels', KeyN: 'mute', KeyT: 'fast', KeyH: 'help', KeyB: 'ears', KeyF: 'photo', KeyX: 'smoke',
};

export class Input {
  readonly out: PilotInput = { brakeL: 0, brakeR: 0, shift: 0, bar: 0, launch: false };
  enabled = false;
  /** Assisted steering: brakes stay below the stall and weight shift follows the turn. */
  assist = true;
  tiltOn = false;
  onAction: (a: Action) => void = () => {};
  onLook: (dx: number, dy: number) => void = () => {};
  onZoom: (d: number) => void = () => {};
  readonly touches = new Map<number, TouchZone>();
  /** True once the player has used a touch screen. */
  touchMode = matchMedia('(pointer: coarse)').matches;
  /** Set by the on-screen buttons. */
  launchButton = false;
  barButton = 0;
  /** Wingtips pulled in; stays until toggled again or until both brakes go down for landing. */
  ears = false;

  private readonly keys = new Set<string>();
  private steer = 0;
  private both = 0;
  private barKey = 0;
  private readonly steering = new Steering();
  private readonly centring = new Centring();
  private readonly hands = { left: 0, right: 0, shift: 0 };
  private lookId = -1;
  private lx = 0;
  private ly = 0;
  private pinch = 0;
  private pinchId = -1;
  private px = 0;
  private py = 0;
  private tilt = 0;
  private tilt0: number | null = null;
  private padLaunch = false;
  private readonly padPrev: boolean[] = [];

  constructor(private readonly el: HTMLElement) {
    addEventListener('keydown', this.down);
    addEventListener('keyup', this.up);
    addEventListener('blur', () => this.release());
    el.addEventListener('pointerdown', this.pdown);
    el.addEventListener('pointermove', this.pmove);
    el.addEventListener('pointerup', this.pup);
    el.addEventListener('pointercancel', this.pup);
    el.addEventListener('wheel', (e) => { if (this.enabled) { e.preventDefault(); this.onZoom(e.deltaY); } }, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    // iOS would otherwise zoom or scroll the page
    el.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
  }

  /** Is a finger or the mouse holding the view? */
  get looking() {
    return this.lookId >= 0;
  }

  release() {
    this.keys.clear();
    this.touches.clear();
    this.launchButton = false;
    this.ears = false;
    this.lookId = this.pinchId = -1;
    this.steer = this.both = this.barKey = 0;
    this.steering.reset();
  }

  private readonly down = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.ctrlKey || e.metaKey || e.altKey) return;
    const a = KEYMAP[e.code];
    if (a && !e.repeat) { this.onAction(a); return; }
    if (!this.enabled) return;
    if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    this.touchMode = false;
    this.keys.add(e.code);
  };
  private readonly up = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private readonly pdown = (e: PointerEvent) => {
    if (!this.enabled) return;
    if (e.pointerType === 'touch' || e.pointerType === 'pen') {
      this.touchMode = true;
      const u = e.clientX / innerWidth;
      const side = u < 0.42 ? 0 : u > 0.58 ? 1 : -1;
      const taken = [...this.touches.values()].some((t) => t.side === side);
      if (side >= 0 && !taken) {
        this.touches.set(e.pointerId, { id: e.pointerId, side: side as 0 | 1, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY });
        this.capture(e);
        return;
      }
    }
    if (this.lookId >= 0 && this.pinchId < 0) {
      // a second finger in the middle zooms
      this.pinchId = e.pointerId;
      this.px = e.clientX; this.py = e.clientY;
      this.pinch = 0;
      this.capture(e);
      return;
    }
    if (this.lookId < 0) {
      this.lookId = e.pointerId;
      this.lx = e.clientX; this.ly = e.clientY;
      this.capture(e);
    }
  };
  private capture(e: PointerEvent) {
    try { this.el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  }
  private readonly pmove = (e: PointerEvent) => {
    const t = this.touches.get(e.pointerId);
    if (t) { t.x = e.clientX; t.y = e.clientY; return; }
    if (this.pinchId >= 0 && (e.pointerId === this.lookId || e.pointerId === this.pinchId)) {
      if (e.pointerId === this.lookId) { this.lx = e.clientX; this.ly = e.clientY; } else { this.px = e.clientX; this.py = e.clientY; }
      this.setPinch(Math.hypot(this.lx - this.px, this.ly - this.py));
      return;
    }
    if (e.pointerId !== this.lookId) return;
    this.onLook(e.clientX - this.lx, e.clientY - this.ly);
    this.lx = e.clientX; this.ly = e.clientY;
  };
  private readonly pup = (e: PointerEvent) => {
    this.touches.delete(e.pointerId);
    if (e.pointerId === this.lookId) this.lookId = -1;
    if (this.lookId < 0 || e.pointerId === this.pinchId) this.pinchId = -1;
  };

  /** Ask for motion access (iOS needs a tap for this) and start using tilt for weight shift. */
  async enableTilt(on: boolean): Promise<boolean> {
    this.tiltOn = false;
    removeEventListener('deviceorientation', this.orient);
    if (!on) return true;
    const D = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    if (D.requestPermission) {
      try { if ((await D.requestPermission()) !== 'granted') return false; } catch { return false; }
    }
    this.tilt0 = null;
    addEventListener('deviceorientation', this.orient);
    this.tiltOn = true;
    return true;
  }
  private readonly orient = (e: DeviceOrientationEvent) => {
    if (e.beta === null || e.gamma === null) return;
    const a = screen.orientation?.angle ?? 0;
    // roll of the screen about the viewing direction
    const v = a === 90 ? e.beta : a === 270 || a === -90 ? -e.beta : a === 180 ? -e.gamma : e.gamma;
    if (this.tilt0 === null) this.tilt0 = clamp(v, -20, 20);
    this.tilt = clamp((v - this.tilt0) / 24, -1, 1);
  };
  recentreTilt() {
    this.tilt0 = null;
  }

  /** Travel in pixels for a full pull on the touch brakes. */
  get touchTravel() {
    return clamp(innerHeight * 0.3, 90, 190);
  }

  update(dt: number, feel: Feel = LEVEL) {
    const o = this.out, k = this.keys;
    const has = (...c: string[]) => c.some((x) => k.has(x));
    let bl = 0, br = 0, sh = 0, bar = 0, go = false;

    // ---- keyboard
    const dir = (has('ArrowRight', 'KeyD') ? 1 : 0) - (has('ArrowLeft', 'KeyA') ? 1 : 0);
    this.steer = dir !== 0 ? approach(this.steer, dir, dt * 4) : damp(this.steer, 0, 9, dt);
    if (Math.abs(this.steer) < 0.03 && !dir) this.steer = 0;
    this.both = has('ArrowDown', 'KeyS') ? Math.min(1, this.both + dt * (this.both < 0.35 ? 1.6 : 1.1)) : Math.max(0, this.both - dt * 2.6);
    this.barKey = has('ArrowUp', 'KeyW') ? Math.min(1, this.barKey + dt * 1.4) : Math.max(0, this.barKey - dt * 2);
    bar = this.barKey;
    go = has('Space');
    let ask = this.steer;

    // ---- gamepad
    const pad = navigator.getGamepads?.().find((p) => p && p.connected && p.mapping === 'standard');
    if (pad) {
      const b = (i: number) => pad.buttons[i]?.value ?? 0;
      const dz = (v: number) => (Math.abs(v) < 0.12 ? 0 : (v - Math.sign(v) * 0.12) / 0.88);
      bl = Math.max(bl, b(6)); br = Math.max(br, b(7));
      const lx = dz(pad.axes[0] ?? 0), ly = dz(pad.axes[1] ?? 0);
      ask += lx;
      bar = Math.max(bar, Math.max(0, -ly), b(5));
      const rx = dz(pad.axes[2] ?? 0), ry = dz(pad.axes[3] ?? 0);
      if (rx || ry) this.onLook(-rx * dt * 520, -ry * dt * 380);
      this.padLaunch = b(0) > 0.5;
      const edge = (i: number, a: Action) => { const v = b(i) > 0.5; if (v && !this.padPrev[i]) this.onAction(a); this.padPrev[i] = v; };
      edge(3, 'camera'); edge(9, 'pause'); edge(8, 'map'); edge(11, 'recentre'); edge(13, 'ears');
      go ||= this.padLaunch;
    }
    if (this.tiltOn) ask += this.tilt;

    // ---- keys, stick and tilt ask for a turn; the steering works out the hands
    const tighten = this.assist ? this.centring.update(dt, feel.climb) : 0;
    const st = this.steering.update(dt, clamp(ask, -1, 1), has('ShiftLeft', 'ShiftRight') && dir !== 0, feel, tighten);
    sh = st.shift;
    bl = Math.max(bl, this.both, this.both * 0.75 + st.left);
    br = Math.max(br, this.both, this.both * 0.75 + st.right);
    if (has('KeyQ')) bl = Math.max(bl, 0.75);
    if (has('KeyE')) br = Math.max(br, 0.75);

    // ---- touch: each thumb is a brake handle
    let tl = 0, tr = 0, tx = 0, n = 0;
    for (const t of this.touches.values()) {
      const pull = clamp01((t.y - t.y0) / this.touchTravel);
      if (t.side === 0) tl = pull; else tr = pull;
      tx += clamp((t.x - t.x0) / (this.touchTravel * 0.75), -1, 1);
      n++;
    }
    if (n) {
      const h = this.hands;
      h.left = ease(tl); h.right = ease(tr);
      h.shift = clamp((h.right - h.left) * 1.5 + (tx / n) * 0.9, -1, 1);
      if (this.assist) easeHands(h, feel, tighten);
      bl = Math.max(bl, h.left); br = Math.max(br, h.right);
      sh = clamp(sh + h.shift, -1, 1);
    }
    bar = Math.max(bar, this.barButton);
    go ||= this.launchButton;

    if (this.assist) {
      // Leaves room before the stall unless both hands go down on purpose.
      const lim = 0.62, m = Math.min(bl, br);
      bl = Math.max(m, Math.min(bl, lim + m * 0.38)); br = Math.max(m, Math.min(br, lim + m * 0.38));
    }
    o.brakeL = clamp01(bl); o.brakeR = clamp01(br); o.shift = clamp(sh, -1, 1);
    o.bar = clamp01(bar) * (1 - clamp01(Math.max(bl, br) * 2.5));
    o.launch = go;
    if (Math.min(bl, br) > 0.45) this.ears = false;
    o.ears = this.ears ? 1 : 0;
    if (this.ears) { o.brakeL = Math.min(o.brakeL, 0.2); o.brakeR = Math.min(o.brakeR, 0.2); } // the hands hold the outer lines; steer by leaning
    if (!this.enabled) { o.brakeL = o.brakeR = o.shift = o.bar = 0; o.launch = false; }
    return o;
  }

  private setPinch(v: number) {
    if (this.pinch > 0 && v > 0) this.onZoom((this.pinch - v) * 3);
    this.pinch = v;
  }
}

const ease = (v: number) => (v < 0.06 ? 0 : (v - 0.06) / 0.94);
