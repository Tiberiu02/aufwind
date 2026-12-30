/**
 * One flight, from standing on launch to standing on the landing field. Owns the glider and
 * decides which rules apply: legs on the ground, wing in the air, or a combination of both
 * while running.
 */
import { DEG, G, approach, clamp, clamp01, damp, lerp, smoothstep } from '../core/math';
import { HANG } from '../render/canopy';
import { Glider, STRIPS, type GliderInput } from '../sim/glider';
import type { Weather } from '../sim/weather';
import type { WingSpec } from '../sim/wings';
import type { GeoFrame, LatLon } from '../world/geo';

export type Phase = 'ready' | 'inflate' | 'run' | 'fly' | 'runout' | 'landed' | 'crashed' | 'water' | 'tree' | 'line';

export interface PilotInput extends GliderInput {
  /** Run / launch button. */
  launch: boolean;
}

export interface Ground {
  heightAt(x: number, z: number): number;
  isWater(x: number, z: number): boolean;
  /** Something solid at this position? */
  obstacle(x: number, y: number, z: number, r: number): 'tree' | 'house' | 'line' | null;
}

export interface Stats {
  duration: number;
  maxAlt: number;
  gain: number;
  maxClimb: number;
  maxSink: number;
  maxSpeed: number;
  maxG: number;
  track: number;
  distance: number;
  collapses: number;
  /** Landing. */
  touchVs: number;
  touchGs: number;
  toTarget: number;
}

export interface TrackPoint {
  t: number;
  x: number;
  y: number;
  z: number;
  climb: number;
}

/** Hang point above the soles when standing. */
export const STAND = 1.32;
/** Longest step of the flight model, s. */
const STEP = 1 / 200;

export class Session {
  readonly g: Glider;
  phase: Phase = 'ready';
  /** Seconds in the current phase, and since take-off. */
  phaseTime = 0;
  flightTime = 0;
  time = 0;
  heading: number;
  /** Speed over the ground along the heading while on foot. */
  runSpeed = 0;
  canopyPitch = 0;
  inflation = 0.12;
  rough = 0;
  readonly stats: Stats = { duration: 0, maxAlt: 0, gain: 0, maxClimb: 0, maxSink: 0, maxSpeed: 0, maxG: 1, track: 0, distance: 0, collapses: 0, touchVs: 0, touchGs: 0, toTarget: 0 };
  readonly track: TrackPoint[] = [];
  /** Smoothed instruments. */
  vario = 0;
  varioAvg = 0;
  groundSpeed = 0;
  course = 0;
  glideRatio = 0;
  agl = 0;
  /** Wind at the pilot. */
  readonly wind = new Float64Array(3);
  launchAlt = 0;
  assist = false;
  readonly launchPos: { x: number; z: number };
  readonly target: { x: number; z: number };
  onEvent: (e: 'inflate' | 'run' | 'takeoff' | 'touchdown' | 'landed' | 'crash' | 'collapse' | 'reopen' | 'stall') => void = () => {};

  private windAge = 1;
  private readonly feet = { x: 0, y: 0, z: 0 };
  private vy = 0;
  private offGround = 0;
  private still = 0;
  private wasCollapsed = false;
  private wasStalled = false;
  private lowPoint = Infinity;
  private trackTimer = 0;
  private readonly w0 = new Float64Array(3);
  private readonly w1 = new Float64Array(3);
  private readonly w2 = new Float64Array(3);
  private readonly tb = new Float64Array(3);
  private readonly force = new Float64Array(3);
  private readonly tip = new Float64Array(3);
  private pitchNow = 0;
  /** Share of the weight that the wing carries on foot, and the brake that helps with the take-off. */
  private carried = 0;
  private liftOff = 0;
  private bankNow = 0;
  /** Knees bending as the legs take the weight, m, and how fast. */
  private dip = 0;
  private dipSpeed = 0;
  /** What is left of a sideways or backwards touchdown, m/s. */
  private readonly slip = { x: 0, z: 0 };
  private flare = 0;
  private readonly eased: PilotInput = { brakeL: 0, brakeR: 0, shift: 0, bar: 0, launch: false };
  private glideAvg = { d: 0, h: 0 };

