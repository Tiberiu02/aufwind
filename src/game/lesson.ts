/** Guidance during a flight: a full first lesson, or just the essentials. */
import { DEG, wrapPi } from '../core/math';
import type { Session } from './session';

export class Lesson {
  private step = 0;
  private t = 0;
  private turned = 0;
  private last = 0;
  private flared = false;
  private slow = 0;

  /** @param fresh whether this player has never landed yet
   *  @param next what the arrow in the instrument points to */
  constructor(private readonly full: boolean, private readonly fresh: boolean, private readonly coastal: boolean, private readonly touch: () => boolean, private readonly kmh: (ms: number) => string, private readonly next = 'landing field') {}

  /** Returns the line to show right now. */
  update(dt: number, s: Session): string {
    const T = this.touch(), g = s.g;
    this.t += dt;
    if (s.over) return '';
    if (s.phase === 'ready' && s.headwind < -1.4) return `The wind comes from behind, ${this.kmh(-s.headwind)}. ${s.assist ? 'Run as hard as you can' : 'The wing hardly comes up: wait for a lull, or choose another wind'}`;
    if (s.phase === 'ready') return T ? 'Hold the button below to run and pull up the wing' : 'Hold the space bar to run and pull up the wing';
    if (s.phase === 'inflate') return 'Keep running while the wing comes up';
    if (s.phase === 'run') return s.stats.duration > 0 ? '' : 'Run! Keep going until your feet leave the ground';
    if (s.phase === 'runout' && s.flightTime < 7) return T ? 'Not high enough yet. Hold the button and keep running' : 'Not high enough yet. Hold the space bar and keep running';
    if (s.phase === 'runout') return s.runSpeed > 1.5 ? '' : 'Well done. Stand still to finish the flight, or run again to take off';
    // ---- close to the ground the landing always comes first
    const field = Math.hypot(g.pos[0] - s.target.x, g.pos[2] - s.target.z);
    const landing = this.coastal ? field < 170 : field < 900 || s.flightTime > 60; // not while still skimming the slope after take-off
    if (s.flightTime > 12 && s.agl < (landing ? 55 : 6) && s.phase === 'fly') {
      const down = s.vario < 0.6;
      if (s.agl < (s.assist ? 5.5 : 1.7) && down) { this.flared = true; return T ? 'Now! Pull both sides all the way down' : 'Now! Hold S or ↓ to pull both brakes'; }
      if (s.agl < 16 && down) return 'Fly straight, hands up, legs down';
      const w = s.wind, ws = Math.hypot(w[0], w[2]);
      if (ws > 1.2 && down && (this.full || !this.flared)) {
        const off = Math.abs(wrapPi(g.heading - Math.atan2(-w[0], w[2])));
        if (off > 1.1) return 'Turn into the wind for the landing: the wind arrow should point down at you';
      }
      if (this.full && down) return s.assist ? 'Pull both brakes fully when you are about as high as a room' : 'Pull both brakes fully when your feet are as high as a table';
    }
    if (!this.full) {
      const t = s.flightTime;
      if (!this.fresh || t < 1.5 || t > 21) return '';
      if (t < 10) return T ? 'Pull one side of the screen down to turn, both sides to slow down' : 'A and D turn, S slows down, W speeds up, C changes the camera';
      return t < 13 ? '' : `The arrow in the instrument points to the ${this.next}. ${this.coastal ? 'To stay up, fly along the slope' : 'To stay up, circle where the vario beeps'}`;
    }

    const next = () => { this.step++; this.t = 0; this.turned = 0; this.last = g.heading; };
    this.turned += wrapPi(g.heading - this.last);
    this.last = g.heading;
    switch (this.step) {
      case 0: if (s.flightTime > 2.5) next(); return 'You are flying';
      case 1: if ((this.t > 5 && s.agl > 45) || this.t > 16) next(); return 'Let go of everything. The glider flies straight by itself, away from the slope';
      case 2: if (this.turned > 40 * DEG) next(); return T ? 'Pull the right side of the screen down a little to turn right' : 'Press D or → to turn right';
      case 3: if (this.turned < -40 * DEG) next(); return T ? 'Now the left side' : 'Now press A or ← to turn left';
      case 4: if (this.t > 1 && g.airspeed < 8.7 && Math.min(g.brakeL, g.brakeR) > 0.25) { this.slow = g.airspeed; next(); } return T ? 'Pull both sides halfway down to slow the glider' : 'Hold S or ↓ to pull both brakes and slow down';
      case 5: if (this.t > 5) next(); return `Good. You were down to ${this.kmh(this.slow)}. Let go again`;
      case 6: if (this.t > 9) next(); return 'The big number on the instrument is your climb or sink. Green means the air is lifting you';
      case 7: if (this.t > 9) next(); return 'Warm air rises over sunny slopes and under fresh white clouds. When the vario beeps, circle there';
      case 8: if (this.t > 9) next(); return 'The arrow next to “arrive” points to the landing field. The number is the height you will have left there';
      default: return '';
    }
  }
}
