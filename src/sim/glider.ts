/**
 * Paraglider flight dynamics.
 *
 * The canopy is split into strips along its arc. Every strip sees its own airflow (the
 * motion of the whole system, its rotation, and the local wind) and produces its own lift
 * and drag, including flap effect of the brakes, separated flow at high angles of attack
 * and deflation at negative ones. The pilot hangs ~7 m below and adds weight, drag and
 * weight shift. Pendulum stability, adverse yaw, spirals, surges, spins and asymmetric
 * collapses are not scripted: they come out of summing those forces.
 *
 * Body axes: x right, y up (towards the canopy), z backwards. Origin: centre of mass.
 */
import { DEG, G, airDensity, approach, clamp, clamp01, damp, smoothstep } from '../core/math';
import type { WingSpec } from './wings';

export const STRIPS = 14;
/** Strips on either side that fold with big ears. */
const EAR = 2;

export interface GliderInput {
  /** Brake travel, 0 (hands up) to 1 (hands at the seat). */
  brakeL: number;
  brakeR: number;
  /** Weight shift, -1 (left) to 1 (right). */
  shift: number;
  /** Speed bar, 0 to 1. */
  bar: number;
  /** Big ears, 1 = both wingtips pulled in to come down faster. */
  ears?: number;
}

const RHO_REF = airDensity(1000);
const CL_A = 4.9; // section lift slope incl. finite-wing effect, 1/rad
const ALPHA0 = -5 * DEG; // zero-lift angle of the cambered section
const FLAP = 0.17; // angle-of-attack equivalent of full brake, rad
const STALL = 15.2 * DEG;
const STALL_BRAKE = 5.2 * DEG; // brakes lower the stall angle
const STALL_WIDTH = 1.35 * DEG;
const LINES = 7.5;
const ARC_RATIO = 0.79; // projected span / flat span

/** Handling constants, tuned against typical manoeuvre data (see tests/glider.test.ts). */
export const TUNE = {
  /** Share of the yaw-induced speed difference that reaches the lift (a soft wing sheds the rest). */
  yawLift: 0.7,
  yawDamp: 0.008,
  /** Yaw damping that grows with the turn rate; keeps medium turns from winding up. */
  yawDamp2: 0.054,
  /** Share of that damping which is lost when the flow is gone. */
  spin: 0.9,
  rollDamp: 0.018,
  pitchDamp: 0,
  sweep: 0.62,
  shiftArm: 0.2,
  /** Weight shift loads that side's riser and changes the angle of attack there, degrees at full shift. */
  shiftBite: 0,
  /** Extra drag as the canopy deforms under load. */
  loadDrag: 0.025,
  /**
   * Extra angle of attack per radian of flight-path deviation from the steady glide. A rigid
   * pendulum with this geometry has a slowly growing phugoid, which real wings do not show;
   * this supplies the missing heave damping and is zero in any steady glide or turn.
   */
  heave: 0.25,
  /** Lift and drag left in a folded part of the canopy. */
  foldLift: 0.15,
  foldDrag: 0.3,
  /** With one side folded the open half carries everything: the pilot drops to the folded side and the wing banks towards it. Lever, m. */
  foldRoll: 0.8,
  /**
   * A soft wing that flies into rising air is held back for a moment and falls behind the pilot, and
   * it shoots ahead where the lift ends. Drag per radian by which a fresh gust turns the airflow.
   */
  gust: 0.25,
  /** Braking of fast pitching, as when the canopy shoots forward: cloth deforms, lines go slack. */
  pitchDamp2: 0.15,
  /** How much earlier the flow lets go at full brake, rad. */
  lastBrake: 5 * DEG,
};

/** The first glider of every kind has searched for its coefficients; the next flight, and friends on the same wing, need not. */
const solved = new Map<string, Glider>();

export class Glider {
  readonly spec: WingSpec;
  readonly mass: number;
  readonly weight: number;
  /** Geometry of the canopy, metres. */
  readonly flatSpan: number;
  readonly arcRadius: number;
  readonly arcHalf: number;
  readonly lineLength: number;
  readonly chord: number;
  /** Height of canopy centre and of the hang point relative to the centre of mass. */
  readonly canopyY: number;
  readonly pilotY: number;

  // --- state ---
  readonly pos = new Float64Array(3);
  readonly vel = new Float64Array(3);
  /** Body-to-world rotation, x y z w. */
  readonly q = new Float64Array([0, 0, 0, 1]);
  /** Angular velocity in body axes, rad/s. */
  readonly w = new Float64Array(3);
  /** Actual control positions, lagging behind the hands. */
  brakeL = 0;
  brakeR = 0;
  /** Speed of both arms and of the legs on the bar. */
  private readonly limbs = [0, 0, 0];
  shift = 0;
  bar = 0;
  ears = 0;
  /** 1 = inflated, 0 = folded, per strip from left tip to right tip. */
  readonly infl = new Float64Array(STRIPS).fill(1);
  /** Flow attachment per strip, 1 = attached. */
  readonly att = new Float64Array(STRIPS).fill(1);
  readonly alpha = new Float64Array(STRIPS);
  /** Wind at every strip and at the pilot, world axes. Filled by the caller. */
  readonly windS = new Float64Array(STRIPS * 3);
  readonly windP = new Float64Array(3);

