/** Records a flight while it happens and plays it back with film cameras. */
import * as THREE from 'three';
import { DEG, clamp, damp, lerp, rng, wrapPi } from '../core/math';
import { STRIPS } from '../sim/glider';
import { duration, h, svg } from '../ui/dom';
import type { Phase, Session } from './session';

/** Values per frame: time, position 3, attitude 4, velocity 3, spin 3, brakes 2, shift, bar, canopy pitch, inflation, running speed, vario, phase, heading, big ears, height over ground, smoke, strips. */
const SIZE = 27 + STRIPS, RATE = 0.1;
const PHASES: Phase[] = ['ready', 'inflate', 'run', 'fly', 'runout', 'landed', 'crashed', 'water', 'tree', 'line'];

export class Recorder {
  /** Frames one after the other. */
  data = new Float32Array(SIZE * 1200);
  count = 0;
  private wait = 0;
  time = 0;
  /** Any smoke on this flight? */
  smoked = false;

  update(dt: number, s: Session, smoke = false) {
    this.time += dt;
    this.wait -= dt;
    if (this.wait > 0 || (s.phase === 'ready' && this.count > 20)) return;
    this.wait += RATE;
    if (this.wait < 0) this.wait = 0;
    if ((this.count + 1) * SIZE > this.data.length) { const d = new Float32Array(this.data.length * 2); d.set(this.data); this.data = d; }
    const g = s.g, o = this.count++ * SIZE, d = this.data;
    d[o] = this.time;
    d.set(g.pos, o + 1); d.set(g.q, o + 4); d.set(g.vel, o + 8); d.set(g.w, o + 11);
    d.set([g.brakeL, g.brakeR, g.shift, g.bar, s.canopyPitch, s.inflation, s.runSpeed, s.vario, PHASES.indexOf(s.phase), s.heading, g.ears, s.agl, smoke ? 1 : 0], o + 14);
    d.set(g.infl, o + 27);
    if (smoke) this.smoked = true;
  }

  get length() {
    return this.count ? this.data[(this.count - 1) * SIZE] - this.data[0] : 0;
  }

  /** Index of the frame before `t` seconds after the start. */
  find(t: number) {
    const at = t + this.data[0];
    let a = 0, b = Math.max(0, this.count - 2);
    while (a < b) { const m = (a + b + 1) >> 1; if (this.data[m * SIZE] <= at) a = m; else b = m - 1; }
    return a;
  }

  smokeAt(t: number) {
    return this.smoked && this.count > 0 && this.data[this.find(clamp(t, 0, this.length)) * SIZE + 26] > 0.5;
  }

  /** Position `t` seconds after the start. */
  place(t: number, out: THREE.Vector3) {
    if (this.count < 2) return out;
    const i = this.find(clamp(t, 0, this.length)) * SIZE, d = this.data, k = clamp((t + d[0] - d[i]) / Math.max(1e-3, d[i + SIZE] - d[i]), 0, 1);
    return out.set(lerp(d[i + 1], d[i + SIZE + 1], k), lerp(d[i + 2], d[i + SIZE + 2], k), lerp(d[i + 3], d[i + SIZE + 3], k));
  }

