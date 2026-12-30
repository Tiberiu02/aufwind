/**
 * The pilot: body, harness and arms that really hold the brakes. Limbs follow the controls with
 * simple two-bone inverse kinematics; the legs switch between seated flight, running and
 * standing. Local origin is the hang point, x right, y up, z back.
 */
import * as THREE from 'three';
import { clamp, clamp01, damp, lerp, smoothstep } from '../core/math';
import { STAND } from '../game/session';
import type { WingSpec } from '../sim/wings';
import { PULLEY, deck, folds, glove, handle, join, risers, sleeve, strap, trim } from './gear';
import { solidMaterial } from './objects';
import { box, coarsely, cut, ellipsoid, lin, limb, mesh, tint, union, type Paint, type Sdf, type V3 } from './sdf';

const V = THREE.Vector3;

/** Colour a below the edge, b above it. */
const seam = (a: V3, b: V3, v: number, edge: number, w: number): V3 => {
  const t = smoothstep(edge - w, edge + w, v);
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
};
const flat = (c: V3, gloss = 0): Paint => () => [c[0], c[1], c[2], gloss];

export interface PilotColors {
  jacket: string;
  accent: string;
  helmet: string;
  harness: string;
  trousers: string;
}

/** A trouser leg from the origin along +y, with folds. */
function leg(len: number, ra: number, rb: number, phase: number, c: V3): THREE.BufferGeometry {
  return mesh(folds(limb([0, 0, 0], [0, len, 0], ra, rb), 0.0045, len, phase), [-ra - 0.03, -ra - 0.03, -ra - 0.03], [ra + 0.03, len + rb + 0.03, ra + 0.03], 0.017, flat(c, 0.05));
}

function helmet(c: PilotColors): THREE.BufferGeometry {
  const col = lin(c.helmet);
  const hull = cut(
    union(0.05, ellipsoid([0, 0.02, 0.012], [0.128, 0.142, 0.152]), limb([-0.075, -0.075, -0.085], [0.075, -0.075, -0.085], 0.034, 0.034)),
    union(0.02, ellipsoid([0, -0.005, -0.15], [0.105, 0.052, 0.11]), ellipsoid([0, -0.17, 0.02], [0.1, 0.09, 0.11])),
  );
  const shellMesh = trim(mesh(hull, [-0.17, -0.16, -0.2], [0.17, 0.2, 0.2], 0.013, flat(col, 0.52)), (x) => Math.abs(x) - 0.045, (_x, y) => 0.014 * smoothstep(-0.01, 0.05, y));
  const visor = mesh(cut(ellipsoid([0, 0.008, -0.012], [0.118, 0.125, 0.139]), box([0, 0, 0.09], [0.2, 0.2, 0.13])), [-0.14, -0.08, -0.17], [0.14, 0.09, 0.0], 0.013, flat([0.02, 0.022, 0.03], 1));
  return join([shellMesh, visor]);
}

/** From the cockpit the eyes are a little behind the head; for them the shoulders lie lower and there is no neck. */
function torso(c: PilotColors, inside = false): THREE.BufferGeometry {
  const j = lin(c.jacket), s = lin('#2c3036'), zip: Sdf = (x) => x;
  const legs = lin(c.trousers), cloth: Paint = (_x, y) => { if (y < -0.44) return [...legs, 0.05]; const d = 0.82 + 0.18 * smoothstep(-0.5, 0.05, y); return [j[0] * d, j[1] * d, j[2] * d, 0.05]; };
  if (inside) {
    const g = union(0.08, limb([0, -0.40, 0.05], [0, -0.13, 0.10], 0.155, 0.135), limb([-0.135, -0.055, 0.165], [0.135, -0.055, 0.165], 0.088, 0.088));
    return trim(mesh(g, [-0.3, -0.6, -0.16], [0.3, 0.1, 0.36], 0.014, cloth), (_x, _y, z) => 0.055 - z, undefined, zip);
  }
  const f = union(0.09,
    limb([0, -0.40, 0.05], [0, -0.10, 0.13], 0.155, 0.165),
    limb([-0.12, 0.02, 0.185], [0.12, 0.02, 0.185], 0.1, 0.1),
    limb([0, 0.02, 0.19], [0, 0.13, 0.195], 0.075, 0.06),
  );
  // a scarf fills the gap between collar and helmet
  return trim(mesh(f, [-0.3, -0.6, -0.16], [0.3, 0.24, 0.36], 0.02, (x, y, z, n) => (y > 0.115 ? [s[0], s[1], s[2], 0.05] : cloth(x, y, z, n))),
    (_x, y, z) => Math.min(y + 0.03, z, 0.105 - y), undefined, (x, _y, z) => (z < 0.12 ? x : 1));
}