  /** 'relaxed' keeps the wing open and stops full stalls, 'real' does not. */
  forgiving = false;
  /** Builds up, for each half, when its brake is released in a stall: the wing pitches forward and flies again. */
  private readonly surge = [0, 0];
  /** Rising air the wing has got used to, m/s. */
  private calm = NaN;
  /** 0..1, how much of the canopy is up and flying. Used while launching and landing. */
  power = 1;

  // --- telemetry ---
  airspeed = 0;
  gLoad = 1;
  alphaMid = 0;
  /** Force on the pilot's body in body axes, m/s2 (for the camera and the body model). */
  readonly acc = new Float64Array(3);
  readonly accWorld = new Float64Array(3);
  liftWorldY = 0;

  // --- strip geometry ---
  readonly sx = new Float64Array(STRIPS);
  readonly sy = new Float64Array(STRIPS);
  readonly sz = new Float64Array(STRIPS);
  readonly sPhi = new Float64Array(STRIPS);
  private readonly sA = new Float64Array(STRIPS);
  private readonly sBrake = new Float64Array(STRIPS);
  private readonly sTwist = new Float64Array(STRIPS);

  private readonly glideTable = new Float64Array(10); // 1/glide for 5 brake and 5 bar settings
  private earSlope = 0;
  private readonly alphaTrim = new Float64Array(STRIPS);
  private readonly alphaBar = new Float64Array(STRIPS);
  private cd0 = 0.02;
  private cdBar = 0;
  private iota0 = 2 * DEG;
  private iotaBar = -4 * DEG;
  private readonly aspectEff: number;
  private readonly inertia = new Float64Array(3);
  private readonly addedMass = new Float64Array(3);
  private readonly cdaPilot: number;
  private readonly cdaLines: number;

  private readonly F = new Float64Array(3);
  private readonly M = new Float64Array(3);
  private readonly vb = new Float64Array(3);
  private readonly wb = new Float64Array(3);
  private readonly tmp = new Float64Array(3);

  constructor(spec: WingSpec) {
    this.spec = spec;
    const { area, aspect } = spec;
    this.flatSpan = Math.sqrt(area * aspect);
    this.chord = area / this.flatSpan;
    this.arcHalf = 1.165; // sin(x)/x = ARC_RATIO
    this.arcRadius = this.flatSpan / 2 / this.arcHalf;
    this.lineLength = (spec.tandem ? 8.1 : LINES) * Math.pow(area / 25.6, 0.35); // lines, risers, and down to the pilot's centre of mass
    this.mass = spec.payload + spec.wingMass;
    this.weight = this.mass * G;

    const air = area * this.chord * 0.075 * 1.1; // air enclosed in the canopy
    const mc = spec.wingMass + air;
    const total = spec.payload + mc;
    const low = this.arcRadius * (1 - Math.sin(this.arcHalf) / this.arcHalf); // the tips hang down, so its centre of mass lies below the middle
    this.pilotY = (-mc * (this.lineLength - low)) / total;
    this.canopyY = this.lineLength + this.pilotY;

    // Strips along the arc, equal flat width, elliptical-ish chord.
    let sum = 0;
    const yc = this.canopyY - this.arcRadius;
    for (let i = 0; i < STRIPS; i++) {
      const s = ((i + 0.5) / STRIPS) * 2 - 1;
      const phi = s * this.arcHalf;
      this.sPhi[i] = phi;
      this.sx[i] = this.arcRadius * Math.sin(phi);
      this.sy[i] = yc + this.arcRadius * Math.cos(phi);
      this.sz[i] = TUNE.sweep * s * s; // swept-back tips give weathercock stability
      const c = Math.sqrt(1 - Math.pow(0.93 * Math.abs(s), 2.4));
      this.sA[i] = c;
      sum += c;
      const a = Math.abs(s);
      this.sBrake[i] = smoothstep(0.02, 0.4, a) * (1 - 0.35 * smoothstep(0.86, 1, a));
      this.sTwist[i] = 0.6 * DEG * a * a; // slight wash-in keeps the tips open
    }
    for (let i = 0; i < STRIPS; i++) this.sA[i] *= area / sum;

    this.aspectEff = aspect * 0.86;
    this.cdaPilot = spec.tandem ? 0.62 : spec.cls.startsWith('EN D') ? 0.24 : 0.34;
    this.cdaLines = 0.0062 * area * (spec.cells < 45 ? 1.1 : 0.9);

    // Added (apparent) mass of the air a light, large canopy drags along, after Lissaman & Brown.
    const b = this.flatSpan * ARC_RATIO, c = this.chord, t = 0.16 * c, arc = this.arcRadius * (1 - Math.cos(this.arcHalf));
    const mz = 0.666 * RHO_REF * (1 + (8 / 3) * (arc / b) ** 2) * t * t * b;
    const mx = 0.267 * RHO_REF * (t * t + 2 * arc * arc) * c;
    const my = 0.785 * RHO_REF * (aspect / (1 + aspect)) * c * c * b;
    this.addedMass.set([mx, my, mz]);

    // Canopy and enclosed air lie along the arc; the pilot is a body of his own.
    const cy = this.canopyY, py = this.pilotY, lever = cy - this.arcRadius, man = 8 * (spec.payload / 90), Ip = spec.payload * py * py;
    let xx = 0, yy = 0;
    for (let i = 0; i < STRIPS; i++) { const m = (mc * this.sA[i]) / area; xx += m * this.sx[i] ** 2; yy += m * this.sy[i] ** 2; }
    this.inertia[0] = Ip + yy + man + mz * cy * cy; // pitch
    this.inertia[1] = xx + 0.75 * man + 0.0555 * RHO_REF * t * t * b ** 3; // yaw
    // Rolling about the middle of the arc moves no air aside; rolling about the centre of mass below it does a little.
    this.inertia[2] = Ip + xx + yy + man + (my * 0.35 + mx) * lever * lever; // roll

    this.calibrate();
  }

