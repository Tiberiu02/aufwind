/**
 * The pilot: body, harness and arms that really hold the brakes. Limbs follow the controls with
 * simple two-bone inverse kinematics; the legs switch between seated flight, running and
 * standing. Local origin is the hang point, x right, y up, z back.
 */
import * as THREE from 'three';
import { clamp01, damp, lerp, smoothstep } from '../core/math';
import type { WingSpec } from '../sim/wings';
import { solidMaterial } from './objects';
import { ball, box, cut, ellipsoid, lin, limb, merge, mesh, tint, union, type Paint, type V3 } from './sdf';

const V = THREE.Vector3;

/** Colour a below the edge, b above it. The border is a little wider than a mesh cell, or it would look torn. */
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

/** A limb segment from the origin along +y with length 1 in y (scaled at draw time). */
function segment(len: number, ra: number, rb: number, c: V3, gloss = 0): THREE.BufferGeometry {
  return mesh(limb([0, 0, 0], [0, len, 0], ra, rb), [-ra - 0.03, -ra - 0.03, -ra - 0.03], [ra + 0.03, len + rb + 0.03, ra + 0.03], 0.018, flat(c, gloss));
}

function helmet(c: PilotColors): THREE.BufferGeometry {
  const col = lin(c.helmet), acc = lin(c.accent);
  const hull = cut(
    union(0.05, ellipsoid([0, 0.02, 0.012], [0.128, 0.142, 0.152]), limb([-0.075, -0.075, -0.085], [0.075, -0.075, -0.085], 0.034, 0.034)),
    union(0.02, ellipsoid([0, -0.005, -0.15], [0.105, 0.052, 0.11]), ellipsoid([0, -0.17, 0.02], [0.1, 0.09, 0.11])),
  );
  const shellMesh = mesh(hull, [-0.17, -0.16, -0.2], [0.17, 0.2, 0.2], 0.013, (x, y, z) => {
    const k = y > 0.0 ? seam(acc, col, Math.abs(Math.abs(x) - 0.045), 0.014, 0.008) : col;
    return [k[0], k[1], k[2], 0.52];
  });
  const visor = mesh(cut(ellipsoid([0, 0.008, -0.012], [0.118, 0.125, 0.139]), box([0, 0, 0.09], [0.2, 0.2, 0.13])), [-0.14, -0.08, -0.17], [0.14, 0.09, 0.0], 0.013, flat([0.02, 0.022, 0.03], 1));
  return merge([shellMesh, visor]);
}

function torso(c: PilotColors): THREE.BufferGeometry {
  const j = lin(c.jacket), a = lin(c.accent), s = lin('#caa184');
  const f = union(0.09,
    limb([0, -0.40, 0.05], [0, -0.10, 0.13], 0.155, 0.165),
    limb([-0.12, 0.02, 0.185], [0.12, 0.02, 0.185], 0.1, 0.1),
    limb([0, 0.02, 0.19], [0, 0.13, 0.195], 0.075, 0.06),
  );
  return mesh(f, [-0.3, -0.6, -0.16], [0.3, 0.24, 0.36], 0.02, (_x, y, z) => {
    if (y > 0.125) return [s[0], s[1], s[2], 0];
    const k = seam(j, a, Math.min(y + 0.03, z), 0, 0.014);
    const d = 0.82 + 0.18 * smoothstep(-0.5, 0.05, y);
    return [k[0] * d, k[1] * d, k[2] * d, 0.05];
  });
}

/** Upright harness with a back protector and seat. */
function harness(c: PilotColors): THREE.BufferGeometry {
  const h = lin(c.harness), a = lin(c.accent);
  const f = union(0.07,
    ellipsoid([0, -0.40, 0.27], [0.24, 0.36, 0.16]),
    limb([-0.15, -0.58, 0.10], [-0.13, -0.55, -0.24], 0.085, 0.065),
    limb([0.15, -0.58, 0.10], [0.13, -0.55, -0.24], 0.085, 0.065),
    limb([0, -0.62, 0.14], [0, -0.6, -0.2], 0.1, 0.07),
  );
  const body = mesh(f, [-0.34, -0.86, -0.36], [0.34, 0.04, 0.5], 0.022, (x, y, z) => {
    const k = z > 0.18 ? seam(a, h, Math.abs(Math.abs(x) - 0.12), 0.024, 0.015) : h, d = 0.7 + 0.3 * smoothstep(-0.8, -0.1, y);
    return [k[0] * d, k[1] * d, k[2] * d, 0.06];
  });
  return merge([body, straps(c)]);
}

