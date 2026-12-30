/** Records a flight while it happens and plays it back with film cameras. */
import * as THREE from 'three';
import { DEG, clamp, lerp, rng, smoothstep, wrapPi } from '../core/math';
import { STRIPS } from '../sim/glider';
import { duration, h, svg } from '../ui/dom';
import { Spring } from '../core/spring';
import { Room, Subject, lens } from './camera';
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
    if (s.phase === 'ready' && this.count > 20) return; // the film begins shortly before the launch, however long the pilot waited
    this.time += dt;
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait += RATE;
    if (this.wait < 0) this.wait = 0;
    if ((this.count + 1) * SIZE > this.data.length) { const d = new Float32Array(this.data.length * 2); d.set(this.data); this.data = d; }
    const g = s.g, o = this.count++ * SIZE, d = this.data;
    d[o] = this.time;
    // of the two ways to write an attitude the one next to the last
    const f = o && d[o - SIZE + 4] * g.q[0] + d[o - SIZE + 5] * g.q[1] + d[o - SIZE + 6] * g.q[2] + d[o - SIZE + 7] * g.q[3] < 0 ? -1 : 1;
    d.set(g.pos, o + 1); for (let n = 0; n < 4; n++) d[o + 4 + n] = g.q[n] * f; d.set(g.vel, o + 8); d.set(g.w, o + 11);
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

  flyingAt(t: number) {
    return this.count > 1 && this.data[this.find(clamp(t, 0, this.length)) * SIZE + 22] === 3;
  }

  /** When the feet left the ground and when they came back to it, seconds after the start. */
  get moments() {
    let up = -1, down = -1;
    const at = (i: number) => this.data[i * SIZE] - this.data[0], air = (i: number) => this.data[i * SIZE + 22] === 3;
    for (let i = 1; i < this.count; i++) if (air(i) !== air(i - 1)) { if (!air(i)) down = at(i); else if (up < 0) up = at(i); }
    return { up, down };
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

  /** Speed of value `n` at frame `f`, from the frames around it. */
  private rate(f: number, n: number) {
    const d = this.data, a = Math.max(0, f - 1) * SIZE, b = Math.min(this.count - 1, f + 1) * SIZE;
    return (d[b + n] - d[a + n]) / Math.max(1e-3, d[b] - d[a]);
  }

  /** Puts the session and its glider into the state they had. */
  restore(t: number, s: Session) {
    if (this.count < 2) return;
    const i = this.find(clamp(t, 0, this.length)) * SIZE, j = i + SIZE, d = this.data, g = s.g, k = clamp((t + d[0] - d[i]) / Math.max(1e-3, d[j] - d[i]), 0, 1);
    const mix = (n: number) => lerp(d[i + n], d[j + n], k);
    // through the points with the speeds they had there: straight pieces would look jerky
    const H = d[j] - d[i], k2 = k * k, k3 = k2 * k, h1 = 2 * k3 - 3 * k2 + 1, h2 = (k3 - 2 * k2 + k) * H, h3 = 3 * k2 - 2 * k3, h4 = (k3 - k2) * H, I = i / SIZE;
    const speed = (f: number, n: number) => (d[f * SIZE + 22] === 3 ? d[f * SIZE + 8 + n] : this.rate(f, 1 + n));
    for (let n = 0; n < 3; n++) g.pos[n] = h1 * d[i + 1 + n] + h2 * speed(I, n) + h3 * d[j + 1 + n] + h4 * speed(I + 1, n);
    let l = 0;
    for (let n = 0; n < 4; n++) { g.q[n] = h1 * d[i + 4 + n] + h2 * this.rate(I, 4 + n) + h3 * d[j + 4 + n] + h4 * this.rate(I + 1, 4 + n); l += g.q[n] ** 2; }
    for (let n = 0; n < 4; n++) g.q[n] /= Math.sqrt(l);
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

type Shot = { kind: 'by' | 'side' | 'front' | 'above' | 'tele' | 'behind'; from: number; until: number; side: number; spot: THREE.Vector3; phase: number };

/** Chooses camera positions like a film crew on the mountain and in the air. */
export class Film {
  private shot: Shot | null = null;
  private next: Shot | null = null;
  private readonly scout = new THREE.PerspectiveCamera(50, 1, 1, 160000);
  private readonly R = rng(20261);
  private readonly subject = new Subject();
  private readonly room: Room;
  private readonly lens = new Spring(4);
  private last = '';
  private moments: { up: number; down: number } | null = null;
  private clock = 0;
  private lost = 0;
  private check = 0;
  private readonly a = new THREE.Vector3();
  private readonly aim = new THREE.Vector3();

  /** @param solid whether a point lies inside something the camera must not be in */
  constructor(private readonly rec: Recorder, private readonly heightAt: (x: number, z: number) => number, private readonly solid: (x: number, y: number, z: number) => boolean, private readonly crowded: (p: THREE.Vector3) => boolean = () => false, private readonly waits: () => boolean = () => false) {
    this.room = new Room(heightAt, solid);
  }

  cut() {
    this.shot = this.next = null;
  }

  /** What the next shot will look like, a little before it begins, so that the country can be got ready for it. */
  get coming() {
    return this.next ? this.scout : null;
  }

  /** While somebody looks for a place in the film the camera stays behind the glider. */
  seek(t: number) {
    this.shot = { kind: 'behind', side: 1, from: -1, until: t + 4, spot: new THREE.Vector3(), phase: 0 };
    this.next = null;
  }

  private clear(p: THREE.Vector3, q: THREE.Vector3) {
    for (let k = 0.04; k < 0.93; k += 0.08) {
      const x = lerp(p.x, q.x, k), y = lerp(p.y, q.y, k), z = lerp(p.z, q.z, k), h = y - this.heightAt(x, z);
      if (h < 1 || (h < 130 && this.solid(x, y, z))) return false;
    }
    return true;
  }

  private choose(t: number, speed: number, flying: boolean): Shot {
    const { R, rec, a } = this, pace = clamp(speed, 0.5, 3), { up, down } = (this.moments ??= rec.moments);
    // take-off and landing are seen whole, by somebody who stands beside
    const key = [up, down].find((k) => k > t && k - t < 7 * pace);
    let secs = key ? key - t + 3.5 * pace : (flying ? 6 + R() * 4 : 5) * pace;
    if (!key && down > t && t + secs > down - 5 * pace) secs = Math.max(3 * pace, down - 5 * pace - t);
    for (let n = 0; n < 16; n++) {
      const u = R(), kind: Shot['kind'] = key && n < 12 ? 'by' : !flying ? (u < 0.6 ? 'by' : 'front') : u < 0.36 ? 'by' : u < 0.52 ? 'side' : u < 0.64 ? 'front' : u < 0.76 ? 'above' : u < 0.9 ? 'tele' : 'behind';
      if (kind === this.last && n < 8 && !key) continue;
      const side = R() < 0.5 ? -1 : 1, shot: Shot = { kind, side, from: t, until: t + secs, spot: new THREE.Vector3(), phase: R() * 6.28 };
      if (kind === 'by' || kind === 'tele') {
        // stand where the glider will come past
        const when = key && kind === 'by' ? key : t + secs * 0.5, mid = rec.place(when, new THREE.Vector3()), next = rec.place(when + 0.6, a), c = Math.atan2(next.x - mid.x, -(next.z - mid.z));
        const off = kind === 'by' ? (key ? 9 + R() * 7 : flying ? 15 + R() * 22 : 8) : 80 + R() * 130;
        shot.spot.set(mid.x + Math.cos(c) * off * side, mid.y + (kind === 'by' ? (flying && !key ? -5 + R() * 10 : 0.4) : -18 + R() * 50), mid.z + Math.sin(c) * off * side);
        const g = this.heightAt(shot.spot.x, shot.spot.z) + 1.7;
        if (shot.spot.y < g) shot.spot.y = g;
        if (kind === 'by' && shot.spot.y > mid.y + 28) continue;
        // not with the back to a wall or among branches either
        const w = n < 10 ? 3.5 : 0, shut = [[0, 0], [w, 0], [-w, 0], [0, w], [0, -w]].some(([x, z]) => this.solid(shot.spot.x + x, shot.spot.y, shot.spot.z + z));
        if (shut || this.crowded(shot.spot) || [0.03, 0.15, 0.27, 0.38, 0.5, 0.62, 0.75, 0.88, 1].some((k) => !this.clear(shot.spot, rec.place(t + secs * k, a)))) continue;
      }
      this.last = kind;
      return shot;
    }
    return { kind: 'behind', side: 1, from: t, until: t + secs, spot: new THREE.Vector3(), phase: 0 };
  }

  /** Where a camera that flies along is, and its lens. */
  private along(q: Shot, c: number, air: number, up: number, drift: number) {
    if (q.kind === 'side') return { yaw: c - q.side * (Math.PI / 2 + 0.14 + drift * 0.42), el: -0.03 + 0.05 * drift, dist: 15.6, fov: 52 };
    if (q.kind === 'front') return { yaw: c + Math.PI + drift * 0.42, el: lerp(0.1, -0.2, up), dist: lerp(8, 12, up), fov: 62 };
    if (q.kind === 'above') return { yaw: c + drift * 0.6, el: 1.22, dist: 21, fov: 54 };
    return { yaw: c + drift * 0.28, el: 0.21, dist: lerp(12, 17.4, air), fov: 56 };
  }
  private lensFor(q: Shot, d: number, size: number, up: number) {
    return clamp((2 * Math.atan((lerp(8, q.kind === 'by' ? 23 : 21, up) * size) / 2 / Math.max(6, d))) / DEG, q.kind === 'by' ? 24 : 9, 74);
  }

  /** Chooses the next shot before this one ends. */
  private plan(t: number, pace: number, size: number, aspect: number) {
    const q = (this.next = this.choose(t, pace, this.rec.flyingAt(t))), k = this.rec.flyingAt(t) ? 1 : 0, cam = this.scout;
    const p = this.rec.place(t, new THREE.Vector3()), n = this.rec.place(t + 0.5, this.a), c = Math.atan2(n.x - p.x, -(n.z - p.z));
    p.y += lerp(1.4, 3 * size, k);
    cam.position.copy(q.spot);
    let fov = this.lensFor(q, q.spot.distanceTo(p), size, k);
    if (q.kind !== 'by' && q.kind !== 'tele') {
      const f = this.along(q, c, k, k, Math.sin(q.phase + this.clock * 0.25)), h = Math.cos(f.el) * f.dist * size;
      cam.position.set(p.x - Math.sin(f.yaw) * h, p.y + Math.sin(f.el) * f.dist * size, p.z + Math.cos(f.yaw) * h);
      fov = f.fov;
    }
    cam.lookAt(p);
    cam.fov = lens(fov, aspect); cam.aspect = aspect;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
  }

  /** @param pace how fast the film runs, 0 while it stands */
  update(dt: number, t: number, pace: number, s: Session, cam: THREE.PerspectiveCamera) {
    const { subject, aim, a } = this;
    let q = this.shot;
    // the country behind the next shot is not there yet: this one goes on for a little
    if (q && pace && this.next && t > q.until - 0.05 * pace && t < this.next.from + 2.5 && this.lost < 0.3 && this.waits()) q.until = t + 0.1 * pace;
    const fresh = !q || t > q.until || t < q.from || (this.lost > 0.6 && pace > 0);
    if (!q || fresh) {
      q = this.shot = this.next && t - this.next.from > -0.2 * pace && t - this.next.from < 3 + 0.2 * pace ? this.next : this.choose(t, pace || 1, s.phase === 'fly');
      this.next = null;
      this.lost = 0;
    }
    const leapt = subject.update(dt * pace, s, fresh), { heading: c, air, tall: up } = subject, size = s.g.flatSpan / 11.8;
    this.clock += dt * Math.min(1, pace);
    const drift = Math.sin(q.phase + this.clock * 0.25), fixed = q.kind === 'by' || q.kind === 'tele';
    aim.copy(subject.at);
    aim.addScaledVector(subject.up, lerp(1.4, 3 * size, up));
    if (pace && !this.next && q.until - t < 2.4 * pace && q.until < this.rec.length) this.plan(q.until, pace, size, cam.aspect);
    let fov: number;
    if (fixed) {
      // room in front of the glider, and a frame that grows with it
      const v = subject.soon(1, a), l = Math.max(1, v.length());
      aim.addScaledVector(v, ((q.kind === 'by' ? 2.2 : 1.8) * smoothstep(2, 8, l)) / l);
      fov = this.lensFor(q, q.spot.distanceTo(aim), size, up);
      cam.position.copy(q.spot);
      cam.position.y = Math.max(q.spot.y, this.heightAt(q.spot.x, q.spot.z) + 1.2);
      if ((this.check -= dt) < 0) { this.check = 0.25; this.lost = this.clear(q.spot, a.set(s.g.pos[0], s.g.pos[1] + 1, s.g.pos[2])) ? 0 : this.lost + 0.25; }
    } else {
      const f = this.along(q, c, air, up, drift);
      fov = f.fov;
      if (q.kind === 'above') aim.y -= 3 * up;
      this.room.place(cam.position, aim, f.yaw, f.el, f.dist * size, subject.soon(0.9, a), dt * Math.max(1, pace), leapt);
      this.lost = 0;
    }
    cam.up.set(0, 1, 0);
    cam.lookAt(aim);
    cam.fov = lens(leapt ? this.lens.set(fov) : this.lens.to(fov, dt * Math.max(1, pace)), cam.aspect);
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
  private held = false;

  constructor(parent: HTMLElement, readonly rec: Recorder, private readonly s: Session, heightAt: (x: number, z: number) => number, solid: (x: number, y: number, z: number) => boolean, crowded: (p: THREE.Vector3) => boolean, waits: () => boolean, hooks: { view(v: ReplayView): void; photo(): void; done(): void }) {
    this.film = new Film(rec, heightAt, solid, crowded, waits);
    this.bar = h('input', { type: 'range', min: '0', max: String(rec.length), step: '0.05', value: '0', 'aria-label': 'Position in the flight' });
    this.bar.addEventListener('input', () => { this.t = Number(this.bar.value); this.film.seek(this.t); });
    // the film waits while the slider is held
    this.bar.addEventListener('pointerdown', () => { this.held = true; });
    for (const e of ['pointerup', 'pointercancel', 'change'] as const) this.bar.addEventListener(e, () => { this.held = false; if (e !== 'change') this.bar.blur(); });
    this.clock = h('output');
    this.play = h('button', { class: 'tool', title: 'Play or pause (space bar)', onclick: () => this.run(!this.playing) });
    this.run(true);
    const pick = <T extends string | number>(label: string, opts: [T, string][], now: T, put: (v: T) => void) => {
      const e = h('select', { 'aria-label': label }, ...opts.map(([v, t]) => h('option', { value: String(v) }, t)));
      e.value = String(now);
      e.addEventListener('change', () => { put(opts.find(([v]) => String(v) === e.value)![0]); e.blur(); });
      return e;
    };
    this.root = h('div', { class: 'replay' }, h('div', { class: 'panel' }, this.play, this.bar, this.clock,
      pick<number>('Speed', [[0.25, 'Slow motion'], [1, 'Normal speed'], [2, '2× faster'], [4, '4× faster'], [8, '8× faster']], 1, (v) => { this.speed = v; this.film.cut(); }),
      pick<ReplayView>('Camera', [['film', 'Film cameras'], ['chase', 'Follow'], ['pilot', 'Pilot'], ['orbit', 'Orbit']], 'film', (v) => { this.view = v; this.film.cut(); hooks.view(v); }),
      h('button', { class: 'plain', onclick: () => hooks.photo() }, 'Take a photo'), h('button', { class: 'go', onclick: () => hooks.done() }, 'Done')));
    parent.append(this.root);
    this.root.addEventListener('pointermove', () => { this.quiet = 0; });
    addEventListener('keydown', this.key);
  }

  private run(on: boolean) {
    if (on && this.t >= this.rec.length) this.t = 0;
    this.playing = on;
    this.play.ariaLabel = on ? 'Pause' : 'Play';
    this.play.replaceChildren(svg(on ? '<path d="M8 5v14M16 5v14"/>' : '<path d="M7 4l12 8-12 8z" fill="currentColor"/>'));
  }

  /** The space bar stops and starts the film, the arrows go five seconds back and forth. */
  private readonly key = (e: KeyboardEvent) => {
    if (this.root.hidden || e.target instanceof HTMLSelectElement) return;
    const step = e.code === 'ArrowLeft' ? -5 : e.code === 'ArrowRight' ? 5 : 0;
    if (step) { this.t = clamp(this.t + step, 0, this.rec.length); this.film.seek(this.t); }
    else if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) this.run(!this.playing);
    else return;
    e.preventDefault();
    this.quiet = 0;
  };

  /** How fast time passes in the film, 0 while it stands. */
  get pace() {
    return this.playing && !this.held ? this.speed : 0;
  }

  /** Advances the playback and puts the glider in its place. */
  update(dt: number) {
    if (this.pace) this.t = Math.min(this.rec.length, this.t + dt * this.speed);
    if (this.playing && this.t >= this.rec.length) this.run(false);
    this.rec.restore(this.t, this.s);
    if (!this.held) this.bar.value = String(this.t);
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
    removeEventListener('keydown', this.key);
    this.rec.restore(this.rec.length, this.s);
    this.root.remove();
  }
}