  /** Section coefficients. Writes [CL, CD] into `out`. */
  private section(alpha: number, brake: number, att: number, infl: number, bar: number, out: Float64Array, ear = false) {
    const clAtt = CL_A * (alpha - ALPHA0 + FLAP * brake * this.spec.brakeGain);
    const sa = Math.sin(alpha);
    // Kirchhoff: lift lost as the separation point moves forward.
    const k = ((1 + Math.sqrt(att)) / 2) ** 2;
    const kn = (k - 0.25) / 0.75;
    const clPlate = 1.15 * Math.sin(2 * clamp(alpha, -0.8, 1.57));
    let cl = kn * clamp(clAtt, -0.6, 2.4) + (1 - kn) * clPlate;
    let cd =
      this.cd0 + bar * this.cdBar +
      (0.018 * brake + 0.075 * brake * brake) * this.spec.brakeGain +
      (cl * cl) / (Math.PI * this.aspectEff) +
      (1 - att) * (0.1 + 1.75 * sa * sa + 0.35 * brake * smoothstep(0.8, 1, 1 - att)); // a trailing edge pulled down into separated flow is a wall
    if (infl < 1) {
      const d = 1 - infl;
      // folded cloth still catches air: some lift stays, and a lot of drag comes with it
      cl *= TUNE.foldLift + (1 - TUNE.foldLift) * infl;
      cd = cd * infl + d * (ear ? 0.42 : TUNE.foldDrag);
    }
    out[0] = cl;
    out[1] = cd;
  }

  private stallAngle(brake: number) {
    // The last hand's breadth of travel folds the trailing edge down so far that no wing keeps flying.
    return STALL - STALL_BRAKE * brake - TUNE.lastBrake * smoothstep(0.8, 1, brake);
  }

  /** Tangent of the steady glide angle for the current brakes and bar, wings level. */
  private steadySlope() {
    const t = this.glideTable;
    const look = (o: number, x: number) => {
      const f = clamp01(x) * 4, i = Math.min(3, f | 0);
      return t[o + i] + (t[o + i + 1] - t[o + i]) * (f - i);
    };
    return look(0, (this.brakeL + this.brakeR) / 2) + look(5, this.bar) - t[5] + this.earSlope * this.ears;
  }