  private readonly qa = new THREE.Quaternion();
  private readonly qb = new THREE.Quaternion();
  /** Puts the session and its glider into the state they had. */
  restore(t: number, s: Session) {
    if (this.count < 2) return;
    const i = this.find(clamp(t, 0, this.length)) * SIZE, j = i + SIZE, d = this.data, g = s.g, k = clamp((t + d[0] - d[i]) / Math.max(1e-3, d[j] - d[i]), 0, 1);
    const mix = (n: number) => lerp(d[i + n], d[j + n], k);
    // through the points with the speeds they had there: straight pieces would look jerky
    const H = d[j] - d[i], k2 = k * k, k3 = k2 * k, h1 = 2 * k3 - 3 * k2 + 1, h2 = k3 - 2 * k2 + k, h3 = 3 * k2 - 2 * k3, h4 = k3 - k2, air = d[i + 22] === 3 && d[j + 22] === 3;
    for (let n = 0; n < 3; n++) g.pos[n] = air ? h1 * d[i + 1 + n] + h2 * H * d[i + 8 + n] + h3 * d[j + 1 + n] + h4 * H * d[j + 8 + n] : mix(1 + n);
    this.qa.set(d[i + 4], d[i + 5], d[i + 6], d[i + 7]).slerp(this.qb.set(d[j + 4], d[j + 5], d[j + 6], d[j + 7]), k);
    g.q[0] = this.qa.x; g.q[1] = this.qa.y; g.q[2] = this.qa.z; g.q[3] = this.qa.w;
    for (let n = 0; n < 3; n++) { g.vel[n] = mix(8 + n); g.w[n] = mix(11 + n); g.acc[n] = n === 1 ? 9.8 : 0; }
    g.brakeL = mix(14); g.brakeR = mix(15); g.shift = mix(16); g.bar = mix(17);
    s.canopyPitch = mix(18); s.inflation = mix(19); s.runSpeed = mix(20); s.vario = mix(21);
    s.phase = PHASES[d[(k < 0.5 ? i : j) + 22]] ?? 'fly';
    s.heading = d[i + 23] + wrapPi(d[j + 23] - d[i + 23]) * k;
    g.ears = mix(24); s.agl = mix(25);
    for (let n = 0; n < STRIPS; n++) g.infl[n] = mix(27 + n);
    g.airspeed = Math.hypot(g.vel[0], g.vel[1], g.vel[2]);
  }
}

type Shot = { kind: 'by' | 'side' | 'front' | 'above' | 'tele' | 'behind'; until: number; side: number; spot: THREE.Vector3; phase: number };

/** Chooses camera positions like a film crew on the mountain and in the air. */
export class Film {
  private shot: Shot | null = null;
  private readonly R = rng(20261);
  private readonly look = new THREE.Vector3();
  private fov = 40;
  private last = '';
  private readonly a = new THREE.Vector3();

  constructor(private readonly rec: Recorder, private readonly heightAt: (x: number, z: number) => number, private readonly blocked: (x: number, y: number, z: number) => boolean) {}

  cut() {
    this.shot = null;
  }

  private clear(p: THREE.Vector3, q: THREE.Vector3) {
    for (let k = 0.08; k < 0.96; k += 0.08) if (lerp(p.y, q.y, k) < this.heightAt(lerp(p.x, q.x, k), lerp(p.z, q.z, k)) + 1) return false;
    return true;
  }

  private choose(t: number, speed: number, s: Session): Shot {
    const { R, rec, a } = this, flying = s.phase === 'fly', secs = (flying ? 6 + R() * 4 : 5) * Math.min(3, speed);
    for (let n = 0; n < 14; n++) {
      const u = R(), kind: Shot['kind'] = !flying ? (u < 0.6 ? 'by' : 'front') : u < 0.36 ? 'by' : u < 0.52 ? 'side' : u < 0.64 ? 'front' : u < 0.76 ? 'above' : u < 0.9 ? 'tele' : 'behind';
      if (kind === this.last && n < 8) continue;
      const side = R() < 0.5 ? -1 : 1, shot: Shot = { kind, side, until: t + secs, spot: new THREE.Vector3(), phase: R() * 6.28 };
      if (kind === 'by' || kind === 'tele') {
        // stand where the glider will come past
        const mid = rec.place(t + secs * 0.5, new THREE.Vector3()), next = rec.place(t + secs * 0.5 + 0.6, a), c = Math.atan2(next.x - mid.x, -(next.z - mid.z));
        const off = kind === 'by' ? (flying ? 11 + R() * 22 : 7) : 80 + R() * 130;
        shot.spot.set(mid.x + Math.cos(c) * off * side, mid.y + (kind === 'by' ? (flying ? -4 + R() * 9 : 0.4) : -18 + R() * 50), mid.z + Math.sin(c) * off * side);
        const g = this.heightAt(shot.spot.x, shot.spot.z) + 1.7;
        if (shot.spot.y < g) shot.spot.y = g;
        if (kind === 'by' && shot.spot.y > mid.y + 28) continue;
        if (this.blocked(shot.spot.x, shot.spot.y, shot.spot.z)) continue;
        const from = rec.place(t + 0.2, new THREE.Vector3()), to = rec.place(t + secs, new THREE.Vector3());
        if (!this.clear(shot.spot, from) || !this.clear(shot.spot, mid) || !this.clear(shot.spot, to)) continue;
      }
      this.last = kind;
      return shot;
    }
    return { kind: 'behind', side: 1, until: t + secs, spot: new THREE.Vector3(), phase: 0 };
  }