/** Upright harness with a back protector and seat. */
function harness(c: PilotColors): THREE.BufferGeometry {
  const h = lin(c.harness);
  const f = union(0.07,
    ellipsoid([0, -0.40, 0.27], [0.24, 0.36, 0.16]),
    limb([-0.15, -0.58, 0.10], [-0.13, -0.55, -0.24], 0.085, 0.065),
    limb([0.15, -0.58, 0.10], [0.13, -0.55, -0.24], 0.085, 0.065),
    limb([0, -0.62, 0.14], [0, -0.6, -0.2], 0.1, 0.07),
  );
  return trim(mesh(f, [-0.34, -0.86, -0.36], [0.34, 0.04, 0.5], 0.022, (_x, y) => {
    const d = 0.7 + 0.3 * smoothstep(-0.8, -0.1, y);
    return [h[0] * d, h[1] * d, h[2] * d, 0.06];
  }), (x) => Math.abs(x) - 0.12, (_x, _y, z) => 0.022 * smoothstep(0.17, 0.22, z), undefined, 6);
}

/** Streamlined pod for long flights. */
function pod(c: PilotColors): THREE.BufferGeometry {
  const h = lin(c.harness);
  const f = union(0.1,
    ellipsoid([0, -0.38, 0.30], [0.25, 0.33, 0.2]),
    limb([0, -0.52, 0.12], [0, -0.50, -0.5], 0.2, 0.15),
    limb([0, -0.50, -0.5], [0, -0.53, -1.02], 0.15, 0.075),
    limb([0, -0.42, 0.36], [0, -0.42, 0.62], 0.17, 0.03),
    ellipsoid([0, -0.37, -0.40], [0.15, 0.125, 0.2]), // what the flight deck rests on
  );
  const open = cut(f, ellipsoid([0, -0.08, -0.02], [0.21, 0.32, 0.30]), 0.03);
  return trim(mesh(open, [-0.32, -0.84, -1.16], [0.32, 0.02, 0.72], 0.026, (_x, y) => {
    const d = 0.72 + 0.28 * smoothstep(-0.75, -0.3, y);
    return [h[0] * d, h[1] * d, h[2] * d, 0.05];
  }), (_x, y, z) => y + 0.52 - Math.abs(z + 0.2) * 0.06, () => 0.032, (x, y, z) => (y > -0.46 && z < -0.24 ? x : 1), 5);
}

/** Padded shoulder straps, side straps, chest strap with its buckle, and the reserve handle. */
function straps(c: PilotColors, deck: boolean, inside = false): THREE.BufferGeometry {
  const h = lin(c.harness), web = h.map((v) => v * 0.7) as V3, list: THREE.BufferGeometry[] = [];
  const chain = (p: V3[], wide: number, thick: number, col: V3, face: V3) => {
    for (let i = 0; i + 1 < p.length; i++) {
      const a = new V(...p[i]), b = new V(...p[i + 1]), d = b.clone().sub(a).normalize().multiplyScalar(0.006);
      list.push(strap(a.sub(d), b.add(d), wide, thick, col, new V(...face)));
    }
  };
  const lie = (y: number) => (inside ? -0.03 + (y + 0.03) * 0.45 : y);
  for (const s of [-1, 1]) {
    chain([[0.115 * s, lie(0.075), 0.315], [0.120 * s, lie(0.128), 0.235], [0.135 * s, lie(0.112), 0.135], [0.168 * s, lie(0.040), 0.052], [0.207 * s, -0.026, 0.010]], 0.050, 0.014, h, [0.15 * s, 0.6, -0.8]);
    chain([[0.215 * s, -0.040, 0.004], [0.218 * s, -0.22, 0.03], [0.165 * s, -0.46, 0.09]], 0.038, 0.007, web, [s, 0.1, -0.3]);
    if (deck) chain([[0.160 * s, -0.300, -0.200], [0.217 * s, -0.200, 0.020]], 0.020, 0.004, web, [s, 0.5, -0.3]); // carries the flight deck
  }
  const y = inside ? -0.105 : -0.085;
  chain([[-0.207, -0.052, 0.002], [-0.10, y, -0.062], [0.10, y, -0.062], [0.207, -0.052, 0.002]], 0.026, 0.005, web, [0, 0.25, -1]);
  list.push(mesh(box([0, y, -0.068], [0.034, 0.019, 0.009], 0.006), [-0.045, y - 0.03, -0.088], [0.045, y + 0.03, -0.05], 0.006, flat([0.03, 0.03, 0.034], 0.3)));
  const red = lin('#d3222a'), [x, yy, zz] = [0.236, -0.47, 0.27];
  chain([[x, yy, zz], [x + 0.022, yy + 0.058, zz - 0.012], [x + 0.022, yy + 0.058, zz - 0.078], [x, yy, zz - 0.09]], 0.026, 0.007, red, [1, 0.3, 0]);
  return join(list);
}