  /** Sum of aerodynamic force and moment in body axes for the current state. */
  private aero(rho: number, dt: number) {
    const F = this.F, M = this.M, vb = this.vb, wb = this.wb, w = this.w, cc = this.tmp;
    F.fill(0);
    M.fill(0);
    // pulled down by their front lines, the folded tips tip the whole wing a little forward
    const iotaBase = this.iota0 + this.bar * this.iotaBar - this.ears * 2.2 * DEG;
    // The pilot leaning right moves the centre of mass right, i.e. the canopy left of it.
    const sh = this.shift * TUNE.shiftArm * this.spec.shiftGain;
    const load = Math.max(0, this.gLoad - 1);
    const spec = this.spec;
    let aMid = 0, foldL = 0, foldR = 0;
    let heave = 0, gust = 0;
    if (dt > 0) {
      const wm = STRIPS * 1.5 | 0, q = this.q; // wind at mid span
      const up = this.windS[wm + 1];
      this.calm = this.calm === this.calm ? damp(this.calm, up, 1.1, dt) : up;
      gust = TUNE.gust * clamp((up - this.calm) / Math.max(6, this.airspeed), -0.1, 0.12);
      const rx = this.vel[0] - this.windS[wm], ry = this.vel[1] - this.windS[wm + 1], rz = this.vel[2] - this.windS[wm + 2];
      const upY = clamp(1 - 2 * (q[0] * q[0] + q[2] * q[2]), 0.45, 1);
      const dev = Math.atan2(-ry, Math.hypot(rx, rz) + 0.5) - Math.atan(this.steadySlope() / upY);
      heave = TUNE.heave * clamp(dev, -0.6, 0.6);
      for (let k = 0; k < 2; k++) {
        const free = smoothstep(0.45, 0.65, this.soft(k * 2 - 1)) * (1 - smoothstep(0.35, 0.55, k ? this.brakeR : this.brakeL));
        this.surge[k] = clamp(this.surge[k] + (3.7 * free - 1.5) * dt, 0, 1.6);
      }
    }
    for (let i = 0; i < STRIPS; i++) {
      const rx = this.sx[i] - sh, ry = this.sy[i], rz = this.sz[i];
      const phi = this.sPhi[i], sp = Math.sin(phi), cp = Math.cos(phi);
      // wind at the strip in body axes
      this.toBody(this.windS[i * 3], this.windS[i * 3 + 1], this.windS[i * 3 + 2], wb);
      const ux = vb[0] + w[1] * rz - w[2] * ry - wb[0];
      const uy = vb[1] + w[2] * rx - w[0] * rz - wb[1];
      const uz = vb[2] + w[0] * ry - w[1] * rx - wb[2];
      // weight shift also pulls that side's riser down a little: more bite there
      const side = i < STRIPS / 2 ? -1 : 1;
      const iota = iotaBase + this.sTwist[i] - side * this.shift * TUNE.shiftBite * DEG * spec.shiftGain;
      const ci = Math.cos(iota), si = Math.sin(iota);
      // chord direction (forward) and the section normal
      const cx = si * sp, cy = si * cp, cz = -ci;
      const nx = ci * sp, ny = ci * cp, nz = si;
      const vc = ux * cx + uy * cy + uz * cz;
      const vn = ux * nx + uy * ny + uz * nz;
      // The advancing half flies faster in a turn; only part of that turns into extra lift.
      const vq = vc + (1 - TUNE.yawLift) * w[1] * rx * ci;
      const v2 = vq * vq + vn * vn;
      const flow = Math.atan2(-vn, vc);
      let al = flow + heave * cp;
      const surge = this.surge[side < 0 ? 0 : 1];
      if (surge > 0 && al > 8 * DEG) al = Math.max(8 * DEG, al - surge);
      this.alpha[i] = al;
      const brake = (side < 0 ? this.brakeL : this.brakeR) * this.sBrake[i];

      if (dt > 0) this.updateFlow(i, al, brake, v2, rho, dt);

      this.section(al, brake, this.att[i], this.infl[i], this.bar, cc, this.ears > 0.01 && this.ear(i));
      const qS = 0.5 * rho * v2 * this.sA[i] * this.power;
      if (side < 0) foldL += (1 - this.infl[i]) * this.sA[i]; else foldR += (1 - this.infl[i]) * this.sA[i];
      const L = cc[0] * qS, D = (cc[1] + load * TUNE.loadDrag + gust) * qS;
      const ca = Math.cos(flow), sa = Math.sin(flow);
      const fc = L * sa - D * ca; // along the chord, forward
      const fn = L * ca + D * sa; // along the normal
      const fx = fc * cx + fn * nx, fy = fc * cy + fn * ny, fz = fc * cz + fn * nz;
      F[0] += fx; F[1] += fy; F[2] += fz;
      M[0] += ry * fz - rz * fy;
      M[1] += rz * fx - rx * fz;
      M[2] += rx * fy - ry * fx;
      if (i === STRIPS / 2 || i === STRIPS / 2 - 1) aMid += al * 0.5;
    }
    this.alphaMid = aMid;

    // Pilot and lines: plain drag.
    this.toBody(this.windP[0], this.windP[1], this.windP[2], wb);
    this.drag(0, this.pilotY, 0, this.cdaPilot, rho);
    this.drag(0, this.canopyY * 0.45, 0, this.cdaLines * this.power, rho);

    // Residual damping of yaw and roll that strips along a rigid arc under-predict.
    const u = Math.hypot(vb[0] - wb[0], vb[1] - wb[1], vb[2] - wb[2]);
    const qv = 0.5 * rho * u * spec.area * this.flatSpan * this.flatSpan * 0.5 * this.power;
    // Only flow that is attached resists the turn: with one half stalled the wing spins about that side.
    const hold = 1 - TUNE.spin * Math.max(this.soft(-1), this.soft(1));
    M[1] -= qv * spec.turnDamping * (TUNE.yawDamp + TUNE.yawDamp2 * Math.abs(w[1]) * hold) * w[1];
    M[2] -= qv * TUNE.rollDamp * w[2];
    if (foldL !== foldR) M[2] -= ((foldR - foldL) / spec.area) * 2 * TUNE.foldRoll * Math.min(this.weight * 1.5, 0.5 * rho * u * u * spec.area * 0.55) * this.power;
    M[0] -= qv * (TUNE.pitchDamp + TUNE.pitchDamp2 * Math.abs(w[0]) * (5.5 / spec.aspect)) * w[0];
  }

