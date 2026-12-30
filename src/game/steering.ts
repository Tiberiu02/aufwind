/**
 * What the pilot's hands and hips do when the player asks for a turn with a key, a stick or by
 * tilting. Holding a brake at a fixed depth would wind the glider up into a spiral dive, so a
 * real pilot feeds it in and eases off to keep the bank. This does the same.
 */
import { clamp, clamp01, damp, lerp } from '../core/math';

/** What the pilot feels of the wing. */
export interface Feel {
  /** Bank to the right in radians, and how fast it changes. */
  readonly bank: number;
  readonly roll: number;
  /** Rate of climb, m/s. */
  readonly climb: number;
  /** 0..1: the brake on that side (-1 left, 1 right) goes soft because that half is about to stall. */
  soft(side: number): number;
}
/** Standing on the ground. */
export const LEVEL: Feel = { bank: 0, roll: 0, climb: 0, soft: () => 0 };

/**
 * How pilots stay in a thermal: they widen the turn while the lift gets better and tighten it as
 * it fades, so every circle moves towards the core. The seat of the pants does the measuring.
 */
export class Centring {
  private now = 0;
  private before = 0;
  private mean = 0;
  /** Returns how much to tighten the turn, radians of bank. */
  update(dt: number, climb: number) {
    this.now = damp(this.now, climb, 3, dt);
    this.before = damp(this.before, this.now, 1, dt);
    this.mean = damp(this.mean, this.now, 0.12, dt);
    return clamp((this.now - this.mean) * 0.04 - (this.now - this.before) * 0.4, -0.24, 0.24);
  }
}

export class Steering {
  readonly out = { left: 0, right: 0, shift: 0 };
  private hold = 0;
  private exit = 0;
  private give = 0;

  /**
   * @param ask -1 (left) .. 1 (right)
   * @param hard a steep turn, which becomes a spiral dive when it is held
   * @param tighten from `Centring`
   */
  update(dt: number, ask: number, hard: boolean, g: Feel, tighten = 0) {
    const { bank, roll } = g;
    const o = this.out, on = Math.abs(ask) > 0.02;
    o.left = o.right = o.shift = 0;
    if (on) {
      this.hold += dt;
      this.exit = Math.min(5, this.hold * 4);
    } else {
      this.hold = 0;
      const level = Math.abs(bank) < 0.07 && Math.abs(roll) < 0.1;
      this.exit = Math.max(0, this.exit - dt * (level ? 1.5 : 0.5));
      if (this.exit === 0) return o;
    }
    let u: number;
    if (on) {
      // A tap corrects the course, holding leads into the bank that is good for circling.
      const want = ask * (hard ? lerp(0.62, 1.15, clamp01(this.hold / 3)) : lerp(0.36, 0.58, clamp01((this.hold - 0.6) / 1.8)))
        + (hard ? 0 : ask * tighten * clamp01((this.hold - 3) / 3));
      u = want * 1.35 + (want - bank) * 1.6 - roll * 0.6;
    } else {
      // Rolling out: the outside hand levels the wing and catches the swing to the other side.
      u = clamp(-(bank * 0.8 + roll * 2.6), -0.75, 0.75) * clamp01(this.exit / 1.5);
    }
    u = clamp(u, -1, 1);
    o.shift = u;
    const side = u < 0 ? -1 : 1;
    this.give = damp(this.give, clamp01((g.soft(side) - 0.05) * 5), 8, dt);
    const b = Math.abs(u) * (hard ? 0.7 : 0.44) * (1 - 0.7 * this.give);
    if (u < 0) o.left = b; else o.right = b;
    return o;
  }

  /** The player turns with the brakes themselves. When they let go, `update` rolls out as after a key, or the wing would swing over to the other side and back. */
  handed(dt: number) {
    this.hold = 0;
    this.exit = Math.min(5, this.exit + dt * 4);
  }

  reset() {
    this.hold = this.exit = this.give = 0;
  }
}

/**
 * Relaxed flying with the brake handles: the deeper the pull the steeper the turn, but past that
 * bank the inside hand eases off, so the glider does not wind up into a spiral dive.
 * Changes `hands` (left and right pull, weight shift) in place.
 */
export function easeHands(hands: { left: number; right: number; shift: number }, { bank, roll }: Feel, tighten = 0) {
  const diff = hands.right - hands.left, side = Math.sign(diff);
  if (!side) return;
  const over = bank * side - (0.3 + 0.42 * Math.abs(diff) + tighten) + roll * side * 0.9; // in time, or the bank swings back and forth before it settles
  const f = clamp(1 - over / 0.22, 0.05, 1);
  if (side > 0) hands.right = hands.left + diff * f; else hands.left = hands.right - diff * f;
  if (hands.shift * bank > 0) hands.shift *= f;
}