/** Hip to knee, knee to ankle. */
const LEG = 0.395;
/** Hiking boot with the ankle at the origin, toes towards -z, the sole SOLE below. */
const SOLE = 0.088;
function boot(): THREE.BufferGeometry {
  const b = lin('#4a3729'), s = lin('#17171a'), l = lin('#8d8272');
  const f = cut(union(0.035, limb([0, 0.095, 0.012], [0, 0, 0.012], 0.054, 0.049), limb([0, -0.036, 0.040], [0, -0.052, -0.135], 0.046, 0.040)), box([0, -0.188, 0], [0.2, 0.1, 0.4]), 0.012);
  return mesh(f, [-0.08, -0.11, -0.2], [0.08, 0.17, 0.11], 0.0125, (x, y, z) => {
    const lace = Math.abs(x) < 0.021 && z < -0.03 && y > -0.03 && Math.abs(((y - z * 0.6 + 1) % 0.024) - 0.012) < 0.005;
    return [...(lace ? l : seam(s, b, y, -0.062, 0.006)), lace ? 0.05 : 0.11];
  });
}

/** Where the flight deck is: up, back, tilt. */
const DECK = [-0.255, -0.27, 0.55];

export type Pose = 'fly' | 'run' | 'stand' | 'fallen' | 'afloat';

/** What the legs need to know about the ground: where the hang point is in the world, and how high the ground is there. */
export interface Footing {
  place: THREE.Matrix4;
  ground: (x: number, z: number) => number;
}

/** How one runs at a speed: strides a second, and the share of a stride that a foot is on the ground. */
export function gait(speed: number) {
  const rate = 0.75 + (1.15 * speed) / (speed + 2.2);
  return { rate, down: Math.min(0.62, (0.9 * rate) / Math.max(speed, 0.01)) };
}

/** A foot stays where it came down until its next step; everything in world coordinates. */
class Foot {
  readonly at = new V();
  readonly from = new V();
  /** Seen from the hang point, and how fast it moves there. */
  readonly off = new V();
  readonly speed = new V();
  /** Share of the step through the air, or -1 while it stands; where it was when the foot left the ground. */
  step = -1;
  begun = 0;
  /** How far the heel is up, rad; negative with the toes up. */
  heel = 0;

  /** Swings to a place below the hang point and comes to rest there, as a critically damped spring does. */
  dangle(to: THREE.Vector3, dt: number) {
    const w = 8, k = Math.exp(-w * dt), e = this.off.sub(to), c = this.speed.addScaledVector(e, w);
    e.addScaledVector(c, dt).multiplyScalar(k);
    c.multiplyScalar(k).addScaledVector(e, -w);
    this.off.add(to);
  }
  /** Slope of the ground under it, straight ahead. */
  rise = 0;
}

/** The ankle when nothing stands on it. */
const FLEX = new THREE.Quaternion(0, 0, 1, 0).multiply(new THREE.Quaternion().setFromAxisAngle(new V(1, 0, 0), -0.35));

/** Finished parts by name and colours: the next flight starts without modelling the pilot again. */
const shapes = new Map<string, THREE.BufferGeometry>();
function shape(key: string, make: () => THREE.BufferGeometry) {
  let g = shapes.get(key);
  if (!g) { g = make(); g.computeBoundingSphere(); shapes.set(key, g); }
  return g;
}