  private drag(rx: number, ry: number, rz: number, cda: number, rho: number) {
    const vb = this.vb, wb = this.wb, w = this.w;
    const ux = vb[0] + w[1] * rz - w[2] * ry - wb[0];
    const uy = vb[1] + w[2] * rx - w[0] * rz - wb[1];
    const uz = vb[2] + w[0] * ry - w[1] * rx - wb[2];
    const k = -0.5 * rho * cda * Math.hypot(ux, uy, uz);
    const fx = k * ux, fy = k * uy, fz = k * uz;
    this.F[0] += fx; this.F[1] += fy; this.F[2] += fz;
    this.M[0] += ry * fz - rz * fy;
    this.M[1] += rz * fx - rx * fz;
    this.M[2] += rx * fy - ry * fx;
  }

  /** Separation and inflation of one strip. */
  private updateFlow(i: number, al: number, brake: number, v2: number, rho: number, dt: number) {
    const as = this.stallAngle(brake) + (this.forgiving ? 5 * DEG : 0);
    const target = 1 / (1 + Math.exp((al - as) / STALL_WIDTH));
    const rate = target < this.att[i] ? 3.6 : 2.2;
    this.att[i] = damp(this.att[i], target, rate, dt);

    if (this.ears > 0.01 && this.ear(i)) { this.infl[i] = Math.min(this.infl[i] + 2 * dt, 1 - this.ears); return; }
    if (this.forgiving) {
      this.infl[i] = damp(this.infl[i], 1, 3, dt);
      return;
    }
    // A cell row stays open while the stagnation point stays below the nose, i.e. alpha is not too low.
    const margin = this.spec.collapseMargin * (1 - 0.42 * this.bar) + 2.5 * brake;
    let ac = this.alphaTrim[i] + (this.alphaBar[i] - this.alphaTrim[i]) * this.bar - margin * DEG;
    // Pulled-in tips are held by their lines and do not drag the rest along; the smaller wing is also harder to fold.
    const next = (k: number) => (this.ears > 0.01 && this.ear(k) ? 1 : this.infl[k]);
    ac -= 2 * DEG * this.ears;
    const nb = Math.min(i > 0 ? next(i - 1) : 1, i < STRIPS - 1 ? next(i + 1) : 1);
    const full = Math.max(i > 0 ? this.infl[i - 1] : 0, i < STRIPS - 1 ? this.infl[i + 1] : 0);
    ac += (1 - nb) * 2.4 * DEG; // a fold spreads
    const q = 0.5 * rho * v2;
    if (al < ac || q < 6) {
      const push = q < 6 ? 0.4 : clamp((ac - al) / (3 * DEG), 0.25, 1.6);
      this.infl[i] = Math.max(0, this.infl[i] - push * 7.5 * dt);
    } else if (al > 40 * DEG) {
      this.infl[i] = damp(this.infl[i], 1 - 0.55 * smoothstep(40 * DEG, 60 * DEG, al), 2.5, dt); // horseshoe in a full stall
    } else if (this.infl[i] < 1) {
      const open = this.spec.reinflate * clamp(q / 60, 0.2, 1.6) * clamp01((al - ac) / (5 * DEG)) * (1 + 1.4 * brake);
      this.infl[i] = Math.min(1, this.infl[i] + open * (0.2 + 0.8 * full) * dt); // air comes in through the openings between the cells
    }
  }

  private ear(i: number) {
    return i < EAR || i >= STRIPS - EAR;
  }

  toBody(x: number, y: number, z: number, out: Float64Array) {
    const q = this.q, qx = -q[0], qy = -q[1], qz = -q[2], qw = q[3];
    const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
    out[0] = x + qw * tx + qy * tz - qz * ty;
    out[1] = y + qw * ty + qz * tx - qx * tz;
    out[2] = z + qw * tz + qx * ty - qy * tx;
  }

  toWorld(x: number, y: number, z: number, out: Float64Array) {
    const q = this.q, qx = q[0], qy = q[1], qz = q[2], qw = q[3];
    const tx = 2 * (qy * z - qz * y), ty = 2 * (qz * x - qx * z), tz = 2 * (qx * y - qy * x);
    out[0] = x + qw * tx + qy * tz - qz * ty;
    out[1] = y + qw * ty + qz * tx - qx * tz;
    out[2] = z + qw * tz + qx * ty - qy * tx;
  }

  /** Move the controls towards the hands at the speed arms and hips can manage. */
  updateControls(input: GliderInput, dt: number) {
    // Brakes pull harder the faster the wing flies; in a spiral no arm holds them deep.
    const q = 0.5 * RHO_REF * this.airspeed * this.airspeed, lim = Math.min(this.forgiving ? 0.86 : 1, 1.15 * Math.pow(100 / Math.max(20, q), 0.8));
    this.brakeL = this.reach(0, this.brakeL, clamp01(input.brakeL) * lim, 3.8, dt);
    this.brakeR = this.reach(1, this.brakeR, clamp01(input.brakeR) * lim, 3.8, dt);
    this.shift = damp(this.shift, clamp(input.shift, -1, 1), 3.2, dt);
    this.bar = this.reach(2, this.bar, clamp01(input.bar), 1.1, dt);
    const ears = input.ears ?? 0;
    this.ears = approach(this.ears, ears, (ears > this.ears ? 1.6 : 0.8) * dt);
  }

