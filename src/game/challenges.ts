/** Things to try at every site, each with a bronze, silver and gold medal, and the judge who watches the flight for them. */
import { DEG, clamp } from '../core/math';
import type { Session } from './session';
import type { Site } from './sites';

export type ChallengeId = 'rings' | 'race' | 'spot' | 'climb' | 'xc' | 'low' | 'tricks';
/** 0 none, 1 bronze, 2 silver, 3 gold. */
export type Medal = 0 | 1 | 2 | 3;
export const MEDALS = ['', 'Bronze', 'Silver', 'Gold'] as const;

export interface Challenge {
  id: ChallengeId;
  name: string;
  how: string;
  /** What bronze, silver and gold ask for; the race sets its own times when the course is laid out. */
  levels: [number, number, number];
  /** Less is better. */
  less?: boolean;
  /** Has its own course to start on; the others count on every flight. */
  course?: boolean;
  unit: 'rings' | 'time' | 'metres' | 'height' | 'points' | 'xc';
}

/** Down a mountain, and along a slope that is flown in the wind. */
export const ringCount = (s: Site) => (soaring(s) ? 12 : 24);

/** Flown in the wind that blows up a slope, without height to spare or thermals. */
export const soaring = (s: Site) => s.launch.altitude - s.landing.altitude < 450 && s.conditions.thermals < 0.3;

const round = (v: number, to: number) => Math.max(to, Math.round(v / to) * to);

export function challengesFor(s: Site): Challenge[] {
  const drop = s.launch.altitude - s.landing.altitude, soar = soaring(s);
  const top = soar ? clamp(drop * 1.2, 60, 240) : clamp((s.conditions.base - s.launch.altitude) * 0.75 * clamp(s.conditions.thermals + 0.35, 0.6, 1), 200, 1300);
  return [
    { id: 'rings', name: 'Rings', how: soar ? '12 rings along the slope, in the air that lifts you' : '24 rings down the mountain, close to the slope', levels: soar ? [5, 8, 11] : [12, 18, 23], course: true, unit: 'rings' },
    { id: 'race', name: 'Race to goal', how: 'Around two turnpoints to the landing field', levels: [0, 0, 0], less: true, course: true, unit: 'time' },
    { id: 'spot', name: 'Spot landing', how: 'Touch down close to the middle of the target', levels: [25, 8, 2], less: true, unit: 'metres' },
    { id: 'climb', name: 'Climb', how: soar ? 'Gain height in the wind over the slope' : 'Gain height in thermals', levels: soar ? [round(top * 0.3, 10), round(top * 0.6, 10), round(top, 10)] : [round(top * 0.15, 50), round(top * 0.45, 50), round(top, 50)], unit: 'height' },
    { id: 'xc', name: 'Cross-country', how: soar ? 'Up and down the coast: a point for every kilometre over up to three turning points' : 'Fly far, cloud to cloud: a point for every kilometre over up to three turning points, more for a triangle', levels: soar ? [3, 6, 12] : [6, 15, 30], unit: 'xc' },
    { id: 'low', name: 'Low pass', how: 'Fly less than 12 m above the ground, away from launch', levels: soar ? [800, 2500, 6000] : [250, 800, 2000], unit: 'metres' },
    { id: 'tricks', name: 'Tricks', how: 'Wingovers, steep circles and spirals, well above the ground', levels: [300, 1000, 3000], unit: 'points' },
  ];
}

export function medalFor(c: { levels: readonly number[]; less?: boolean }, v: number | null): Medal {
  if (v === null || !Number.isFinite(v)) return 0;
  for (let i = 2; i >= 0; i--) if (c.less ? c.levels[i] > 0 && v <= c.levels[i] : v >= c.levels[i]) return (i + 1) as Medal;
  return 0;
}

/** Times for the race, s, from the length of its course and the speed of an ordinary wing. */
export const raceLevels = (length: number): [number, number, number] => [length / 7, length / 9, length / 11];

export interface Feat {
  /** What to call it, and what it was worth. */
  name: string;
  points: number;
  chain: number;
}

/** Watches for low passes and tricks. */
export class Judge {
  /** Metres flown close to the ground, all together and in this pass. */
  low = 0;
  pass = 0;
  points = 0;
  chain = 0;
  private lowFor = 0;
  private idle = 0;
  private side = 0;
  private peak = 0;
  private swing = 0;
  private swingAge = 99;
  private turned = 0;
  private bankSum = 0;
  private sinkSum = 0;
  private steps = 0;
  private last = 0;

  update(dt: number, s: Session): Feat | null {
    const g = s.g;
    if (s.phase !== 'fly') { this.pass = 0; this.lowFor = 0; return null; }
    const v = Math.hypot(g.vel[0], g.vel[2]), away = Math.hypot(g.pos[0] - s.launchPos.x, g.pos[2] - s.launchPos.z) > 120;
    if (s.agl < 12 && v > 5 && s.flightTime > 12 && away) {
      this.lowFor += dt;
      if (this.lowFor > 0.8) { this.low += v * dt; this.pass += v * dt; }
    } else if (s.agl > 15 || v <= 5) { this.lowFor = 0; this.pass = 0; }
    return this.tricks(dt, s);
  }

  private tricks(dt: number, s: Session): Feat | null {
    const g = s.g, bank = g.bank / DEG;
    this.idle += dt;
    this.swingAge += dt;
    if (this.idle > 9) this.chain = 0;
    if (g.collapsed > 0.12 || g.stalled > 0.5 || s.agl < 60) { this.chain = 0; this.side = this.peak = this.swing = this.turned = this.steps = this.bankSum = this.sinkSum = 0; this.last = g.heading; return null; }
    let feat: Feat | null = null;

    // ---- wingovers: from one side over to the other
    const side = bank > 12 ? 1 : bank < -12 ? -1 : 0;
    if (side && side !== this.side) {
      // the last swing is complete
      if (this.side && this.peak > 38) {
        if (this.swing > 38 && this.swingAge < 7) feat = this.award(this.peak > 62 && this.swing > 62 ? 'High wingover' : 'Wingover', (this.peak + this.swing) * 0.9);
        this.swing = this.peak; this.swingAge = 0;
      } else if (this.side) this.swing = 0;
      this.side = side; this.peak = 0;
    }
    if (side) this.peak = Math.max(this.peak, Math.abs(bank));

    // ---- full circles, steep ones and spirals
    const d = Math.atan2(Math.sin(g.heading - this.last), Math.cos(g.heading - this.last));
    this.last = g.heading;
    if (Math.sign(d) !== Math.sign(this.turned) && Math.abs(d) > 1e-4) this.turned = this.bankSum = this.sinkSum = this.steps = 0;
    this.turned += d; this.bankSum += Math.abs(bank); this.sinkSum -= g.vel[1]; this.steps++;
    if (Math.abs(this.turned) >= 2 * Math.PI) {
      const b = this.bankSum / this.steps, sink = this.sinkSum / this.steps;
      if (sink > 7) feat = this.award('Spiral', 60 + sink * 6);
      else if (b > 32) feat = this.award('Steep circle', b);
      this.turned = this.bankSum = this.sinkSum = this.steps = 0;
    }
    return feat;
  }

  /** Tricks in a row count for more. */
  private award(name: string, base: number): Feat {
    this.idle = 0;
    const points = Math.round((base * (1 + 0.25 * Math.min(8, this.chain))) / 5) * 5;
    this.chain++;
    this.points += points;
    return { name, points, chain: this.chain };
  }
}