export class PilotView {
  readonly group = new THREE.Group();
  private readonly mat = solidMaterial({ gear: true });
  private readonly parts: Record<string, THREE.Mesh> = {};
  /** Every part from further away, and how to model it for a close look. */
  private readonly looks: { m: THREE.Mesh; far: THREE.BufferGeometry; near: THREE.BufferGeometry | null; make: () => THREE.BufferGeometry }[] = [];
  private close = false;
  /** Brake handles in local coordinates, left and right. */
  private readonly hands: [THREE.Vector3, THREE.Vector3] = [new V(), new V()];
  private readonly body = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  /** 0 seated, 1 upright. */
  private upright = 0;
  /** Footfalls so far, for the ear. */
  steps = 0;
  /** Share of a stride, -1 while nobody walks. */
  stride = -1;
  readonly feet = [new Foot(), new Foot()];
  private readonly here = new V(0, -1e9, 0);
  private readonly now = new V();
  private fresh = true;
  private lean = 0;
  private bow = 0.1;
  /** How far the empty seat swings back, rad from straight ahead. */
  private trail = 1.42;
  /** How far the knees have to bend for both feet to reach the ground, m. */
  drop = 0;
  private headYaw = 0;
  private headPitch = 0;
  private readonly hasPod: boolean;
  readonly screen: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly passenger: PilotView | null;
  private firstPerson = false;

  constructor(spec: WingSpec, screenTexture: THREE.Texture, colors?: PilotColors, isPassenger = false) {
    const c = colors ?? { jacket: '#3a6c9e', accent: spec.colors.accent, helmet: '#f2f2ee', harness: '#363b43', trousers: '#4a525b' };
    this.mat.uniforms.uTrim.value.set(...lin(c.accent));
    this.hasPod = !isPassenger && !spec.tandem && (spec.id === 'kite' || spec.id === 'swift');
    const look = JSON.stringify(c);
    const add = (name: string, make: () => THREE.BufferGeometry, parent: THREE.Object3D = this.group, like = name) => {
      const key = like + look, far = shape(key + ' far', () => coarsely(2.2, make)), m = new THREE.Mesh(far, this.mat);
      this.looks.push({ m, far, near: shapes.get(key) ?? null, make: () => shape(key, make) });
      m.frustumCulled = false;
      parent.add(m);
      this.parts[name] = m;
      return m;
    };
    this.group.add(this.body);
    // with a passenger in front the flight deck would stick in their back: only the pilot sees it
    const front = (inside: boolean, desk = inside || !spec.tandem) => join([torso(c, inside), straps(c, desk, inside), ...(!desk ? [] : [deck(c.accent).rotateX(DECK[2]).translate(0, DECK[0], DECK[1])])]);
    add('front', () => front(false), this.body, `front${!!spec.tandem}`);
    add('harness', () => (this.hasPod ? pod(c) : harness(c)), this.body, `harness${this.hasPod}`);
    if (!isPassenger) add('frontIn', () => front(true), this.body).visible = false;
    this.headGroup.position.set(0, 0.245, 0.17);
    this.body.add(this.headGroup);
    add('head', () => helmet(c), this.headGroup);
    for (const s of ['L', 'R']) {
      add('upper' + s, () => sleeve(c.jacket, true), this.group, 'upper');
      add('fore' + s, () => join([sleeve(c.jacket, false), glove(s === 'L', c.accent).translate(0, 0.232, 0)]));
      add('thigh' + s, () => leg(0.4, 0.092, 0.070, 0.9, lin(c.trousers)), this.group, 'thigh');
      add('shin' + s, () => leg(0.32, 0.066, 0.063, 2.3, lin(c.trousers)), this.group, 'shin');
      add('boot' + s, boot, this.group, 'boot');
    }
    if (!isPassenger) {
      add('risers', () => risers(c.accent));
      for (const s of ['L', 'R']) {
        add('tog' + s, () => handle(c.accent), this.group, 'tog');
        add('line' + s, () => tint(new THREE.CylinderGeometry(0.0011, 0.0011, 1, 6, 1, true).translate(0, 0.5, 0), ...lin(c.accent), 0.15), this.group, 'line');
      }
    }
    const sg = new THREE.PlaneGeometry(0.136, 0.082);
    sg.rotateX(-Math.PI / 2).translate(0, 0.0672, -0.032).rotateX(DECK[2]).translate(0, DECK[0], DECK[1]);
    this.screen = new THREE.Mesh(sg, new THREE.MeshBasicMaterial({ map: screenTexture, toneMapped: false }));
    this.screen.visible = !spec.tandem;
    this.body.add(this.screen);
    this.passenger = spec.tandem && !isPassenger ? new PilotView(spec, screenTexture, { jacket: '#b3343f', accent: '#f4d35e', helmet: '#3d7ea6', harness: '#33383f', trousers: '#4a5058' }, true) : null;
    if (this.passenger) {
      this.passenger.group.position.set(0, -0.08, -0.62);
      this.group.add(this.passenger.group);
    }
  }