  /** Arms and legs speed up, move, and slow down before they get there. */
  private reach(k: number, from: number, to: number, top: number, dt: number) {
    const want = clamp((to - from) * top * 4.2, -top, top), v = (this.limbs[k] = approach(this.limbs[k], want, top * 12 * dt));
    return clamp01(from + v * dt);
  }

  /** Advance the free-flying glider by dt seconds (use small steps, ~1/240 s). */
  step(dt: number, rho: number) {
    const { pos, vel, w, q, F, M, vb, inertia } = this;
    this.toBody(vel[0], vel[1], vel[2], vb);
    this.aero(rho, dt);

    // Gravity in body axes acts on the real mass only; the added mass resists acceleration.
    const m = this.mass;
    const g = this.tmp;
    this.toBody(0, -G, 0, g);
    const p = this.power;
    const mx = this.addedMass[0] * p, my = this.addedMass[1] * p, mz = this.addedMass[2] * p;
    // Momentum of the dragged-along air lives in the rotating frame: d(Mu)/dt + w x (Mu).
    const cx = w[1] * vb[2] - w[2] * vb[1], cy = w[2] * vb[0] - w[0] * vb[2], cz = w[0] * vb[1] - w[1] * vb[0];
    const px = mx * vb[0], py = my * vb[1], pz = mz * vb[2];
    const ax = (F[0] + m * g[0] + mx * cx - (w[1] * pz - w[2] * py)) / (m + mx);
    const ay = (F[1] + m * g[1] + my * cy - (w[2] * px - w[0] * pz)) / (m + my);
    const az = (F[2] + m * g[2] + mz * cz - (w[0] * py - w[1] * px)) / (m + mz);
    this.acc[0] = ax - g[0]; this.acc[1] = ay - g[1]; this.acc[2] = az - g[2];
    this.gLoad = Math.hypot(this.acc[0], this.acc[1], this.acc[2]) / G;
    this.toWorld(ax, ay, az, this.accWorld);
    this.toWorld(F[0], F[1], F[2], g);
    this.liftWorldY = g[1];
    vel[0] += this.accWorld[0] * dt;
    vel[1] += this.accWorld[1] * dt;
    vel[2] += this.accWorld[2] * dt;

    const [Ix, Iy, Iz] = inertia;
    const wx = w[0], wy = w[1], wz = w[2];
    w[0] += ((M[0] - (Iz - Iy) * wy * wz) / Ix) * dt;
    w[1] += ((M[1] - (Ix - Iz) * wz * wx) / Iy) * dt;
    w[2] += ((M[2] - (Iy - Ix) * wx * wy) / Iz) * dt;
    const wl = Math.hypot(w[0], w[1], w[2]);
    if (wl > 7) { const k = 7 / wl; w[0] *= k; w[1] *= k; w[2] *= k; }
    this.rotate(w[0] * dt, w[1] * dt, w[2] * dt);

    pos[0] += vel[0] * dt;
    pos[1] += vel[1] * dt;
    pos[2] += vel[2] * dt;
    this.airspeed = Math.hypot(vel[0] - this.windP[0], vel[1] - this.windP[1], vel[2] - this.windP[2]);
    if (!Number.isFinite(q[0] + vel[0] + w[0])) this.recover();
  }

  /** Aerodynamic force in world axes for the current state, without moving anything. */
  probe(rho: number, out: Float64Array) {
    this.toBody(this.vel[0], this.vel[1], this.vel[2], this.vb);
    this.aero(rho, 0);
    this.toWorld(this.F[0], this.F[1], this.F[2], out);
  }

  /** Attitude from heading, pitch (nose up positive) and bank (right side low positive), radians. */
  setAttitude(heading: number, pitch: number, bank: number) {
    const h = -heading / 2, p = pitch / 2, r = -bank / 2;
    const sh = Math.sin(h), ch = Math.cos(h), sp = Math.sin(p), cp = Math.cos(p), sr = Math.sin(r), cr = Math.cos(r);
    // yaw about y, then pitch about x, then roll about z
    const ax = ch * sp, ay = sh * cp, az = -sh * sp, aw = ch * cp;
    this.q[0] = ax * cr + ay * sr;
    this.q[1] = ay * cr - ax * sr;
    this.q[2] = az * cr + aw * sr;
    this.q[3] = aw * cr - az * sr;
  }

  /** Rotate the attitude by a small body-axis rotation vector. */
  rotate(rx: number, ry: number, rz: number) {
    const q = this.q;
    const hx = rx * 0.5, hy = ry * 0.5, hz = rz * 0.5;
    const x = q[0], y = q[1], z = q[2], ww = q[3];
    q[0] = x + ww * hx + y * hz - z * hy;
    q[1] = y + ww * hy + z * hx - x * hz;
    q[2] = z + ww * hz + x * hy - y * hx;
    q[3] = ww - x * hx - y * hy - z * hz;
    const n = 1 / Math.hypot(q[0], q[1], q[2], q[3]);
    q[0] *= n; q[1] *= n; q[2] *= n; q[3] *= n;
  }