  constructor(
    readonly wing: WingSpec,
    readonly weather: Weather,
    readonly ground: Ground,
    readonly geo: GeoFrame,
    launch: LatLon & { heading: number },
    landing: LatLon,
  ) {
    this.g = new Glider(wing);
    const p = geo.toLocal(launch);
    this.launchPos = p;
    this.target = geo.toLocal(landing);
    this.heading = launch.heading * DEG;
    this.placeOnGround(p.x, p.z);
    this.canopyPitch = this.layAngle();
  }

  private placeOnGround(x: number, z: number) {
    this.feet.x = x; this.feet.z = z;
    this.feet.y = this.ground.heightAt(x, z);
    this.launchAlt = this.feet.y;
    this.vy = 0;
    this.g.setAttitude(this.heading, 0, 0);
    this.syncBody();
  }

  /** Re-seat on the terrain, e.g. after finer elevation has loaded. */
  settle() {
    if (this.phase !== 'ready') return;
    this.placeOnGround(this.feet.x, this.feet.z);
  }

  /** Another place to start from, while the wing still lies on the ground. */
  stand(x: number, z: number) {
    if (this.phase !== 'ready') return;
    this.launchPos.x = x; this.launchPos.z = z;
    this.placeOnGround(x, z);
    this.canopyPitch = this.layAngle();
  }

  /** Start in the air, for practice and for the menu backdrop. */
  startAirborne(x: number, y: number, z: number, heading: number) {
    this.g.reset(x, y, z, heading);
    this.weather.windAt(x, y, z, this.wind);
    for (let k = 0; k < 3; k++) this.g.vel[k] += this.wind[k]; // already drifting with the air
    this.heading = heading;
    this.canopyPitch = 0;
    this.inflation = 1;
    this.launchAlt = y;
    this.enter('fly');
  }

  /** Height of the centre of mass above the soles. */
  private get bodyHeight() {
    return STAND - (this.g.pilotY + HANG) - this.dip;
  }

  private syncBody() {
    const p = this.g.pos;
    p[0] = this.feet.x; p[1] = this.feet.y + this.bodyHeight; p[2] = this.feet.z;
  }

  /** The canopy on the ground behind the pilot: angle back from vertical. */
  layAngle() {
    const L = this.g.lineLength, p = this.g.pos, bx = p[0] - Math.sin(this.heading) * L, bz = p[2] + Math.cos(this.heading) * L;
    const dy = this.ground.heightAt(bx, bz) - (p[1] + this.g.pilotY + HANG);
    return clamp(Math.PI / 2 - Math.asin(clamp(dy / L, -0.9, 0.9)), 0.5, 2.2);
  }

  /** Slope of the ground across the wing that lies behind the pilot; right side up is positive. */
  get layRoll() {
    const L = this.g.lineLength, p = this.g.pos, s = Math.sin(this.heading), c = Math.cos(this.heading), bx = p[0] - s * L, bz = p[2] + c * L, W = this.g.arcRadius * Math.sin(this.g.arcHalf) * 0.75;
    return clamp(Math.atan2(this.ground.heightAt(bx + c * W, bz + s * W) - this.ground.heightAt(bx - c * W, bz - s * W), 2 * W), -0.6, 0.6);
  }

  private enter(p: Phase) {
    this.phase = p;
    this.phaseTime = 0;
  }

  /** Wind from ahead where the pilot stands, m/s; negative from behind. */
  get headwind() {
    return this.wind[2] * Math.cos(this.heading) - this.wind[0] * Math.sin(this.heading);
  }

  get airborne() {
    return this.phase === 'fly';
  }
  get over() {
    return this.phase === 'landed' || this.phase === 'crashed' || this.phase === 'water' || this.phase === 'tree' || this.phase === 'line';
  }

