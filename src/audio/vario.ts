/** What the instrument says to a rate of climb, m/s: higher and quicker the better the lift, a low tone in heavy sink. */
import { clamp, smoothstep } from '../core/math';

/** Note in Hz. In lift every metre per second is nearly the same interval; far up it flattens so that it never shrieks. A beep that is cut short by sink ends on the lowest note. */
export const note = (climb: number) => (climb > -1.6 ? 540 * 2 ** ((Math.max(0, climb) * 0.3) / (1 + Math.max(0, climb) * 0.06)) : clamp(400 + 24 * climb, 210, 360));
/** Seconds from one beep to the next. */
export const pace = (climb: number) => 0.155 + 0.46 * Math.exp(-climb / 2.6);

export class Vario {
  /** In lift; it takes a little more to start beeping than to go on. */
  up = false;
  private last = -9;
  private since = 0;

  /** The next beep, if it starts before `until`. The gap follows the climb while it lasts, so a sudden lift is not kept waiting. */
  beep(climb: number, now: number, until: number): { at: number; len: number; loud: number } | null {
    this.up = climb > (this.up ? 0.03 : 0.16);
    if (!this.up) return null;
    const p = pace(climb), at = Math.max(now + 0.005, this.last + p);
    if (at > until) return null;
    this.last = at;
    return { at, len: p * 0.5, loud: 0.62 + 0.38 * smoothstep(0, 1.8, climb) };
  }

  /** Loudness of the sink tone, 0..1: it comes in softly below -2.7 m/s and steps back once the pilot has heard it. */
  sink(climb: number, dt: number) {
    const s = smoothstep(2.6, 3.3, -climb);
    this.since = s > 0 ? this.since + dt : Math.max(0, this.since - 3 * dt);
    return s * (1 - 0.6 * smoothstep(2, 5, this.since));
  }
}
