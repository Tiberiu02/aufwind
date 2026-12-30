/** Smooth flight out of single moments that come late, unevenly, and not all. */
import { clamp, damp, lerp, wrapPi } from '../core/math';
import type { Moment } from './wire';

/** Moments kept, and how many of the last ones tell how unevenly they come. */
const KEEP = 48;
/** How fast a correction fades, 1/s. */
const EASE = 3.5;

export class Track {
  private list: Moment[] = [];
  /** How much later than written each one came, on this clock against his, ms. */
  private lags: number[] = [];
  /** Shown this much later than now, on his clock, ms. */
  private lag = 0;
  private gap = 66;
  private readonly gaps: number[] = [];
  /** How much faster (below 0) or slower time runs there at the moment, to get closer to the delay that is needed. */
  private pace = 0;
  private last = 0;
  /** What is still left of a correction, so that nothing jumps. */
  private readonly off = { p: [0, 0, 0], v: [0, 0, 0], q: [0, 0, 0, 1] };
  private shown = -Infinity;
  private readonly out: Moment;

  constructor(first: Moment, now: number) {
    this.out = { ...first, p: [...first.p], q: [...first.q], v: [...first.v], w: [...first.w], infl: [...first.infl] };
    this.push(first, now);
    this.lag = this.wanted;
  }

  /** The newest one there is. */
  get newest() {
    return this.list[this.list.length - 1];
  }
  /** Seconds since something has come. */
  silent(now: number) {
    return (now - this.last) / 1000;
  }
  /** Milliseconds shown behind what is really happening there, the way included. */
  get delay() {
    return this.lag - Math.min(...this.lags);
  }

  push(m: Moment, now: number) {
    const l = this.list, n = l.length;
    if (n && Math.abs(m.at - l[n - 1].at) > 120000) { this.list = []; this.lags = []; } // his clock has started anew
    let i = this.list.length;
    while (i && this.list[i - 1].at > m.at) i--;
    if (i && this.list[i - 1].at === m.at) return;
    this.last = now;
    if (i === this.list.length && i) {
      // the usual distance between two; a single hole does not count
      this.gaps.push(clamp(m.at - this.list[i - 1].at, 20, 700));
      if (this.gaps.length > 16) this.gaps.shift();
      this.gap = [...this.gaps].sort((x, y) => x - y)[Math.floor(this.gaps.length * 0.75)];
    }
    const known = this.shown > -Infinity && this.list.length > 0, before = known ? this.motion() : null;
    this.list.splice(i, 0, m);
    if (this.list.length > KEEP) this.list.shift();
    this.lags.push(now - m.at);
    if (this.lags.length > KEEP) this.lags.shift();
    if (this.lags.length === 1) this.lag = this.wanted;
    // What is shown may have been a guess. The difference to what is known now fades away.
    if (!before) return;
    const after = this.motion(), o = this.off;
    for (let k = 0; k < 3; k++) { o.p[k] += before.p[k] - after.p[k]; o.v[k] += before.v[k] - after.v[k]; }
    o.q = mul(mul(o.q, before.q), inverse(after.q));
    if (Math.hypot(...o.p) > 45 || before.flight !== after.flight) { o.p.fill(0); o.v.fill(0); o.q = [0, 0, 0, 1]; }
  }

  /** Place and speed of the curve at the moment shown. */
  private motion() {
    const a = pose(this.list, this.shown), b = pose(this.list, this.shown + 5);
    return { p: a.p, q: a.q, flight: a.flight, v: a.p.map((x, k) => clamp((b.p[k] - x) / 0.005, -60, 60)) };
  }

  /** So late that the next moment is nearly always there. */
  private get wanted() {
    const s = [...this.lags].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(s.length * 0.96))] + this.gap + 12;
  }

  /** How it looks now. The object is used again for the next picture. */
  at(now: number, dt: number): Moment {
    // the delay follows the line slowly: time there runs a few hundredths faster or slower, which nobody sees
    const d = this.wanted - this.lag;
    if (Math.abs(d) > 1500) this.lag += d;
    else { this.pace = damp(this.pace, clamp(d / 500, -0.03, 0.1), 4, dt); this.lag += this.pace * 1000 * dt; }
    const t = Math.max(this.shown, now - this.lag);
    this.shown = now - this.lag < this.shown - 2000 ? now - this.lag : t; // his clock may have started anew
    const m = pose(this.list, this.shown, this.out), k = Math.exp(-EASE * dt), o = this.off;
    // like a critically damped spring: neither place nor speed ever jumps
    for (let i = 0; i < 3; i++) { const c = o.v[i] + EASE * o.p[i]; m.p[i] += o.p[i] = (o.p[i] + c * dt) * k; o.v[i] = (o.v[i] - EASE * c * dt) * k; }
    const s = o.q[3] < 0 ? -1 : 1;
    o.q = unit([o.q[0] * s * k, o.q[1] * s * k, o.q[2] * s * k, 1 - (1 - o.q[3] * s) * k]);
    m.q = mul(o.q, m.q) as Moment['q'];
    return m;
  }
}