  /** Advance by real time `dt`. */
  update(dt: number, inp: PilotInput) {
    dt = Math.min(dt, 0.1);
    this.time += dt;
    this.phaseTime += dt;
    const g = this.g;
    g.forgiving = this.assist;
    this.weather.update(dt, g.pos[0], g.pos[1] + 5, g.pos[2]);
    // Eddies take a good second to pass; more than some ninety looks a second would be wasted.
    this.windAge += dt;
    if (this.windAge > 0.0105) { this.windAge = 0; this.sampleWind(); }
    // Equal steps that add up to exactly this picture's time: leftovers would make the ground judder at high frame rates.
    const n = Math.max(1, Math.ceil(dt / STEP - 0.1)), h = dt / n;
    for (let i = 0; i < n; i++) {
      if (this.phase === 'fly') this.stepAir(h, inp);
      else if (!this.over) this.stepGround(h, inp);
    }
    if (this.over) this.collapseOnGround(dt);
    this.instruments(dt);
  }

  // ------------------------------------------------------------------ air

  private sampleWind() {
    const g = this.g, w = this.weather, S = STRIPS;
    const p = g.pos;
    const cy = g.canopyY;
    g.toWorld(0, cy, 0, this.tip);
    const cx = p[0] + this.tip[0], cyy = p[1] + this.tip[1], cz = p[2] + this.tip[2];
    const half = g.flatSpan * 0.36;
    g.toWorld(half, 0, 0, this.tip);
    w.windAt(cx, cyy, cz, this.w0);
    w.windAt(cx - this.tip[0], cyy - this.tip[1], cz - this.tip[2], this.w1);
    w.windAt(cx + this.tip[0], cyy + this.tip[1], cz + this.tip[2], this.w2);
    const agl = Math.max(0, p[1] - this.ground.heightAt(p[0], p[2]));
    const sigma = w.sigmaAt(p[0], p[1], p[2], agl) * smoothstep(-1, 12, agl) * (this.assist ? 0.55 : 1);
    this.rough = sigma;
    for (let i = 0; i < S; i++) {
      const s = ((i + 0.5) / S) * 2 - 1;
      const a = s < 0 ? this.w1 : this.w2, t = Math.min(1.35, Math.abs(s) / 0.72);
      g.toWorld(g.sx[i], g.sy[i], g.sz[i], this.tip);
      w.turbulenceAt(p[0] + this.tip[0], p[1] + this.tip[1], p[2] + this.tip[2], sigma, this.tb);
      for (let k = 0; k < 3; k++) g.windS[i * 3 + k] = this.w0[k] + (a[k] - this.w0[k]) * t + this.tb[k];
    }
    w.windAt(p[0], p[1], p[2], this.wind);
    w.turbulenceAt(p[0], p[1], p[2], sigma * 0.7, this.tb);
    for (let k = 0; k < 3; k++) g.windP[k] = this.wind[k] + this.tb[k];
  }

  private stepAir(dt: number, inp: PilotInput) {
    const g = this.g;
    g.power = 1;
    g.updateControls(this.assist ? this.easeFlare(inp, dt) : inp, dt);
    g.step(dt, this.weather.density(g.pos[1]));
    this.canopyPitch = damp(this.canopyPitch, 0, 6, dt);
    this.inflation = damp(this.inflation, 1, 5, dt);
    this.touchTips(dt);
    const hangY = g.pos[1] + g.pilotY + HANG;
    const gy = this.ground.heightAt(g.pos[0], g.pos[2]);
    const feetY = hangY - STAND;
    if (feetY <= gy) { this.touchdown(gy); return; }
    if (this.phaseTime > 1.5) {
      const o = this.ground.obstacle(g.pos[0], hangY - 0.5, g.pos[2], 0.7);
      if (o) this.hit(o === 'house' ? 'crashed' : o);
    }
  }

