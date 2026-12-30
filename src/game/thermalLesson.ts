/** Teaches how to climb: finds a good thermal, puts the pilot in front of it, and coaches the circles. */
import { DEG, clamp, wrapPi } from '../core/math';
import type { Thermal, Weather } from '../sim/weather';
import type { Session } from './session';

interface Ground { heightAt(x: number, z: number): number }

/** A strong thermal near `from`, awake for the whole lesson; null where the day has none. */
export function lessonThermal(w: Weather, from: { x: number; z: number }): Thermal | null {
  const far = (q: Thermal) => Math.hypot(q.x - from.x, q.z - from.z), room = (q: Thermal) => q.top - q.ground;
  const q = w.thermals.filter((t) => room(t) > 750 && far(t) < 9000).sort((a, b) => far(a) - Math.min(room(a), 1900) * 5 - far(b) + Math.min(room(b), 1900) * 5)[0];
  if (!q) return null;
  q.duty = 0.97; q.period = Math.max(q.period, 2400); q.offset = q.period * 0.25 - w.t;
  q.strength = clamp(q.strength, 5, 6.5); q.radius = Math.max(q.radius, 140);
  return q;
}

/** Where the lesson begins: in front of the thermal, a little to one side, with plenty of room below. */
export function lessonStart(w: Weather, ground: Ground, q: Thermal, from: { x: number; z: number }) {
  const y = Math.min(q.top - 620, Math.max(q.ground + 300, ground.heightAt(q.x, q.z) + 260)), ln = w.lean(q, y), cx = q.x + ln.x, cz = q.z + ln.z;
  let best = { x: cx, z: cz, heading: 0, room: -1e9 };
  for (let k = 0; k < 16; k++) {
    // coming from the side of the launch when there is a choice, and never from behind a hill
    const a = Math.atan2(from.x - cx, -(from.z - cz)) + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 0.39, side = a + Math.PI / 2;
    const x = cx + Math.sin(a) * 430 + Math.sin(side) * 45, z = cz - Math.cos(a) * 430 - Math.cos(side) * 45;
    let room = 1e9;
    for (let t = 0; t <= 1; t += 0.2) room = Math.min(room, y - ground.heightAt(x + (cx - x) * t, z + (cz - z) * t));
    if (room > best.room + 60) best = { x, z, heading: a + Math.PI, room };
    if (room > 200) break;
  }
  return { x: best.x, y: Math.max(y, y + 150 - best.room), z: best.z, heading: best.heading };
}

const GAIN = 150;

export class ThermalLesson {
  /** The rising air can be seen. */
  show = true;
  /** Over: from here on it is an ordinary flight. */
  done = false;
  private step = 0;
  private t = 0;
  private low = Infinity;
  private side = 1;
  private turned = 0;
  private last = 0;
  private straight = 0;
  private text = '';
  private held = 0;
  /** The last circle: where it went around, and how it climbed. */
  private readonly ring: { x: number; z: number; a: number }[] = [];
  private total = 0;

  constructor(private readonly weather: Weather, readonly thermal: Thermal, private readonly touch: () => boolean, private readonly altitude: (m: number) => string) {}

  get axis() {
    const l = this.weather.lean(this.thermal, this.y);
    return { x: this.thermal.x + l.x, z: this.thermal.z + l.z };
  }
  private y = 0;

  /** @returns the line to show, or null when the ordinary hints should speak */
  update(dt: number, s: Session): string | null {
    const g = s.g, T = this.touch();
    this.y = g.pos[1];
    this.t += dt;
    this.held += dt;
    if (s.over || s.phase !== 'fly') return null;
    if (s.agl < 90) { this.done = true; return null; } // landing comes first
    const c = this.axis, dx = c.x - g.pos[0], dz = c.z - g.pos[2], away = Math.hypot(dx, dz), d = wrapPi(g.heading - this.last);
    const ahead = away > 1 ? (Math.sin(g.heading) * dx - Math.cos(g.heading) * dz) / away : 0; // 1: straight towards the middle
    this.last = g.heading;
    this.turned += d; this.total += d;
    this.straight = Math.abs(d) < 5 * DEG * dt ? this.straight + dt : 0;
    if (!this.ring.length || Math.abs(this.total - this.ring[this.ring.length - 1].a) > 0.2) {
      this.ring.push({ x: g.pos[0], z: g.pos[2], a: this.total });
      while (this.ring.length > 32) this.ring.shift();
    }
    const next = () => { this.step++; this.t = 0; this.turned = 0; this.held = 9; };
    const turn = this.side > 0 ? (T ? 'pull the right side down' : 'hold D or →') : T ? 'pull the left side down' : 'hold A or ←';
    if (this.step === 0) {
      if (away > this.thermal.radius * 0.62 || s.vario < 0.3) return this.t < 6 ? 'Warm air rises here: watch the golden streaks. Fly into them' : `Fly into the rising air, ${Math.round(away / 10) * 10} m to go`;
      this.side = Math.cos(g.heading) * dx + Math.sin(g.heading) * dz > 0 ? 1 : -1;
      next();
    }
    switch (this.step) {
      case 1:
        if (Math.abs(this.turned) > 60 * DEG) { this.side = Math.sign(this.turned); next(); }
        else if (away > this.thermal.radius * 1.5) { this.step = 0; this.t = 7; }
        return `The vario beeps: the air lifts you. Now circle to the ${this.side > 0 ? 'right' : 'left'}: ${turn}`;
      case 2:
        if (Math.abs(this.turned) > 2 * Math.PI) { this.low = g.pos[1]; next(); }
        else if (this.straight > 2.5 || away > 260) { this.step = away > 200 ? 0 : 1; this.t = 7; this.turned = 0; }
        return 'Keep the turn going. A full circle should take about fifteen seconds';
      case 3: case 4: {
        const gain = g.pos[1] - this.low, going = this.coach(away, ahead);
        if (gain > GAIN) { this.low = g.pos[1]; this.show = this.step > 3; next(); }
        const up = gain > 15 ? `${this.altitude(gain)} higher. ` : '';
        if (this.step === 4 && this.t < 7) return `${this.altitude(GAIN)} higher! Now without the streaks. Fast, high beeps mean strong lift`;
        return up + going;
      }
      case 5:
        if (this.t > 9) next();
        return 'That is how it is done. Under every fresh white cloud there is a column like this one';
      case 6:
        if (this.t > 10) { this.done = true; this.show = false; }
        return 'Climb to the cloud, glide to the next one, or follow the arrow to the landing field';
      default: return null;
    }
  }

  /** What to do with the circle right now: open it where the lift grows, tighten it where it fades. */
  private coach(away: number, ahead: number): string {
    const r = this.ring, c = this.axis;
    let i = r.length - 1;
    while (i > 0 && Math.abs(r[r.length - 1].a - r[i].a) < 2 * Math.PI) i--;
    let x = 0, z = 0;
    for (let k = i; k < r.length; k++) { x += r[k].x; z += r[k].z; }
    const n = r.length - i, off = Math.hypot(c.x - x / n, c.z - z / n);
    let now = 'Well centred. Keep circling like this';
    if (away > 230) now = 'You have left the lift. Turn back towards it';
    else if (this.straight > 2.5) now = 'Do not stop turning, or you fly out of the lift';
    else if (off > 38) now = ahead > 0.45 ? 'The lift gets stronger here: open the turn for a moment' : ahead < -0.45 ? 'The lift fades here: turn tighter' : 'Keep circling';
    if (now !== this.text && this.held > 1.6) { this.text = now; this.held = 0; }
    return this.text;
  }
}