type Q = number[];
const mul = (a: Q, b: Q): Q => [a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1], a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0], a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3], a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2]];
const inverse = (a: Q): Q => [-a[0], -a[1], -a[2], a[3]];
const unit = (a: Q): Q => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };
/** How fast an attitude changes for a spin in the glider's own axes. */
const change = (q: Q, w: number[]): Q => mul(q, [w[0] / 2, w[1] / 2, w[2] / 2, 0]);

const NUMBERS = ['above', 'brakeL', 'brakeR', 'shift', 'bar', 'ears', 'inflation', 'run', 'vario', 'rough', 'pitch', 'time'] as const;

/** The glider at moment `t` of the one who flies it. After the newest one it goes on a little, and slows down to a halt if nothing more comes. */
export function pose(l: readonly Moment[], t: number, out: Moment = { ...l[0], p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], infl: [] }): Moment {
  let j = l.length - 1;
  while (j > 0 && l[j - 1].at > t) j--;
  const b = l[j], a = l[Math.max(0, j - 1)], late = t - b.at;
  if (late >= 0 || a === b || a.flight !== b.flight || b.at - a.at > 1600) {
    const m = late >= 0 || a === b ? b : a, air = m.phase === 'fly' && !m.paused, s = air ? clamp((t - m.at) / 1000, 0, 60) : 0, go = 0.8 * (1 - Math.exp(-s / 0.8)), turn = 0.3 * (1 - Math.exp(-s / 0.3));
    copy(m, out);
    const c = change(m.q, m.w);
    for (let k = 0; k < 3; k++) out.p[k] = m.p[k] + m.v[k] * go;
    out.above = m.above + m.v[1] * go;
    out.q = unit(m.q.map((x, k) => x + c[k] * turn)) as Moment['q'];
    return out;
  }
  // between two: through both with the speeds they had there
  const H = (b.at - a.at) / 1000, k = clamp((t - a.at) / 1000 / H, 0, 1), k2 = k * k, k3 = k2 * k, h1 = 2 * k3 - 3 * k2 + 1, h2 = (k3 - 2 * k2 + k) * H, h3 = 3 * k2 - 2 * k3, h4 = (k3 - k2) * H, air = a.phase === 'fly' && b.phase === 'fly' && !a.paused && !b.paused;
  copy(k < 0.5 ? a : b, out);
  for (const n of NUMBERS) out[n] = lerp(a[n], b[n], k);
  out.heading = a.heading + wrapPi(b.heading - a.heading) * k;
  for (let i = 0; i < 3; i++) {
    out.p[i] = air ? h1 * a.p[i] + h2 * a.v[i] + h3 * b.p[i] + h4 * b.v[i] : lerp(a.p[i], b.p[i], k);
    out.v[i] = lerp(a.v[i], b.v[i], k); out.w[i] = lerp(a.w[i], b.w[i], k);
  }
  const f = a.q[0] * b.q[0] + a.q[1] * b.q[1] + a.q[2] * b.q[2] + a.q[3] * b.q[3] < 0 ? -1 : 1, ca = change(a.q, a.w), cb = change(b.q, b.w);
  out.q = unit(a.q.map((x, i) => (air ? h1 * x + h2 * ca[i] + f * (h3 * b.q[i] + h4 * cb[i]) : lerp(x, f * b.q[i], k)))) as Moment['q'];
  for (let i = 0; i < a.infl.length; i++) out.infl[i] = lerp(a.infl[i], b.infl[i], k);
  return out;
}

function copy(m: Moment, out: Moment) {
  for (const n of NUMBERS) out[n] = m[n];
  out.at = m.at; out.flight = m.flight; out.phase = m.phase; out.smoke = m.smoke; out.paused = m.paused; out.heading = m.heading;
  for (let i = 0; i < 3; i++) { out.p[i] = m.p[i]; out.v[i] = m.v[i]; out.w[i] = m.w[i]; }
  for (let i = 0; i < 4; i++) out.q[i] = m.q[i];
  for (let i = 0; i < m.infl.length; i++) out.infl[i] = m.infl[i];
}