  /**
   * Relaxed flying: with both brakes held near the ground, feed them in the way a good pilot
   * does: round out so that the sink fades with the height, hold the wing just above the ground
   * while it slows down, and sit down when the speed is gone.
   */
  private easeFlare(inp: PilotInput, dt: number): PilotInput {
    const m = Math.min(inp.brakeL, inp.brakeR), g = this.g, e = this.eased;
    if (this.liftOff > 0) {
      this.liftOff = Math.max(0, this.liftOff - 0.16 * dt);
      e.brakeL = Math.max(inp.brakeL, this.liftOff); e.brakeR = Math.max(inp.brakeR, this.liftOff); e.shift = inp.shift; e.bar = inp.bar; e.ears = inp.ears;
      return e;
    }
    if (m < 0.3 || this.agl > 8 || this.flightTime < 4) { this.flare = Math.min(m, g.brakeL, g.brakeR); return inp; }
    const v = g.vel, gs = Math.hypot(v[0], v[2]) + 0.01, k = 5 / gs, x = g.pos[0] + v[0] * k, z = g.pos[2] + v[2] * k;
    const rise = clamp((this.ground.heightAt(x, z) - this.ground.heightAt(g.pos[0], g.pos[2])) / 5, 0, 0.4) * gs; // uphill the ground comes up as well
    const hold = lerp(-0.5, 0.3, smoothstep(0.6, 0.8, (g.airspeed * 3.6) / g.spec.trimSpeed));
    const sink = rise - (this.agl - hold) * 0.5; // wanted vertical speed
    // The brakes set the load on the wing, and the load changes the vertical speed.
    const load = 1 + clamp((sink - v[1]) * 0.3, -0.25, 0.45);
    this.flare = clamp(this.flare + clamp((load - g.gLoad) * 5, -0.25, 2.4) * dt, 0.15, Math.min(1, m * 1.5));
    e.brakeL = Math.min(1, this.flare + inp.brakeL - m); e.brakeR = Math.min(1, this.flare + inp.brakeR - m); e.shift = inp.shift; e.bar = 0; e.ears = 0;
    return e;
  }

  /** A wingtip brushing the hillside folds that side. */
  private touchTips(dt: number) {
    const g = this.g;
    for (const i of [0, 2, STRIPS - 3, STRIPS - 1]) {
      g.toWorld(g.sx[i], g.sy[i], g.sz[i], this.tip);
      const y = g.pos[1] + this.tip[1];
      if (y > g.pos[1] + 9) continue;
      const over = this.ground.heightAt(g.pos[0] + this.tip[0], g.pos[2] + this.tip[2]) - y;
      if (over > 0) g.infl[i] = Math.max(0, g.infl[i] - 6 * dt);
    }
  }

  private touchdown(gy: number) {
    const g = this.g;
    const e = 3, x = g.pos[0], z = g.pos[2];
    const sx = (this.ground.heightAt(x + e, z) - this.ground.heightAt(x - e, z)) / (2 * e);
    const sz = (this.ground.heightAt(x, z + e) - this.ground.heightAt(x, z - e)) / (2 * e);
    const l = 1 / Math.sqrt(1 + sx * sx + sz * sz);
    const vn = -(-g.vel[0] * sx + g.vel[1] - g.vel[2] * sz) * l; // speed into the ground
    const gs = Math.hypot(g.vel[0], g.vel[2]);
    this.stats.touchVs = Math.max(0, vn);
    this.stats.touchGs = gs;
    this.stats.toTarget = Math.hypot(x - this.target.x, z - this.target.z);
    this.feet.x = x; this.feet.y = gy; this.feet.z = z;
    this.vy = 0;
    const slope = Math.acos(l) / DEG;
    if (this.ground.isWater(x, z)) { this.hit('water'); return; }
    const o = this.ground.obstacle(x, gy + 1.2, z, 0.5);
    if (o) { this.hit(o === 'house' ? 'crashed' : o); return; }
    const limit = this.assist ? 7.5 : 5.2;
    if (vn > limit || gs > (this.assist ? 15 : 12.5) || (slope > 52 && vn > 2.5) || Math.abs(g.bank) > 1.05) { this.hit('crashed'); return; }
    this.onEvent('touchdown');
    // Run on the way the pilot faces; a drift to the side or backwards is caught in a step or two.
    this.heading = g.heading;
    const dx = Math.sin(this.heading), dz = -Math.cos(this.heading);
    this.runSpeed = Math.max(0, g.vel[0] * dx + g.vel[2] * dz);
    this.slip.x = g.vel[0] - dx * this.runSpeed; this.slip.z = g.vel[2] - dz * this.runSpeed;
    this.pitchNow = g.pitch;
    this.bankNow = g.bank;
    this.dip = 0;
    this.dipSpeed = Math.min(vn, 5);
    this.still = 0;
    this.offGround = 0;
    this.syncBody();
    this.enter('runout');
  }