/** Streamlined pod for long flights. */
function pod(c: PilotColors): THREE.BufferGeometry {
  const h = lin(c.harness), a = lin(c.accent);
  const f = union(0.1,
    ellipsoid([0, -0.38, 0.30], [0.25, 0.33, 0.2]),
    limb([0, -0.52, 0.12], [0, -0.50, -0.5], 0.2, 0.15),
    limb([0, -0.50, -0.5], [0, -0.53, -1.02], 0.15, 0.075),
    limb([0, -0.42, 0.36], [0, -0.42, 0.62], 0.17, 0.03),
  );
  const open = cut(f, ellipsoid([0, -0.08, -0.02], [0.21, 0.32, 0.30]), 0.03);
  const body = mesh(open, [-0.32, -0.84, -1.16], [0.32, 0.02, 0.72], 0.026, (x, y, z) => {
    const st = y + 0.52 - Math.abs(z + 0.2) * 0.06;
    const k = seam(a, h, Math.abs(st), 0.036, 0.018), d = 0.72 + 0.28 * smoothstep(-0.75, -0.3, y);
    return [k[0] * d, k[1] * d, k[2] * d, 0.12 + 0 * x];
  });
  return merge([body, straps(c)]);
}

function straps(c: PilotColors): THREE.BufferGeometry {
  const h = lin(c.harness).map((v) => v * 0.6) as V3;
  const list: THREE.BufferGeometry[] = [];
  for (const s of [-1, 1]) {
    list.push(mesh(limb([0.14 * s, 0.10, 0.19], [0.2 * s, -0.02, 0.0], 0.022, 0.02), [Math.min(0.1 * s, 0.24 * s), -0.06, -0.05], [Math.max(0.1 * s, 0.24 * s), 0.15, 0.24], 0.012, flat(h)));
    list.push(mesh(limb([0.21 * s, 0.0, 0.0], [0.17 * s, -0.5, 0.06], 0.02, 0.026), [Math.min(0.13 * s, 0.25 * s), -0.56, -0.04], [Math.max(0.13 * s, 0.25 * s), 0.05, 0.12], 0.013, flat(h)));
    // carabiner
    const t = new THREE.TorusGeometry(0.034, 0.007, 6, 14);
    t.rotateY(Math.PI / 2).scale(1, 1.35, 1).translate(0.22 * s, 0.015, 0);
    list.push(tint(t, 0.55, 0.56, 0.6, 0.8));
  }
  // chest strap
  list.push(mesh(limb([-0.2, -0.08, -0.02], [0.2, -0.08, -0.02], 0.014, 0.014), [-0.23, -0.11, -0.05], [0.23, -0.05, 0.01], 0.01, flat(h)));
  return merge(list);
}

function forearm(c: PilotColors): THREE.BufferGeometry {
  const j = lin(c.jacket), g = lin('#23262b');
  const f = union(0.02, limb([0, 0, 0], [0, 0.23, 0], 0.05, 0.036), ellipsoid([0, 0.28, -0.005], [0.036, 0.058, 0.046]), limb([0.012, 0.25, -0.03], [0.026, 0.29, -0.052], 0.016, 0.013));
  return mesh(f, [-0.08, -0.07, -0.09], [0.08, 0.36, 0.07], 0.012, (_x, y) => [...seam(j, g, y, 0.2, 0.008), 0.06]);
}

function shin(c: PilotColors): THREE.BufferGeometry {
  const t = lin(c.trousers), b = lin('#3a2c22'), s = lin('#1a1a1c');
  const f = union(0.03, limb([0, 0, 0], [0, 0.38, 0], 0.066, 0.05), limb([0, 0.43, 0.03], [0, 0.45, -0.13], 0.052, 0.042));
  return mesh(f, [-0.09, -0.09, -0.2], [0.09, 0.53, 0.11], 0.015, (_x, y) => [...(y > 0.4 ? seam(b, s, y, 0.465, 0.01) : seam(t, b, y, 0.33, 0.01)), 0.05]);
}

/** Webbing between carabiner and lines. */
function risers(): THREE.BufferGeometry {
  const list: THREE.BufferGeometry[] = [];
  const cols: V3[] = [lin('#b3202a'), lin('#23262b'), lin('#1f4f96'), lin('#23262b')];
  const zs = [-0.075, -0.03, 0.03, 0.07];
  for (const s of [-1, 1]) for (let r = 0; r < 4; r++) {
    const a = new V(0.22 * s, 0.05, 0), b = new V((r === 3 ? 0.262 : 0.25) * s, r === 3 ? 0.44 : 0.55, zs[r]);
    const d = b.clone().sub(a), L = d.length();
    const g = new THREE.BoxGeometry(0.004, L, 0.013);
    g.translate(0, L / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new V(0, 1, 0), d.normalize()));
    g.translate(a.x, a.y, a.z);
    list.push(tint(g, ...cols[r]));
    const m = new THREE.TorusGeometry(0.011, 0.003, 5, 10);
    m.rotateY(Math.PI / 2).translate(b.x, b.y, b.z);
    list.push(tint(m, 0.6, 0.61, 0.65, 0.8));
  }
  return merge(list);
}