  /** Panels and stripes in another colour; the parts stay as they are modelled. */
  paint(accent: string) {
    this.mat.uniforms.uTrim.value.set(...lin(accent));
  }

  /** Models one more part for a close look. True when all are there. */
  refine(): boolean {
    const l = this.looks.find((l) => !l.near);
    if (l) l.near = l.make();
    return !l && (this.passenger?.refine() ?? true);
  }

  /** @param pixel what a pixel covers where the pilot is, m */
  seen(pixel: number) {
    this.close = this.firstPerson || pixel < (this.close ? 0.0048 : 0.004);
    if (this.close) do { /* a part with every picture, in the cockpit all at once */ } while (!this.refine() && this.firstPerson);
    for (const l of this.looks) l.m.geometry = (this.close && l.near) || l.far;
    this.passenger?.seen(this.firstPerson ? 0 : pixel);
  }

  /** In first person the head and what would block the view are hidden. */
  setFirstPerson(v: boolean) {
    this.firstPerson = v;
    this.parts.head.visible = !v;
    this.parts.front.visible = !v;
    this.parts.frontIn.visible = v;
    this.screen.visible = v || !this.passenger;
    this.mat.uniforms.uClip.value = v ? 0.19 : 0;
  }

  look(yaw: number, pitch: number) {
    this.headYaw = yaw;
    this.headPitch = pitch;
  }