  private recover() {
    this.q.set([0, 0, 0, 1]);
    this.w.fill(0);
    this.vel.set([0, -1, -10]);
    this.infl.fill(1);
    this.att.fill(1);
  }

  /** Put the glider into steady trimmed flight. Heading in radians, 0 = north, clockwise. */
  reset(x: number, y: number, z: number, heading: number, speed = this.spec.trimSpeed / 3.6) {
    this.pos.set([x, y, z]);
    const half = -heading / 2;
    this.q.set([0, Math.sin(half), 0, Math.cos(half)]);
    this.w.fill(0);
    this.vel.set([Math.sin(heading) * speed, -speed / this.spec.trimGlide, -Math.cos(heading) * speed]);
    this.infl.fill(1);
    this.att.fill(1);
    this.ears = this.brakeL = this.brakeR = this.shift = this.bar = this.surge[0] = this.surge[1] = 0;
    this.calm = NaN;
    this.limbs.fill(0);
    this.windS.fill(0);
    this.windP.fill(0);
  }

  get heading() {
    const q = this.q;
    // forward = -z
    const fx = -2 * (q[0] * q[2] + q[3] * q[1]), fz = -(1 - 2 * (q[0] * q[0] + q[1] * q[1]));
    return Math.atan2(fx, -fz);
  }
  /** Positive when the right side is low. */
  get bank() {
    const q = this.q;
    const ry = 2 * (q[0] * q[1] + q[3] * q[2]); // y of body x axis
    return -Math.asin(clamp(ry, -1, 1));
  }
  get pitch() {
    const q = this.q;
    return Math.asin(clamp(-(2 * (q[1] * q[2] - q[3] * q[0])), -1, 1));
  }
  /** Share of the canopy that is folded without the pilot wanting it, 0..1. */
  get collapsed() {
    let s = 0;
    for (let i = 0; i < STRIPS; i++) if (!(this.ears > 0.01 && this.ear(i))) s += 1 - this.infl[i];
    return s / STRIPS;
  }
  /** Rate of climb, m/s. */
  get climb() {
    return this.vel[1];
  }
  /** Rate of roll to the right, rad/s. */
  get roll() {
    return -this.w[2];
  }

  /** How much of one half (-1 left, 1 right) has lost its flow, 0..1. In the hand it is the brake going soft. */
  soft(side: number) {
    let a = 0;
    for (let k = 0, i = side < 0 ? 0 : STRIPS / 2; k < STRIPS / 2; k++, i++) a += 1 - this.att[i];
    return a / (STRIPS / 2);
  }

  get stalled() {
    let s = 0;
    for (let i = 0; i < STRIPS; i++) s += 1 - this.att[i];
    return s / STRIPS;
  }

  // ------------------------------------------------------------------ calibration

  /** Steady straight glide for given brakes and bar: solves speed, glide angle and body pitch. */
  steady(brake: number, bar: number, rho = RHO_REF, ears = 0) {
    const save = { bl: this.brakeL, br: this.brakeR, b: this.bar, s: this.shift };
    this.brakeL = this.brakeR = brake;
    this.bar = bar;
    this.shift = 0;
    this.windS.fill(0); this.windP.fill(0); this.w.fill(0); this.infl.fill(1);
    if (ears) for (let i = 0; i < STRIPS; i++) if (this.ear(i)) this.infl[i] = 1 - ears;
    const W = this.weight;
    const x = [this.spec.trimSpeed / 3.6, 0.11, 0];
    const f = (v: number, ga: number, th: number, o: number[]) => {
      this.q.set([Math.sin(th / 2), 0, 0, Math.cos(th / 2)]);
      this.toBody(0, -v * Math.sin(ga), -v * Math.cos(ga), this.vb);
      for (let k = 0; k < 3; k++) {
        for (let i = 0; i < STRIPS; i++) {
          const b = brake * this.sBrake[i];
          this.att[i] = 1 / (1 + Math.exp((this.alpha[i] - this.stallAngle(b)) / STALL_WIDTH));
        }
        this.aero(rho, 0);
      }
      const out = this.tmp;
      this.toWorld(this.F[0], this.F[1], this.F[2], out);
      o[0] = (out[1] - W) / W; o[1] = out[2] / W; o[2] = this.M[0] / (W * 2);
    };
    const r0 = [0, 0, 0], r1 = [0, 0, 0];
    const J = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
    for (let it = 0; it < 60; it++) {
      f(x[0], x[1], x[2], r0);
      const err = Math.abs(r0[0]) + Math.abs(r0[1]) + Math.abs(r0[2]);
      if (err < 1e-7) break;
      const h = [1e-4, 1e-5, 1e-5];
      for (let j = 0; j < 3; j++) {
        const y = x.slice(); y[j] += h[j];
        f(y[0], y[1], y[2], r1);
        for (let i = 0; i < 3; i++) J[i][j] = (r1[i] - r0[i]) / h[j];
      }
      const d = solve3(J, r0);
      const lim = [1.5, 0.08, 0.08];
      for (let j = 0; j < 3; j++) x[j] -= clamp(d[j], -lim[j], lim[j]) * 0.8;
      x[0] = clamp(x[0], 4, 40); x[1] = clamp(x[1], 0.02, 1.2);
    }
    const res = { speed: x[0], glide: 1 / Math.tan(x[1]), sink: x[0] * Math.sin(x[1]), pitch: x[2], alpha: this.alphaMid, ok: true };
    f(x[0], x[1], x[2], r0);
    res.ok = Math.abs(r0[0]) + Math.abs(r0[1]) + Math.abs(r0[2]) < 1e-3;
    this.brakeL = save.bl; this.brakeR = save.br; this.bar = save.b; this.shift = save.s;
    this.q.set([0, 0, 0, 1]);
    this.att.fill(1);
    this.infl.fill(1);
    return res;
  }