function toggle(): THREE.BufferGeometry {
  const h = new THREE.TorusGeometry(0.045, 0.011, 6, 16);
  h.scale(1, 1.15, 1).translate(0, -0.03, 0);
  return tint(h, ...lin('#e0561f'), 0.1);
}

/** Flight deck with the instrument; the screen is drawn separately. */
function deck(): THREE.BufferGeometry {
  const g = mesh(union(0.04, box([0, 0, 0], [0.15, 0.028, 0.10], 0.02), box([0, 0.03, -0.03], [0.1, 0.02, 0.07], 0.015)), [-0.19, -0.06, -0.14], [0.19, 0.08, 0.14], 0.012, flat(lin('#1b1e22'), 0.05));
  const body = new THREE.BoxGeometry(0.15, 0.012, 0.094);
  body.translate(0, 0.058, -0.03);
  return merge([g, tint(body, 0.03, 0.03, 0.035, 0.4)]);
}

export type Pose = 'fly' | 'run' | 'stand' | 'fallen';

export class PilotView {
  readonly group = new THREE.Group();
  private readonly mat = solidMaterial();
  private readonly parts: Record<string, THREE.Mesh> = {};
  /** Brake handles in local coordinates, left and right. */
  readonly hands: [THREE.Vector3, THREE.Vector3] = [new V(), new V()];
  private readonly body = new THREE.Group();
  private readonly headGroup = new THREE.Group();
  /** 0 seated, 1 upright. */
  private upright = 0;
  private stride = 0;
  private lean = 0;
  private headYaw = 0;
  private headPitch = 0;
  private readonly hasPod: boolean;
  readonly screen: THREE.Mesh;
  private readonly passenger: PilotView | null;
  private firstPerson = false;

  constructor(spec: WingSpec, screenTexture: THREE.Texture, colors?: PilotColors, isPassenger = false) {
    const c = colors ?? { jacket: '#22384f', accent: spec.colors.accent, helmet: '#f2f2ee', harness: '#2a2f36', trousers: '#3b4148' };
    this.hasPod = !isPassenger && !spec.tandem && (spec.id === 'kite' || spec.id === 'swift');
    const add = (name: string, g: THREE.BufferGeometry, parent: THREE.Object3D = this.group) => {
      const m = new THREE.Mesh(g, this.mat);
      g.computeBoundingSphere();
      m.frustumCulled = false;
      parent.add(m);
      this.parts[name] = m;
      return m;
    };
    this.group.add(this.body);
    add('torso', torso(c), this.body);
    add('harness', this.hasPod ? pod(c) : harness(c), this.body);
    this.headGroup.position.set(0, 0.245, 0.17);
    this.body.add(this.headGroup);
    add('head', helmet(c), this.headGroup);
    const up = segment(0.27, 0.062, 0.05, lin(c.jacket), 0.05), fo = forearm(c), th = segment(0.4, 0.092, 0.068, lin(c.trousers)), sh = shin(c);
    for (const s of ['L', 'R']) {
      add('upper' + s, up); add('fore' + s, fo);
      add('thigh' + s, th); add('shin' + s, sh);
    }
    if (!isPassenger) {
      add('risers', risers());
      const t = toggle();
      add('togL', t); add('togR', t);
    }
    const dk = add('deck', deck(), this.body);
    dk.position.set(0, -0.255, -0.27);
    dk.rotation.x = 0.55;
    dk.visible = !isPassenger;
    const sg = new THREE.PlaneGeometry(0.136, 0.082);
    sg.rotateX(-Math.PI / 2).translate(0, 0.0652, -0.03);
    this.screen = new THREE.Mesh(sg, new THREE.MeshBasicMaterial({ map: screenTexture, toneMapped: false }));
    dk.add(this.screen);
    this.passenger = spec.tandem && !isPassenger ? new PilotView(spec, screenTexture, { jacket: '#b3343f', accent: '#f4d35e', helmet: '#3d7ea6', harness: '#33383f', trousers: '#4a5058' }, true) : null;
    if (this.passenger) {
      this.passenger.group.position.set(0, -0.08, -0.62);
      this.group.add(this.passenger.group);
    }
    this.pose('fly', 0, 0, 0, 0, 0, 1, 0);
  }