  /**
   * @param speed ground speed on foot, m/s
   * @param up how far the wing is from overhead, rad: the risers point to it
   */
  pose(p: Pose, brakeL: number, brakeR: number, shift: number, bar: number, speed: number, dt: number, up = 0, on?: Footing) {
    const legs = p === 'fly' ? 0 : 1, c = this.now.setFromMatrixPosition(on?.place ?? this.group.matrix);
    if (this.here.distanceTo(c) > 1 + speed * dt * 3 + (legs ? 0 : 60 * dt)) this.fresh = true; // set down somewhere else
    // the feet go by the way that was really covered: a replay may run faster
    if (!this.fresh && legs) speed = Math.hypot(c.x - this.here.x, c.z - this.here.z) / Math.max(dt, 1e-3);
    this.here.copy(c);
    // a flight begins in its pose, not on the way to it
    this.upright = this.fresh ? legs : damp(this.upright, legs, 4.5, dt);
    this.lean = this.fresh ? shift : damp(this.lean, shift, 6, dt);
    const u = this.upright, sits = p === 'fallen', runs = p === 'run' ? speed : 0;
    // leans into the run, most of all while the wing pulls back
    const bow = 0.10 + Math.min(0.2, runs * 0.035) + 0.22 * smoothstep(0.1, 0.6, up) * smoothstep(1.75, 1.2, up) * smoothstep(0.3, 1.5, runs);
    this.bow = this.fresh ? bow : damp(this.bow, bow, 8, dt);
    this.body.rotation.set(lerp(0.10, -this.bow, u), 0, -this.lean * 0.16);
    this.body.position.set(this.lean * 0.05, 0, 0);
    this.headGroup.rotation.set(-this.headPitch * 0.8 - this.body.rotation.x, this.headYaw * 0.8, this.lean * 0.1, 'YXZ');
    // straight down behind the legs, and out of their way when they run
    const trail = 1.42 + 0.75 * smoothstep(0.5, 4, runs) + 0.1 * Math.sin(4 * Math.PI * Math.max(0, this.stride));
    this.trail = this.fresh ? trail : damp(this.trail, trail, 5, dt);
    this.mat.uniforms.uFold.value.set(u, this.trail);

    // ---- arms
    // the risers stay in line with the lines while the body swings below them
    const tilt = new THREE.Quaternion().setFromAxisAngle(new V(1, 0, 0), up).premultiply(this.group.quaternion.clone().invert()), back = smoothstep(0.1, 1.35, up);
    if (this.parts.risers) this.parts.risers.quaternion.copy(tilt);
    const reach = (side: -1 | 1, b: number, h: THREE.Vector3) => {
      const k = clamp01(b);
      // from the pulleys down past the shoulders to the hips
      h.set(side * lerp(0.31, 0.30, k) + side * 0.09 * Math.sin(k * Math.PI), lerp(0.40, -0.36, k), lerp(-0.045, 0.02, k) - 0.10 * Math.sin(k * Math.PI));
      // with the wing on the ground behind, the hands are low beside the hips and come up in an arc as it rises
      const a = Math.sin(back * Math.PI);
      h.lerp(new V(side * 0.37, -0.25, 0.12), back).add(new V(side * 0.13 * a, 0.02 * a, 0.14 * a));
      h.x += this.lean * 0.04;
    };
    if (sits) { brakeL = Math.max(brakeL, 0.7); brakeR = Math.max(brakeR, 0.7); }
    reach(-1, brakeL, this.hands[0]);
    reach(1, brakeR, this.hands[1]);
    const sh = new V();
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1, n = i ? 'R' : 'L';
      sh.set(s * 0.195, 0.015, 0.17).applyEuler(this.body.rotation).add(this.body.position);
      const tog = this.parts['tog' + n], target = this.hands[i].clone();
      if (!tog) target.set(s * 0.13, -0.28, -0.12); // passenger holds the straps
      // elbows out under raised hands, behind the body when the brakes are pulled
      const low = clamp01((0.40 - target.y) / 0.5);
      this.bend('upper' + n, 'fore' + n, sh, target, 0.27, 0.315, new V(s * lerp(lerp(0.75, 0.9, low), 0.35, back), -0.5, lerp(lerp(-0.12, 0.45, low), 1, back)));
      if (tog) {
        // The grip lies in the fist, the strap points to the pulley on the rear riser.
        const fore = this.parts['fore' + n], pulley = new V(PULLEY[0] * s, PULLEY[1], PULLEY[2]).applyQuaternion(tilt);
        tog.position.set(-0.021 * s, 0.232 + 0.083, 0).applyQuaternion(fore.quaternion).add(fore.position);
        const y = pulley.clone().sub(tog.position), far = y.length();
        // With the hands right up the handle hangs beside the pulley instead of below it.
        if (far < 0.16) y.lerp(new V(0, 0.16, 0), 1 - far / 0.16);
        y.normalize();
        const z = new V(0, 0, 1).applyQuaternion(fore.quaternion), x = new V().crossVectors(y, z).normalize();
        z.crossVectors(x, y);
        tog.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
        const cord = this.parts['line' + n], top = new V(0, 0.135, 0).applyQuaternion(tog.quaternion).add(tog.position), d = pulley.sub(top), L = d.length();
        cord.position.copy(top);
        cord.scale.set(1, L, 1);
        cord.quaternion.setFromUnitVectors(new V(0, 1, 0), d.normalize());
      }
    }

