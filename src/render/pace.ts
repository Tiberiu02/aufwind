/**
 * Holds the pace of the pictures. Learns how often the screen refreshes, aims at a new picture for
 * every refresh, and finds the sharpest resolution that still fits.
 */
import { clamp } from '../core/math';

/** Down to this share of the resolution the time for a picture may be so many ms, or one refresh of the screen if that is longer. */
export type Step = [share: number, ms: number];
/** Speed comes first; below 0.7 only what keeps the game above about 70 pictures a second counts. */
const DESK: Step[] = [[0.7, 0], [0.5, 14.2]];
/** @param full physical pixels per page pixel. The small screen is close to the eye: there a sharp picture is worth more than the last pictures a second. */
export const hand = (full: number): Step[] => [[0.85, 0], [Math.min(0.85, Math.max(0.6, 1.5 / full)), 15.5], [Math.min(0.8, Math.max(0.45, 1.1 / full)), 25]];
/** Share of the graphics time that does not depend on the resolution, roughly. */
const FIXED = 0.35;

const cost = (s: number) => FIXED + (1 - FIXED) * s * s;

export class Pace {
  /** Time between two refreshes of the screen, ms. */
  refresh = 1000 / 60;
  /** Current share of the full resolution. */
  scale = 1;
  auto = true;
  /** About 60 pictures a second are enough; saves the battery. */
  saver = false;
  /** Pictures a second over the last moment. */
  fps = 60;

  private readonly gaps: number[] = [];
  private known = false;
  private slower = 0;
  private lastBeat = -1;
  private beats = 0;
  private began = -1;
  private lastDraw = -1e9;
  private idle = false;

  private time = 0;
  private count = 0;
  private late = 0;
  private cpuSum = 0;
  private calm = 0;
  /** The last resolution that was too much, and when to try it again. */
  private ceiling = 9;
  private retry = 0;
  private wait = 8000;
  private clock = 0;
  private before = 0;
  private futile = 0;
  /** Where the reductions began, and how long to leave things alone when they were in vain. */
  private from = 1;
  private rest = 0;
  private pause = 40000;

  steps = DESK;
  /** On a screen with 120 refreshes: an even 60 sharp pictures rather than 90 blurred ones. */
  halves = false;
  private halved = false;
  private again = 0;
  private patience = 60000;

  /** Every so many refreshes a picture is due. */
  private get every() {
    return this.saver ? Math.max(1, Math.floor(17.4 / this.refresh)) : this.halved ? 2 : 1;
  }

  private step_(s: number) {
    return this.steps.find(([to]) => s > to + 0.001) ?? this.steps[this.steps.length - 1];
  }
  /** Nothing more to be had from a smaller picture. */
  get lowest() {
    return this.scale <= this.least + 0.02;
  }
  private get least() {
    return this.steps[this.steps.length - 1][0];
  }

  /** Time for one picture, ms. */
  get target() {
    return this.refresh * this.every;
  }

  /** Call at every refresh; tells whether to draw now. The first moments only listen, to learn the screen's rhythm. */
  beat(now: number): boolean {
    const gap = now - this.lastBeat;
    if (this.lastBeat < 0) { this.began = now; this.lastBeat = now; return false; }
    this.lastBeat = now;
    if (gap > 2 && gap < 60) this.learn(gap);
    if (++this.beats < 22 && now - this.began < 450) return false;
    if (now - this.lastDraw < (this.every - 0.5) * this.refresh) return false;
    this.lastDraw = now;
    return true;
  }

  private learn(gap: number) {
    const g = this.gaps;
    g.push(gap);
    if (g.length < (this.known ? 90 : 16)) return;
    g.sort((a, b) => a - b);
    const c = g[Math.floor(g.length * 0.12)];
    g.length = 0;
    if (!this.known || c < this.refresh * 0.87) { this.refresh = c; this.known = true; this.slower = 0; return; }
    if (c < this.refresh * 1.2) { this.refresh += (c - this.refresh) * 0.25; this.slower = 0; return; }
    // Slower than before: a busy machine, or another screen, or a power saver? Only believe it when there is little to do.
    this.slower = this.idle ? this.slower + 1 : 0;
    if (this.slower >= 3) { this.refresh = c; this.slower = 0; }
  }

  private even = 0;
  private broke = false;
  /**
   * How far everything moves on for this picture, ms. The clocks of browsers are coarse or tremble and now and
   * then a picture comes late, but the eye sees every uneven step: so small differences are spread over the next
   * tenth of a second, and after a break the motion goes on as if nothing had been.
   * @param ms time since the last picture
   */
  step(ms: number) {
    this.even ||= this.target;
    if (ms > 250) {
      if (this.broke) this.even = 100; // no break but a very slow machine
      this.broke = true;
      return this.even;
    }
    this.broke = false;
    this.even += (clamp(ms, 0, this.even * 3) - this.even) * (1 - Math.exp(-this.even / 110));
    return this.even;
  }