  /** In first person the head and what would block the view are hidden. */
  setFirstPerson(v: boolean) {
    this.firstPerson = v;
    this.parts.head.visible = !v;
    this.parts.torso.visible = !v;
  }

  look(yaw: number, pitch: number) {
    this.headYaw = yaw;
    this.headPitch = pitch;
  }

  /**
   * @param speed ground speed for the running cycle, m/s
   * @param footY height of the ground below the hang point (negative), for planted feet
   */
  pose(p: Pose, brakeL: number, brakeR: number, shift: number, bar: number, speed: number, dt: number, footY = -1.32) {
    const up = p === 'fly' ? 0 : 1;
    this.upright = damp(this.upright, up, 4.5, dt);
    this.lean = damp(this.lean, shift, 6, dt);
    const u = this.upright;
    this.body.rotation.set(lerp(0.10, -0.12 - Math.min(0.25, speed * 0.04), u), 0, -this.lean * 0.16);
    this.body.position.set(this.lean * 0.05, 0, 0);
    this.headGroup.rotation.set(-this.headPitch * 0.8 - this.body.rotation.x, this.headYaw * 0.8, this.lean * 0.1, 'YXZ');
    const podScale = this.hasPod ? 1 - 0.55 * u : 1;
    this.parts.harness.scale.set(1, 1, podScale);

    // ---- arms
    const reach = (side: -1 | 1, b: number, h: THREE.Vector3) => {
      const k = clamp01(b);
      // from the pulleys down past the shoulders to the hips
      h.set(side * lerp(0.275, 0.30, k) + side * 0.09 * Math.sin(k * Math.PI), lerp(0.40, -0.36, k), lerp(-0.045, 0.02, k) - 0.10 * Math.sin(k * Math.PI));
      h.x += this.lean * 0.04;
    };
    if (p === 'fallen') { brakeL = Math.max(brakeL, 0.7); brakeR = Math.max(brakeR, 0.7); }
    reach(-1, brakeL, this.hands[0]);
    reach(1, brakeR, this.hands[1]);
    const sh = new V();
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1, n = i ? 'R' : 'L';
      sh.set(s * 0.195, 0.015, 0.17).applyEuler(this.body.rotation).add(this.body.position);
      if (this.parts['tog' + n]) this.parts['tog' + n].position.copy(this.hands[i]);
      const target = this.hands[i].clone().add(new V(0, -0.035, 0.01));
      if (!this.parts['tog' + n]) target.set(s * 0.13, -0.28, -0.12); // passenger holds the straps
      this.bend('upper' + n, 'fore' + n, sh, target, 0.27, 0.285, new V(s * 0.9, -0.55, 0.45));
    }

    // ---- legs
    this.stride += speed * dt * 1.65;
    const hip = new V(), foot = new V();
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1, n = i ? 'R' : 'L';
      hip.set(s * 0.1, -0.47, 0.06).applyEuler(this.body.rotation).add(this.body.position);
      const seat = new V(s * 0.085 + this.lean * 0.03 * s, lerp(-0.56, -0.60, bar), lerp(-0.80, -0.92, bar));
      if (this.hasPod) seat.set(s * 0.05, -0.5, -0.86 - 0.06 * bar);
      const ph = this.stride + (i ? Math.PI : 0);
      const sw = Math.min(1, speed / 3.2);
      foot.set(s * 0.1, footY + 0.05 + Math.max(0, Math.sin(ph)) * 0.24 * sw, -Math.cos(ph) * 0.38 * sw + 0.02);
      foot.lerp(seat, 1 - u);
      this.bend('thigh' + n, 'shin' + n, hip, foot, 0.42, 0.42, new V(s * 0.12, lerp(0.8, 0.1, u), -1));
      this.parts['thigh' + n].visible = this.parts['shin' + n].visible = !(this.hasPod && u < 0.25) || false;
    }
    if (this.passenger) this.passenger.pose(p, 0, 0, shift * 0.7, 0, speed, dt, footY + 0.08);
  }

  /** Two-bone reach: point bone a from `from`, bone b ending at `to`, elbow towards `pole`. */
  private bend(a: string, b: string, from: THREE.Vector3, to: THREE.Vector3, la: number, lb: number, pole: THREE.Vector3) {
    const d = to.clone().sub(from);
    let L = d.length();
    const max = (la + lb) * 0.999;
    if (L > max) L = max;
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

  get isFirstPerson() {
    return this.firstPerson;
  }

  dispose() {
    this.group.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    this.mat.dispose();
    (this.screen.material as THREE.Material).dispose();
    this.passenger?.dispose();
  }
}

export { ball };