  private hit(p: Phase) {
    const g = this.g;
    this.stats.touchVs ||= Math.max(0, -g.vel[1]);
    this.stats.touchGs ||= Math.hypot(g.vel[0], g.vel[2]);
    this.stats.toTarget = Math.hypot(g.pos[0] - this.target.x, g.pos[2] - this.target.z);
    const f = this.feet, floor = this.ground.heightAt(g.pos[0], g.pos[2]);
    f.x = g.pos[0]; f.z = g.pos[2];
    f.y = p === 'tree' || p === 'line' ? g.pos[1] - this.bodyHeight : Math.max(floor, g.pos[1] - this.bodyHeight);
    this.heading = g.heading;
    this.runSpeed = 0;
    // Slides on over the grass or into the water; a wall throws the pilot back, and down it goes.
    const k = p === 'crashed' || p === 'water' ? (f.y > floor + 1 ? -0.25 : 1) : 0;
    this.slip.x = g.vel[0] * k; this.slip.z = g.vel[2] * k;
    this.vy = 0;
    this.enter(p);
    this.onEvent('crash');
  }

  // ------------------------------------------------------------------ ground

  private stepGround(dt: number, inp: PilotInput) {
    const g = this.g, f = this.feet;
    const into = smoothstep(1.5, 5, this.headwind); // in wind one takes off with speed in hand, or the slope comes back
    // Relaxed: where no wind helps, a little brake as soon as the wing carries lifts the pilot off his feet earlier. It is let up again in the air.
    this.liftOff = this.assist && inp.launch && this.phase === 'run' ? 0.3 * smoothstep(0.35, 0.65, this.carried) * (1 - into) : 0;
    g.updateControls({ ...inp, brakeL: Math.max(inp.brakeL, this.liftOff), brakeR: Math.max(inp.brakeR, this.liftOff), bar: 0, ears: 0 }, dt);
    this.heading += ((inp.brakeR - inp.brakeL) * 0.8 + inp.shift * 0.35) * dt * smoothstep(0.2, 3, this.runSpeed + 0.6);
    const dx = Math.sin(this.heading), dz = -Math.cos(this.heading);
    const e = 1.2;
    const rise = (this.ground.heightAt(f.x + dx * e, f.z + dz * e) - this.ground.heightAt(f.x - dx * e, f.z - dz * e)) / (2 * e);
    const incl = Math.atan(rise);
    const air = this.phase !== 'ready';
    // Relaxed: after a hop on a flat launch the legs run on by themselves, unless both brakes say otherwise.
    const hop = this.assist && this.phase === 'runout' && this.flightTime > 0 && this.flightTime < 7 && this.phaseTime < 5 && Math.min(inp.brakeL, inp.brakeR) < 0.4;
    const go = inp.launch || hop;

    if (this.phase === 'ready') {
      this.canopyPitch = approach(this.canopyPitch, this.layAngle(), 1.5 * dt);
      this.inflation = damp(this.inflation, 0.12, 1.5, dt);
      this.runSpeed = damp(this.runSpeed, 0, 6, dt);
      if (go) { this.enter('inflate'); this.onEvent('inflate'); }
    }

    // ---- wing
    let up = 0, pull = 0;
    if (air) {
      const v = this.runSpeed;
      // Over an edge the pilot leaves the ground instead of following it down.
      g.vel[0] = dx * v + this.slip.x; g.vel[1] = this.offGround > 0 ? this.vy : Math.max(this.vy, v * rise); g.vel[2] = dz * v + this.slip.z;
      const rx = g.vel[0] - g.windP[0], ry = g.vel[1] - g.windP[1], rz = g.vel[2] - g.windP[2];
      const fwd = rx * dx + rz * dz;
      const gamma = Math.atan2(-ry, Math.max(0.5, fwd)); // descent angle through the air
      this.pitchNow = damp(this.pitchNow, clamp(0.1 - 0.035 * into - gamma, -0.55, 0.3) * smoothstep(0, 2, fwd), 5, dt);
      // The wing overhead leans the way it is steered, and leaves the ground like that.
      this.bankNow = damp(this.bankNow, ((g.brakeR - g.brakeL) * 0.22 + g.shift * 0.08) * smoothstep(2, 6, fwd) * clamp01(1 - this.canopyPitch * 2), 4, dt);
      g.setAttitude(this.heading, this.pitchNow, this.bankNow);
      g.power = this.inflation * clamp01(1.15 - Math.abs(this.canopyPitch) / 0.9);
      g.infl.fill(1); g.att.fill(1);
      g.probe(this.weather.density(f.y), this.force);
      const k = fwd > 0 ? 1 : 0;
      up = Math.max(0, this.force[1]) * k;
      pull = clamp((this.force[0] * dx + this.force[2] * dz) * k, -0.5 * g.weight, 0.18 * g.weight);

      // ---- raising the canopy and keeping it overhead
      if (this.phase === 'inflate') {
        if (go) {
          // only air from ahead lifts the cloth; with the wind behind it stays down
          const rate = lerp(this.assist ? 0.55 : 0.55 * clamp01((fwd + 0.2) / 1.6), 1.25, clamp01(fwd / 6)) * (0.55 + 0.75 * Math.sin(Math.min(1.5, this.canopyPitch)));
          this.canopyPitch = Math.max(0, this.canopyPitch - rate * dt);
          this.inflation = damp(this.inflation, 1, 2.6, dt);
          if (this.canopyPitch < 0.04) { this.enter('run'); this.onEvent('run'); }
        } else {
          this.canopyPitch = Math.min(this.layAngle(), this.canopyPitch + 1.3 * dt);
          this.inflation = damp(this.inflation, 0.12, 2, dt);
          if (this.canopyPitch >= this.layAngle() - 0.02 && this.phaseTime > 0.6) this.enter('ready');
        }
      } else {
        const hold = fwd > (this.assist ? 2 : 3.2) && !(this.phase === 'runout' && this.still > 0.9);
        if (hold) {
          this.canopyPitch = damp(this.canopyPitch, 0.03 * Math.sin(this.time * 2.1), 3, dt);
          this.inflation = damp(this.inflation, 1, 4, dt);
        } else {
          this.canopyPitch = Math.min(this.layAngle(), this.canopyPitch + lerp(0.15, 1.5, clamp01(this.canopyPitch * 1.5)) * dt);
          this.inflation = damp(this.inflation, 0.14, 0.9, dt);
        }
      }
    }

    // ---- legs
    const W = g.weight, support = (this.carried = clamp01(up / W));
    // the more the wing carries, the longer the strides
    const top = this.phase === 'inflate' ? 2.6 : 6.1 + 1.6 * clamp01(-rise * 1.6) + 2.4 * support;
    let a: number;
    if (go && air) a = Math.max(clamp((top - this.runSpeed) * 2.4, 0, 4.4) * (1 - 0.6 * support), this.assist ? 1.5 * smoothstep(0.1, 0.3, support) : 0); // relaxed legs never tire
    else a = -clamp(this.runSpeed * 2.6, 0, this.phase === 'runout' ? 4.2 : 3.4) * (1 - 0.35 * support);
    if (air) {
      a += pull / g.mass;
      // the slope pushes to the extent that the pilot still stands on it
      if (go || support > 0.3) a -= G * Math.sin(incl) * 0.5 * (1 - support) * Math.cos(incl);
    }
    this.runSpeed = clamp(this.runSpeed + a * dt, 0, 16);

    // ---- move; the ground can only push
    this.slip.x = damp(this.slip.x, 0, 5, dt); this.slip.z = damp(this.slip.z, 0, 5, dt);
    f.x += (dx * this.runSpeed + this.slip.x) * dt;
    f.z += (dz * this.runSpeed + this.slip.z) * dt;
    this.dipSpeed -= (this.dip * 60 + this.dipSpeed * 11) * dt;
    this.dip = Math.min(0.34, this.dip + this.dipSpeed * dt);
    const gy = this.ground.heightAt(f.x, f.z);
    this.vy += (up / g.mass - G) * dt;
    f.y += this.vy * dt;
    if (f.y <= gy) {
      f.y = gy;
      this.vy = Math.max(this.vy, this.runSpeed * rise);
      this.offGround = 0;
    } else this.offGround += dt;
    this.syncBody();

    const lifted = this.phase === 'run' ? this.offGround > 0.16 && f.y - gy > 0.12 : this.phase === 'runout' && this.offGround > (go ? 0.2 : 0.5) && f.y - gy > (go ? 0.15 : 0.7);
    if (lifted && support > 0.35 && this.dip < 0.06) {
      g.vel[0] = dx * this.runSpeed + this.slip.x; g.vel[1] = this.vy; g.vel[2] = dz * this.runSpeed + this.slip.z;
      g.w.fill(0);
      const first = this.flightTime === 0;
      this.enter('fly');
      if (first) this.launchAlt = f.y;
      this.lowPoint = g.pos[1];
      this.onEvent('takeoff');
      return;
    }
    if (this.phase === 'run' && !go && this.runSpeed < 0.6 && this.phaseTime > 1) { this.enter('runout'); this.still = 0; }
    if (this.phase === 'runout') {
      this.still = this.runSpeed < 0.35 && !go ? this.still + dt : 0;
      if (this.still > 2.2) {
        const near = Math.hypot(f.x - this.launchPos.x, f.z - this.launchPos.z) < 160 && f.y > this.launchAlt - 40;
        if (this.flightTime < 2 || (this.flightTime < 25 && near)) {
          // never really left: lay the wing out again and try once more
          this.enter('ready');
          this.runSpeed = 0;
          this.flightTime = 0;
        } else {
          this.enter('landed');
          this.onEvent('landed');
        }
      }
    }
    if (air && this.ground.isWater(f.x, f.z) && f.y <= gy + 0.01) this.hit('water');
  }