  update(dt: number, t: number, speed: number, s: Session, cam: THREE.PerspectiveCamera) {
    const g = s.g, fresh = !this.shot || t > this.shot.until || t < this.shot.until - 60;
    if (fresh) this.shot = this.choose(t, speed, s);
    const q = this.shot!, flying = s.phase === 'fly', size = g.flatSpan / 11.8, p = this.a.set(g.pos[0], g.pos[1], g.pos[2]);
    const c = flying && Math.hypot(g.vel[0], g.vel[2]) > 2 ? Math.atan2(g.vel[0], -g.vel[2]) : s.heading, fx = Math.sin(c), fz = -Math.cos(c), rx = -fz, rz = fx;
    const aim = new THREE.Vector3(p.x, p.y + (flying ? 3 * size : 1.4), p.z), left = q.until - t, drift = Math.sin(q.phase + left * 0.25);
    let fov = 44;
    const at = new THREE.Vector3();
    if (q.kind === 'by' || q.kind === 'tele') {
      at.copy(q.spot);
      const d = at.distanceTo(aim), want = q.kind === 'by' ? 24 : 21;
      fov = clamp((2 * Math.atan((want * size) / 2 / Math.max(6, d))) / DEG, q.kind === 'by' ? 24 : 9, 74);
    } else if (q.kind === 'side') { at.set(p.x + rx * q.side * 15 * size + fx * (2 + drift * 7), p.y + 2.4 + drift, p.z + rz * q.side * 15 * size + fz * (2 + drift * 7)); fov = 52; }
    else if (q.kind === 'front') { at.set(p.x + fx * (flying ? 11 : 9) * size + rx * drift * 5, p.y + (flying ? 0.6 : 1.2), p.z + fz * (flying ? 11 : 9) * size + rz * drift * 5); fov = 62; }
    else if (q.kind === 'above') { at.set(p.x - fx * 6 + rx * drift * 6, p.y + 21 * size, p.z - fz * 6 + rz * drift * 6); aim.y -= 3; fov = 54; }
    else { at.set(p.x - fx * 17 * size + rx * drift * 5, p.y + 6.5 * size, p.z - fz * 17 * size + rz * drift * 5); fov = 56; }
    const floor = this.heightAt(at.x, at.z) + 1.3;
    if (at.y < floor) at.y = floor;
    if (fresh) { this.look.copy(aim); this.fov = fov; cam.position.copy(at); }
    else if (q.kind === 'by' || q.kind === 'tele') cam.position.copy(at);
    else cam.position.copy(at);
    // a hand on the tripod: never quite in step with the subject
    this.look.lerp(aim, 1 - Math.exp(-(q.kind === 'by' || q.kind === 'tele' ? 9 : 14) * dt * Math.max(1, speed)));
    this.fov = damp(this.fov, fov, 5, dt);
    cam.up.set(0, 1, 0);
    cam.lookAt(this.look);
    cam.fov = cam.aspect >= 1 ? this.fov : Math.min(96, (2 * Math.atan(Math.tan((this.fov * DEG) / 2) / Math.pow(cam.aspect, 0.62))) / DEG);
    cam.near = 0.4;
    cam.updateProjectionMatrix();
  }
}