  /** Forget what was learned about this machine's limits, after the quality or the window changed. */
  reset(scale = this.scale) {
    this.scale = scale;
    this.even = 0;
    this.halved = false; this.again = 0; this.patience = 60000;
    this.ceiling = 9; this.wait = 8000; this.retry = 0; this.before = 0; this.futile = 0; this.rest = 0; this.pause = 40000; this.calm = 0;
    this.time = this.count = this.late = this.cpuSum = 0;
  }

  /**
   * After every picture.
   * @param ms time since the last picture
   * @param cpu the processor's part of it
   * @param gpu typical time the graphics card needs, 0 if the browser does not tell
   * @returns true if the resolution changed
   */
  drawn(ms: number, cpu: number, gpu: number): boolean {
    if (ms > 250) { this.time = this.count = this.late = this.cpuSum = 0; return false; }
    const target = this.target;
    this.time += ms; this.count++; this.clock += ms; this.cpuSum += cpu;
    if (ms > target * 1.5) this.late++;
    if (this.time < 700 || this.count < 12) return false;
    const mean = this.time / this.count, late = this.late / this.count, own = this.cpuSum / this.count;
    this.fps = 1000 / mean;
    this.time = this.count = this.late = this.cpuSum = 0;
    this.idle = gpu > 0 ? gpu < mean * 0.5 && own < mean * 0.5 : own < mean * 0.25;
    if (!this.auto) return false;
    const old = this.scale, limit = Math.max(target, this.step_(old)[1]);
    if (this.rest > this.clock) return false;
    if (this.halves && this.share(gpu, mean, late)) return this.scale !== old;
    if (gpu > 0) this.byCard(gpu / limit, late, limit === target); else this.byPace(mean / limit, late);
    return this.scale !== old;
  }

  /** Every refresh, or every second one? @returns whether that has changed */
  private share(gpu: number, mean: number, late: number) {
    if (this.saver || this.refresh > 9.5) return false;
    const load = gpu > 0 ? gpu / this.refresh : mean / this.refresh;
    if (!this.halved) {
      if (load < (gpu > 0 ? 0.97 : 1.12) || (this.scale > 0.9 && load < 1.2)) return false;
      this.halved = true;
      this.again = this.clock + this.patience;
      this.patience = Math.min(600000, this.patience * 2);
      this.ceiling = 9;
      this.set(1);
    } else if (gpu > 0 && load < 0.72 && late < 0.05 && this.scale > 0.97 && this.clock > this.again) this.halved = false;
    else return false;
    this.calm = 0;
    return true;
  }

  /** The graphics card says how long it works. */
  private byCard(load: number, late: number, strict: boolean) {
    const s = this.scale;
    if (load > 0.97 || (strict && late > 0.12 && load > 0.86)) {
      this.calm = 0;
      this.lower(load, 0.88);
      return;
    }
    this.calm = late < 0.05 ? this.calm + 1 : 0;
    // Cards slow their clock when there is little to do and then look busier than they are, so after a while just try.
    if (s < 1 && (load < 0.88 ? this.calm >= 2 : this.calm >= 14)) this.raise(load);
  }

  /** Only the rhythm of the pictures tells. */
  private byPace(slow: number, late: number) {
    const s = this.scale;
    if (this.before > 0) {
      // Did the last reduction help? If not, something else sets the pace.
      this.futile = slow > this.before * 0.96 ? this.futile + 1 : 0;
      this.before = 0;
      if (this.futile >= 2) { this.futile = 0; this.rest = this.clock + this.pause; this.pause = Math.min(600000, this.pause * 2); this.set(this.from); return; }
    }
    if (slow > 1.12) {
      this.calm = 0;
      if (!this.futile) this.from = s;
      this.lower(slow, 1);
      if (this.scale < s) this.before = slow;
      return;
    }
    this.calm = late < 0.04 ? this.calm + 1 : 0;
    if (s < 1 && this.calm >= 5) this.raise(0.86);
  }

  private lower(load: number, aim: number) {
    const s = this.scale, floor = this.step_(s)[0];
    if (s <= this.least) return;
    // solve the rough cost model for the wanted load, but go in moderate steps
    const want = Math.sqrt(Math.max(0, (cost(s) * aim) / load - FIXED) / (1 - FIXED));
    this.ceiling = s;
    this.retry = this.clock + this.wait;
    this.wait = Math.min(90000, this.wait * 1.7);
    this.set(Math.max(floor, clamp(want, s * 0.8, s * 0.95)));
  }

  private raise(load: number) {
    const s = this.scale, next = Math.min(1, s + 0.05);
    if (next >= this.ceiling - 0.001) {
      if (this.clock < this.retry) return;
      this.ceiling = 9;
    } else if (load * (cost(next) / cost(s)) > 0.99 && this.calm < 14) return;
    this.calm = 0;
    this.set(next);
  }

  private set(s: number) {
    s = Math.round(clamp(s, this.least, 1) * 100) / 100;
    if (Math.abs(s - this.scale) >= 0.015) this.scale = s;
  }
}
