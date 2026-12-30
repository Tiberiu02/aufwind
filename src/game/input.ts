/**
 * Controls. Whatever the device, everything ends up as the four things a paraglider pilot has:
 * left brake, right brake, weight shift and speed bar, plus legs for launching.
 */
import { approach, clamp, clamp01, damp } from '../core/math';
import type { PilotInput } from './session';
import { Centring, easeHands, LEVEL, Steering, type Feel } from './steering';
import { moveTo, pullOf, putDown, readHands, type Thumb } from './thumbs';

export type Action = 'camera' | 'pause' | 'map' | 'restart' | 'recentre' | 'labels' | 'mute' | 'fast' | 'help' | 'ears' | 'photo' | 'smoke' | 'call';

const KEYMAP: Record<string, Action> = {
  KeyC: 'camera', KeyV: 'recentre', Escape: 'pause', KeyP: 'pause', KeyM: 'map', KeyR: 'restart', KeyL: 'labels', KeyN: 'mute', KeyT: 'fast', KeyH: 'help', KeyB: 'ears', KeyF: 'photo', KeyX: 'smoke', KeyJ: 'call',
};

const NONE = { left: 0, right: 0, shift: 0 };

export class Input {
  readonly out: PilotInput = { brakeL: 0, brakeR: 0, shift: 0, bar: 0, launch: false };
  enabled = false;
  /** Assisted steering: brakes stay below the stall and weight shift follows the turn. */
  assist = true;
  tiltOn = false;
  onAction: (a: Action) => void = () => {};
  onLook: (dx: number, dy: number) => void = () => {};
  onZoom: (d: number) => void = () => {};
  readonly touches = new Map<number, Thumb>();
  /** Nothing to steer yet: a drag anywhere looks around. */
  free = false;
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
  /** Fingers put down on the small map or a button: a tap, or the start of a pull. */
  private readonly maybe = new Map<number, { x: number; y: number }>();
  /** All fingers on the glass, as far as is known. */
  private readonly fingers = new Set<number>();
  private readonly full = [false, false];
  private tremble = 0;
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
    addEventListener('pointerdown', this.pdown);
    addEventListener('pointermove', this.pmove);
    addEventListener('pointerup', this.pup);
    addEventListener('pointercancel', this.pup);
    el.addEventListener('wheel', (e) => { if (this.enabled) { e.preventDefault(); this.onZoom(e.deltaY); } }, { passive: false });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    // Otherwise iOS scrolls and zooms the page, shows its magnifying glass, and goes back a page when a thumb comes in over the edge.
    for (const t of ['touchstart', 'touchmove'] as const) el.addEventListener(t, (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    // A finger whose end the system has kept to itself, say for a call, would hold its brake for ever. (iOS also needs a listener here to show what is being pressed.)
    const count = (e: TouchEvent) => { if (this.fingers.size > e.touches.length) { this.fingers.clear(); this.touches.clear(); } };
    for (const t of ['touchstart', 'touchend'] as const) document.addEventListener(t, count, { passive: true });
    let wide = innerWidth > innerHeight;
    addEventListener('resize', () => { if (wide !== (wide = innerWidth > innerHeight)) { this.touches.clear(); this.recentreTilt(); } }); // the phone was turned: the thumbs are somewhere else now
  }

  /** Is a finger or the mouse holding the view? */
  get looking() {
    return this.lookId >= 0;
  }

  release() {
    this.keys.clear();
    this.touches.clear();
    this.maybe.clear();
    this.launchButton = false;
    this.ears = false;
    this.lookId = this.pinchId = -1;
    this.steer = this.both = this.barKey = 0;
    this.steering.reset();
  }

  private readonly down = (e: KeyboardEvent) => {
    const field = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
    if ((field && e.code !== 'Escape') || e.ctrlKey || e.metaKey || e.altKey) return;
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
    const touch = e.pointerType !== 'mouse';
    if (e.pointerType === 'touch') this.fingers.add(e.pointerId);
    if (!this.enabled) return;
    if (e.target !== this.el) {
      if (touch && (e.target as Element).closest?.('.minimap, .tools')) this.maybe.set(e.pointerId, { x: e.clientX, y: e.clientY });
      return;
    }
    if (touch) {
      this.touchMode = true;
      if (this.grab(e.pointerId, e.clientX, e.clientY)) { this.capture(e); return; }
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
  /** Left and right belong to the brakes, the middle to the camera. True if the finger is taken care of. */
  private grab(id: number, x: number, y: number) {
    const u = x / innerWidth, side = u < 0.42 ? 0 : u > 0.58 ? 1 : -1;
    if (side < 0 || this.free) return false;
    for (const t of this.touches.values()) if (t.side === side) {
      if (!t.until) return true; // the ball of the hand, or a finger too many
      this.touches.delete(t.id);
    }
    this.touches.set(id, putDown(this.touches.values(), id, side as 0 | 1, x, y, innerHeight));
    return true;
  }
  private capture(e: PointerEvent) {
    try { this.el.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
  }
  private readonly pmove = (e: PointerEvent) => {
    const t = this.touches.get(e.pointerId);
    if (t) { moveTo(t, e.clientX, e.clientY); return; }
    const m = this.maybe.get(e.pointerId);
    if (m) {
      if (Math.abs(e.clientY - m.y) < 14) return;
      this.maybe.delete(e.pointerId);
      if (this.enabled && this.grab(e.pointerId, m.x, m.y)) this.pmove(e);
      return;
    }
    if (this.pinchId >= 0 && (e.pointerId === this.lookId || e.pointerId === this.pinchId)) {
      if (e.pointerId === this.lookId) { this.lx = e.clientX; this.ly = e.clientY; } else { this.px = e.clientX; this.py = e.clientY; }
      this.setPinch(Math.hypot(this.lx - this.px, this.ly - this.py));
      return;
    }
    if (e.pointerId !== this.lookId) {
      // a thumb that was already there when the flight began or went on
      if (e.pointerType === 'touch' && e.target === this.el) this.pdown(e);
      return;
    }
    this.onLook(e.clientX - this.lx, e.clientY - this.ly);
    this.lx = e.clientX; this.ly = e.clientY;
  };
  private readonly pup = (e: PointerEvent) => {
    this.fingers.delete(e.pointerId);
    this.maybe.delete(e.pointerId);
    const t = this.touches.get(e.pointerId);
    // Slipping off the lower edge in the middle of a flare is not letting go.
    if (t && e.type === 'pointerup' && e.clientY > innerHeight - 10 && pullOf(t) > 0.7) t.until = performance.now() + 1500;
    else this.touches.delete(e.pointerId);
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
    const a = screen.orientation?.angle ?? (window as unknown as { orientation?: number }).orientation ?? 0; // the second one before iOS 16.4
    // roll of the screen about the viewing direction
    const v = a === 90 ? e.beta : a === 270 || a === -90 ? -e.beta : a === 180 ? -e.gamma : e.gamma;
    if (this.tilt0 === null) this.tilt0 = clamp(v, -20, 20);
    const d = v - this.tilt0;
    this.tilt = clamp((Math.sign(d) * Math.max(0, Math.abs(d) - 2)) / 22, -1, 1); // nobody holds a phone perfectly still
  };
  recentreTilt() {
    this.tilt0 = null;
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

    // ---- touch: each thumb is a brake handle
    const tighten = this.assist ? this.centring.update(dt, feel.climb) : 0, h = this.hands;
    for (const t of this.touches.values()) if (t.until && performance.now() > t.until) this.touches.delete(t.id);
    readHands(this.touches.values(), h);
    this.feelHandles(dt, h, feel);
    const turning = Math.abs(h.right - h.left) > 0.02 || Math.abs(h.shift) > 0.05;
    if (this.assist) { easeHands(h, feel, tighten); if (turning) this.steering.handed(dt); }

    // ---- keys, stick and tilt ask for a turn; the steering works out the hands, and levels the wing afterwards
    ask = clamp(ask, -1, 1);
    const st = turning && Math.abs(ask) < 0.02 ? NONE : this.steering.update(dt, ask, has('ShiftLeft', 'ShiftRight') && dir !== 0, feel, tighten);
    const both = Math.max(this.both, Math.min(h.left, h.right));
    sh = clamp(st.shift + h.shift, -1, 1);
    bl = Math.max(bl, h.left, this.both, both * 0.75 + st.left);
    br = Math.max(br, h.right, this.both, both * 0.75 + st.right);
    if (has('KeyQ')) bl = Math.max(bl, 0.75);
    if (has('KeyE')) br = Math.max(br, 0.75);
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

  /** What a hand would notice, on phones that can shake: the end of the travel, and a brake going soft before the stall. */
  private feelHandles(dt: number, h: { left: number; right: number }, feel: Feel) {
    for (const k of [0, 1]) {
      const p = k ? h.right : h.left;
      if (p > 0.985 && !this.full[k]) { this.full[k] = true; navigator.vibrate?.(9); } else if (p < 0.9) this.full[k] = false;
    }
    this.tremble -= dt;
    if (this.tremble <= 0 && !this.assist && ((h.left > 0.3 && feel.soft(-1) > 0.25) || (h.right > 0.3 && feel.soft(1) > 0.25))) { this.tremble = 0.12; navigator.vibrate?.(14); }
  }

  private setPinch(v: number) {
    if (this.pinch > 0 && v > 0) this.onZoom((this.pinch - v) * 3);
    this.pinch = v;
  }
}