  /** Solve rigging angle and drag so the glider meets its data sheet at trim and at full speed. */
  private calibrate() {
    const s = this.spec, key = JSON.stringify([{ ...s, colors: 0 }, TUNE]), like = solved.get(key);
    if (like) {
      this.iota0 = like.iota0; this.cd0 = like.cd0; this.iotaBar = like.iotaBar; this.cdBar = like.cdBar; this.earSlope = like.earSlope;
      this.alphaBar.set(like.alphaBar); this.alphaTrim.set(like.alphaTrim); this.glideTable.set(like.glideTable);
      this.steady(0, 0, RHO_REF, 1); // leaves everything else as the search does
      return;
    }
    solved.set(key, this);
    const fit = (bar: number, speed: number, glide: number, get: () => [number, number], set: (i: number, d: number) => void) => {
      const res = () => {
        const r = this.steady(0, bar);
        return [r.speed / speed - 1, (1 / r.glide - 1 / glide) * glide];
      };
      for (let it = 0; it < 40; it++) {
        const [i0, d0] = get();
        const r0 = res();
        if (Math.abs(r0[0]) + Math.abs(r0[1]) < 1e-5) break;
        const hi = 1e-3, hd = 1e-3;
        set(i0 + hi, d0);
        const ri = res();
        set(i0, d0 + hd);
        const rd = res();
        const a = (ri[0] - r0[0]) / hi, c = (rd[0] - r0[0]) / hd, e = (ri[1] - r0[1]) / hi, f = (rd[1] - r0[1]) / hd;
        const det = a * f - c * e || 1e-9;
        const di = (r0[0] * f - c * r0[1]) / det, dd = (a * r0[1] - r0[0] * e) / det;
        set(i0 - clamp(di, -0.02, 0.02), d0 - clamp(dd, -0.01, 0.01));
      }
    };
    fit(0, s.trimSpeed / 3.6, s.trimGlide, () => [this.iota0, this.cd0], (i, d) => { this.iota0 = i; this.cd0 = d; });
    fit(1, s.topSpeed / 3.6, s.topGlide, () => [this.iotaBar, this.cdBar], (i, d) => { this.iotaBar = i; this.cdBar = d; });
    // Remember the angle of attack every strip has in steady flight; collapses are judged against it.
    this.steady(0, 1);
    this.alphaBar.set(this.alpha);
    this.steady(0, 0);
    this.alphaTrim.set(this.alpha);
    for (let i = 0; i < 5; i++) {
      this.glideTable[i] = 1 / this.steady(i * 0.23, 0).glide;
      this.glideTable[5 + i] = 1 / this.steady(0, i / 4).glide;
    }
    this.earSlope = 1 / this.steady(0, 0, RHO_REF, 1).glide - this.glideTable[5];
  }

  /** For tests and debugging. */
  get coefficients() {
    return { cd0: this.cd0, cdBar: this.cdBar, iota0: this.iota0 / DEG, iotaBar: this.iotaBar / DEG, inertia: Array.from(this.inertia), addedMass: Array.from(this.addedMass), canopyY: this.canopyY, pilotY: this.pilotY, arcRadius: this.arcRadius };
  }
}

function solve3(m: number[][], b: number[]): [number, number, number] {
  const [[a, c, d], [e, f, g], [h, i, j]] = m;
  const det = a * (f * j - g * i) - c * (e * j - g * h) + d * (e * i - f * h);
  if (Math.abs(det) < 1e-14) return [b[0], 0, 0];
  const inv = 1 / det;
  return [
    (b[0] * (f * j - g * i) - c * (b[1] * j - g * b[2]) + d * (b[1] * i - f * b[2])) * inv,
    (a * (b[1] * j - g * b[2]) - b[0] * (e * j - g * h) + d * (e * b[2] - b[1] * h)) * inv,
    (a * (f * b[2] - b[1] * i) - c * (e * b[2] - b[1] * h) + b[0] * (e * i - f * h)) * inv,
  ];
}