    // ---- legs
    if (on && (dt > 0 || this.fresh)) this.walk(p, speed, dt, on);
    const hip = new V(), foot = new V(), sole = new THREE.Quaternion(), away = on && new THREE.Matrix4().copy(on.place).invert();
    let drop = -0.06;
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1, n = i ? 'R' : 'L', F = this.feet[i], shin = this.parts['shin' + n], shoe = this.parts['boot' + n];
      hip.set(s * 0.1, -0.47, 0.06).applyEuler(this.body.rotation).add(this.body.position);
      const seat = new V(s * 0.085 + this.lean * 0.03 * s, lerp(-0.75, -0.62, bar), lerp(-0.60, -0.80, bar));
      if (this.hasPod) seat.set(s * 0.05, -0.5, -0.86 - 0.06 * bar);
      let tip = 0;
      if (away) {
        foot.copy(F.at).applyMatrix4(away);
        // heel off the ground as the foot is left behind, toes up before it comes down
        F.heel = damp(F.heel, F.step < 0 ? 0.8 * smoothstep(0.12, 0.45, foot.z) : lerp(0.8, -0.3, smoothstep(0, 0.9, F.step)) * smoothstep(0.3, 2, speed), this.fresh ? 1e3 : 22, dt);
        const up = Math.max(0, F.heel);
        tip = F.heel - Math.atan(F.rise);
        foot.y += SOLE * Math.cos(tip) + Math.sin(up) * 0.135;
        foot.z -= SOLE * Math.sin(tip) + (1 - Math.cos(up)) * 0.135;
        if (F.step < 0) drop = Math.max(drop, hip.y - foot.y - Math.sqrt(Math.max(0, 3.92 * LEG * LEG - (hip.z - foot.z) ** 2)));
      }
      foot.lerp(seat, 1 - u);
      this.bend('thigh' + n, 'shin' + n, hip, foot, LEG, LEG, new V(s * 0.12, sits ? 2 : lerp(0.8, 0.1, u), -1));
      sole.setFromAxisAngle(new V(1, 0, 0), -tip);
      shoe.position.set(0, LEG, 0).applyQuaternion(shin.quaternion).add(shin.position);
      // in the seat the boot hangs from the shin, on the ground it lies flat
      shoe.quaternion.copy(shin.quaternion).multiply(FLEX).slerp(sole, u);
      this.parts['thigh' + n].visible = shin.visible = shoe.visible = !(this.hasPod && u < 0.25);
    }
    // what is missing now comes on top of what is bent already; after a crash the pilot sits on the ground
    drop = sits && on ? Math.max(0, c.y + this.drop - on.ground(c.x, c.z) - 0.72) : p === 'afloat' ? 0 : clamp(this.drop + 0.85 * drop, 0, 0.3) * u;
    this.drop = this.fresh ? drop : damp(this.drop, drop, 5, dt);
    this.fresh = false;
    if (this.passenger) {
      const P = this.passenger;
      P.group.position.y = -0.08 - P.drop;
      P.pose(p, 0, 0, shift * 0.7, 0, speed, dt, 0, on && { place: new THREE.Matrix4().makeTranslation(P.group.position).premultiply(on.place), ground: on.ground });
    }
  }

  /** Moves the feet. They step where the ground is, however steep, and never slide. */
  private walk(p: Pose, speed: number, dt: number, on: Footing) {
    const c = this.here, f = new V(0, 0, -1).transformDirection(on.place).setY(0).normalize(), r = new V(-f.z, 0, f.x);
    const sole = c.y + this.drop - STAND, hang = p === 'fly' || p === 'afloat' || (p === 'stand' && sole > on.ground(c.x, c.z) + 0.2);
    // on a slope one foot reaches further down, in the air neither does
    const below = 0.45 * smoothstep(0.15, 0.03, sole - on.ground(c.x, c.z));
    const { rate, down } = gait(speed), go = speed > 0.3 && !hang, reach = (speed * down) / rate;
    this.stride = go ? (this.stride < 0 ? down / 2 : (this.stride + rate * dt) % 1) : -1; // sets off with one foot under the body, the other in the air
    for (let i = 0; i < 2; i++) {
      const F = this.feet[i], s = i ? 1 : -1, home = c.clone().addScaledVector(r, s * (p === 'fallen' ? 0.17 : 0.1)).addScaledVector(f, p === 'fallen' ? 0.58 : hang ? 0.1 : -0.03);
      let lift = 0;
      if (this.fresh || hang) {
        home.y = sole;
        if (!this.fresh) { F.dangle(home.sub(c), dt); home.addVectors(F.off, c); }
        F.at.copy(home);
        F.step = -1;
      } else if (go) {
        const ph = (this.stride + i * 0.5) % 1;
        if (ph < down) { if (F.step >= 0) this.steps++; F.step = -1; }
        else {
          const step = (ph - down) / (1 - down);
          if (F.step < 0) { F.from.copy(F.at); F.begun = step; }
          F.step = step;
          home.addScaledVector(f, (speed * (1 - F.step) * (1 - down)) / rate + reach / 2 + 0.25 * clamp(F.rise, -0.7, 0)); // downhill the foot lands closer
          lift = 0.06 + 0.035 * Math.min(6, speed);
        }
      } else {
        // come to rest side by side, one foot after the other
        if (F.step < 0 && this.feet[1 - i].step < 0 && Math.hypot(F.at.x - home.x, F.at.z - home.z) > 0.14) { F.from.copy(F.at); F.step = F.begun = 0; }
        if (F.step >= 0) F.step += dt / 0.4;
        lift = 0.07;
      }
      if (F.step >= 1) { F.at.copy(home); F.step = -1; this.steps++; }
      const way = clamp01((F.step - F.begun) / (1 - F.begun));
      if (F.step >= 0) F.at.lerpVectors(F.from, home, smoothstep(0, 1, way));
      if (!hang) F.at.y = Math.max(on.ground(F.at.x, F.at.z), sole - below) + (F.step < 0 ? 0 : lift * Math.sin(Math.PI * Math.pow(way, 0.8)) ** 2);
      home.subVectors(F.at, c);
      if (!hang) F.speed.subVectors(home, F.off).divideScalar(Math.max(dt, 1e-3)).clampLength(0, this.fresh ? 0 : 9);
      F.off.copy(home);
      const e = 0.12;
      F.rise = damp(F.rise, below > 0.1 ? clamp((on.ground(F.at.x + f.x * e, F.at.z + f.z * e) - on.ground(F.at.x - f.x * e, F.at.z - f.z * e)) / (2 * e), -1, 1) : 0, this.fresh ? 1e3 : 14, dt);
    }
  }

  /** Two-bone reach: point bone a from `from`, bone b ending at `to`, elbow towards `pole`. */
  private bend(a: string, b: string, from: THREE.Vector3, to: THREE.Vector3, la: number, lb: number, pole: THREE.Vector3) {
    const d = to.clone().sub(from);
    let L = d.length();
    // nearly straight it gives way softly, or knee and elbow would snap
    const soft = 0.035, near = la + lb - soft;
    if (L > near) L = near + soft * (1 - Math.exp((near - L) / soft)) * 0.999;
    d.normalize();
    const cosA = (la * la + L * L - lb * lb) / (2 * la * L);
    const x = Math.max(-1, Math.min(1, cosA)) * la, h = Math.sqrt(Math.max(0, la * la - x * x));
    const side = pole.clone().addScaledVector(d, -pole.dot(d)).normalize();
    const el = from.clone().addScaledVector(d, x).addScaledVector(side, h);
    const end = from.clone().addScaledVector(d, L);
    this.aim(this.parts[a], from, el, side);
    this.aim(this.parts[b], el, end, side);
  }

  private aim(m: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, side: THREE.Vector3) {
    const y = b.clone().sub(a).normalize();
    // keep -z (toes, thumb) turned consistently
    const x = new V().crossVectors(y, new V().crossVectors(side, y)).normalize();
    const zz = new V().crossVectors(x, y);
    // x now points along `side`; use it as local -z so that joints bend naturally
    const mat = new THREE.Matrix4().makeBasis(zz.clone(), y, x.clone().negate());
    m.quaternion.setFromRotationMatrix(mat);
    m.position.copy(a);
  }

  /** The body as seven ellipsoids, for its shadow, and seven more for a passenger. */
  figure(out: THREE.InstancedMesh, first = 0, at = this.group.matrix) {
    const m = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1), put = (i: number, on: THREE.Object3D, x: number, y: number, z: number, rx: number, ry: number, rz: number) => {
      m.compose(on.position, on.quaternion, one).multiply(new THREE.Matrix4().makeTranslation(x, y, z)).scale(new V(rx, ry, rz)).premultiply(at);
      out.setMatrixAt(first + i, m);
    };
    put(0, this.body, 0, 0.26, 0.18, 0.13, 0.15, 0.15);
    put(1, this.body, 0, -0.22, 0.14, 0.24, 0.36, 0.2);
    if (this.hasPod && this.upright < 0.5) put(2, this.body, 0, -0.5, -0.36, 0.2, 0.17, 0.72); else put(2, this.body, 0, -0.52, 0.08, 0.22, 0.17, 0.3);
    ['L', 'R'].forEach((n, i) => { put(3 + i, this.parts['thigh' + n], 0, 0.21, 0, 0.1, 0.27, 0.1); put(5 + i, this.parts['shin' + n], 0, 0.24, -0.02, 0.085, 0.29, 0.1); });
    out.instanceMatrix.needsUpdate = true;
    if (this.passenger) { this.passenger.group.updateMatrix(); this.passenger.figure(out, 7, this.passenger.group.matrix.clone().premultiply(at)); }
  }

  /** Share of the sun that reaches the pilot past the wing, and the coloured light that shines through it. */
  setLight(direct: number, r: number, g: number, b: number) {
    this.mat.uniforms.uLit.value = direct;
    this.mat.uniforms.uGlow.value.set(r, g, b);
    this.passenger?.setLight(direct, r, g, b);
  }

  dispose() {
    for (const l of this.looks) { l.far.dispose(); l.near?.dispose(); }
    this.screen.geometry.dispose();
    this.mat.dispose();
    this.screen.material.dispose();
    this.passenger?.dispose();
  }
}