export type ReplayView = 'film' | 'chase' | 'pilot' | 'orbit';

export class Replay {
  readonly root: HTMLElement;
  readonly film: Film;
  t = 0;
  speed = 1;
  playing = true;
  view: ReplayView = 'film';
  private readonly bar: HTMLInputElement;
  private readonly clock: HTMLElement;
  private readonly play: HTMLButtonElement;
  private quiet = 0;

  constructor(parent: HTMLElement, readonly rec: Recorder, private readonly s: Session, heightAt: (x: number, z: number) => number, blocked: (x: number, y: number, z: number) => boolean, hooks: { view(v: ReplayView): void; photo(): void; done(): void }) {
    this.film = new Film(rec, heightAt, blocked);
    this.bar = h('input', { type: 'range', min: '0', max: String(rec.length), step: '0.05', value: '0', 'aria-label': 'Position in the flight' });
    this.bar.addEventListener('input', () => { this.t = Number(this.bar.value); this.film.cut(); });
    this.clock = h('output');
    const icon = (on: boolean) => svg(on ? '<path d="M8 5v14M16 5v14"/>' : '<path d="M7 4l12 8-12 8z" fill="currentColor"/>');
    this.play = h('button', { class: 'tool', 'aria-label': 'Play or pause', onclick: () => { if (this.t >= rec.length) this.t = 0; this.playing = !this.playing; this.play.replaceChildren(icon(this.playing)); } }, icon(true));
    const pick = <T extends string | number>(label: string, opts: [T, string][], now: T, put: (v: T) => void) => {
      const e = h('select', { 'aria-label': label }, ...opts.map(([v, t]) => h('option', { value: String(v) }, t)));
      e.value = String(now);
      e.addEventListener('change', () => { put(opts.find(([v]) => String(v) === e.value)![0]); e.blur(); });
      return e;
    };
    this.root = h('div', { class: 'replay' }, h('div', { class: 'panel' }, this.play, this.bar, this.clock,
      pick<number>('Speed', [[0.25, 'Slow motion'], [1, 'Normal speed'], [2, '2 × faster'], [4, '4 × faster'], [8, '8 × faster']], 1, (v) => { this.speed = v; this.film.cut(); }),
      pick<ReplayView>('Camera', [['film', 'Film cameras'], ['chase', 'Follow'], ['pilot', 'Pilot'], ['orbit', 'Orbit']], 'film', (v) => { this.view = v; this.film.cut(); hooks.view(v); }),
      h('button', { class: 'plain', onclick: () => hooks.photo() }, 'Take a photo'), h('button', { class: 'go', onclick: () => hooks.done() }, 'Done')));
    parent.append(this.root);
    this.root.addEventListener('pointermove', () => { this.quiet = 0; });
  }

  /** Advances the playback and puts the glider in its place. */
  update(dt: number) {
    if (this.playing) this.t = Math.min(this.rec.length, this.t + dt * this.speed);
    if (this.playing && this.t >= this.rec.length) { this.playing = false; this.play.replaceChildren(svg('<path d="M7 4l12 8-12 8z" fill="currentColor"/>')); }
    this.rec.restore(this.t, this.s);
    if (document.activeElement !== this.bar) this.bar.value = String(this.t); else this.bar.blur();
    const c = `${duration(this.t)} of ${duration(this.rec.length)}`;
    if (this.clock.textContent !== c) this.clock.textContent = c;
    this.quiet += dt;
    this.root.classList.toggle('quiet', this.playing && this.quiet > 4);
  }

  /** The controls come back when the pointer moves. */
  stir() {
    this.quiet = 0;
  }

  dispose() {
    this.rec.restore(this.rec.length, this.s);
    this.root.remove();
  }
}