  /** After the flight the canopy sinks to the ground. */
  private collapseOnGround(dt: number) {
    const caught = this.phase === 'tree' || this.phase === 'line'; // the cloth stays up in the branches
    const t = caught ? 0.62 : this.phase === 'landed' ? this.layAngle() : this.layAngle() * 0.92;
    this.canopyPitch = approach(this.canopyPitch, t, dt * lerp(0.35, 1.6, clamp01(Math.abs(this.canopyPitch) * 1.5)));
    this.inflation = damp(this.inflation, 0.12, 1.3, dt);
    this.runSpeed = 0;
    const f = this.feet, k = dt / (1 + 1.75 * dt);
    const roof = this.ground.obstacle(f.x, f.y + 0.3, f.z, 0.2) === 'house';
    if (roof || !this.ground.obstacle(f.x + this.slip.x * k, f.y + 0.8, f.z + this.slip.z * k, 0.4)) { f.x += this.slip.x * k; f.z += this.slip.z * k; }
    this.slip.x = damp(this.slip.x, 0, 3.5, dt); this.slip.z = damp(this.slip.z, 0, 3.5, dt);
    if (!caught) {
      const floor = this.ground.heightAt(f.x, f.z);
      this.vy = Math.max(-6, this.vy - G * dt);
      if (f.y < floor + 0.3) { f.y = damp(f.y, floor, 6, dt); this.vy = 0; } else if (roof) this.vy = 0; else f.y = Math.max(floor, f.y + this.vy * dt); // finer terrain may still arrive
    }
    this.dip = damp(this.dip, 0, 5, dt);
    this.g.vel.fill(0);
    this.g.w.fill(0);
    this.g.setAttitude(this.heading, damp(this.g.pitch, 0, 3, dt), damp(this.g.bank, 0, 3, dt));
    this.syncBody();
    this.g.brakeL = damp(this.g.brakeL, 0.2, 2, dt);
    this.g.brakeR = damp(this.g.brakeR, 0.2, 2, dt);
  }

  // ------------------------------------------------------------------ instruments

  private instruments(dt: number) {
    const g = this.g, s = this.stats, v = g.vel;
    const vs = this.phase === 'fly' ? v[1] : 0;
    this.vario = damp(this.vario, vs, 3.2, dt);
    this.varioAvg = damp(this.varioAvg, vs, 0.12, dt);
    const gs = this.phase === 'fly' ? Math.hypot(v[0], v[2]) : this.runSpeed;
    this.groundSpeed = damp(this.groundSpeed, gs, 2.5, dt);
    if (gs > 0.8) this.course = Math.atan2(v[0], -v[2]);
    this.agl = Math.max(0, g.pos[1] - this.bodyHeight - this.ground.heightAt(g.pos[0], g.pos[2]));
    const k = Math.exp(-dt / 9);
    this.glideAvg.d = this.glideAvg.d * k + gs * dt;
    this.glideAvg.h = this.glideAvg.h * k - vs * dt;
    this.glideRatio = this.glideAvg.h > 0.3 ? Math.min(99, this.glideAvg.d / this.glideAvg.h) : Infinity;

    if (this.phase === 'fly') {
      this.flightTime += dt;
      s.duration = this.flightTime;
      s.track += gs * dt;
      s.maxAlt = Math.max(s.maxAlt, g.pos[1]);
      this.lowPoint = Math.min(this.lowPoint, g.pos[1]);
      s.gain = Math.max(s.gain, g.pos[1] - this.lowPoint);
      if (this.flightTime > 4) {
        s.maxClimb = Math.max(s.maxClimb, this.vario);
        s.maxSink = Math.min(s.maxSink, this.vario);
        s.maxG = Math.max(s.maxG, g.gLoad);
      }
      s.maxSpeed = Math.max(s.maxSpeed, gs);
      s.distance = Math.max(s.distance, Math.hypot(g.pos[0] - this.launchPos.x, g.pos[2] - this.launchPos.z));
      const c = g.collapsed > 0.12, st = g.stalled > 0.5;
      if (c && !this.wasCollapsed) { s.collapses++; this.onEvent('collapse'); }
      if (!c && this.wasCollapsed) this.onEvent('reopen');
      if (st && !this.wasStalled) this.onEvent('stall');
      this.wasCollapsed = c;
      this.wasStalled = st;
    }
    this.trackTimer -= dt;
    if (this.trackTimer <= 0 && (this.flightTime > 0 || this.phase !== 'ready') && !this.over) {
      this.trackTimer = 1;
      this.track.push({ t: this.time, x: g.pos[0], y: g.pos[1], z: g.pos[2], climb: this.varioAvg });
    }
  }
}
