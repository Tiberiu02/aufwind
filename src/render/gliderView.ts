/** Canopy and pilot together, plus the shadow they cast on the ground. */
import * as THREE from 'three';
import { clamp, clamp01, damp, lerp } from '../core/math';
import type { Session } from '../game/session';
import type { Glider } from '../sim/glider';
import { CanopyView, HANG } from './canopy';
import { PilotView, type PilotColors, type Pose } from './pilot';
import { shared } from './shared';

const SHADOW_RES = 256; // pixels a side of the shadow picture

export class GliderView {
  readonly group = new THREE.Group();
  readonly canopy: CanopyView;
  readonly pilot: PilotView;
  readonly screenTexture: THREE.Texture;
  private readonly shadowScene = new THREE.Scene();
  private readonly shadowCam = new THREE.OrthographicCamera(-1, 1, 1, -1, -60, 60);
  private readonly target: THREE.WebGLRenderTarget;
  private readonly shadowHolder = new THREE.Group();
  /** What casts the shadow of the people: head, trunk, seat and legs. */
  private readonly figure: THREE.InstancedMesh;
  private readonly bodyQ = new THREE.Quaternion();
  /** Pilot swing relative to the canopy, for show. */
  private swingX = 0;
  private swingZ = 0;

  /** @param suit what the pilot wears, if not the colours of the wing */
  constructor(readonly g: Glider, screenTexture: THREE.Texture, high: boolean, suit?: PilotColors) {
    this.screenTexture = screenTexture;
    this.canopy = new CanopyView(g.spec, g, high);
    this.pilot = new PilotView(g.spec, screenTexture, suit);
    this.pilot.group.position.y = g.pilotY + HANG;
    this.group.add(this.canopy.group, this.pilot.group);
    this.target = new THREE.WebGLRenderTarget(SHADOW_RES, SHADOW_RES, { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer: false, samples: 4, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    this.shadowScene.add(this.shadowHolder);
    this.shadowHolder.add(this.canopy.shadow);
    this.figure = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }), g.spec.tandem ? 14 : 7);
    this.figure.frustumCulled = false;
    this.shadowHolder.add(this.figure);
  }

  /** World position of the hang point. */
  hang(out: THREE.Vector3) {
    return out.set(0, this.g.pilotY + HANG, 0).applyQuaternion(this.bodyQ).add(this.group.position);
  }

  get quaternion() {
    return this.bodyQ;
  }

  private legsOut = false;
  /** Seconds since the feet left the ground; counted here because a replay knows only the phases. */
  private aloft = 99;
  /** What the pilot does at this moment of the flight. */
  private poseOf(s: Session, dt: number): Pose {
    this.aloft = s.phase !== 'fly' ? 0 : s.agl > 12 ? 99 : this.aloft + dt;
    if (s.phase === 'crashed') return 'fallen';
    if (s.phase === 'water') return 'afloat';
    if (s.phase !== 'fly') return s.runSpeed > 0.3 ? 'run' : 'stand';
    // Runs on for a moment and leaves the legs down until there is air below; out of the seat again for the landing, but not while soaring low.
    this.legsOut = this.aloft < 3.2 || (this.legsOut ? s.agl < 20 && (s.vario < 0.3 || s.agl < 5) : s.agl < 14 && (s.vario < -0.4 || s.agl < 3));
    return this.aloft < 1.3 ? 'run' : this.legsOut ? 'stand' : 'fly';
  }

  /** @param ground height of the ground, for the feet and for cloth that lies on it */
  update(time: number, dt: number, s: Session, ground: (x: number, z: number) => number) {
    const pose = this.poseOf(s, dt), { canopyPitch, inflation } = s;
    const g = this.g;
    this.bodyQ.set(g.q[0], g.q[1], g.q[2], g.q[3]);
    this.group.position.set(g.pos[0], g.pos[1] - this.pilot.drop, g.pos[2]);
    this.group.quaternion.copy(this.bodyQ);
    // The body lags behind the wing a little.
    const tx = pose === 'fly' ? clamp(-g.acc[2] * 0.035 + g.w[0] * 0.10, -0.35, 0.35) : 0, tz = pose === 'fly' ? clamp(g.acc[0] * 0.03 - g.w[2] * 0.08, -0.16, 0.16) : 0;
    this.swingX = damp(this.swingX, tx, 5, dt);
    this.swingZ = damp(this.swingZ, tz, 5, dt);
    this.pilot.group.rotation.set(this.swingX, 0, this.swingZ);
    this.group.updateMatrix(); this.pilot.group.updateMatrix();
    this.pilot.pose(pose, g.brakeL, g.brakeR, g.shift, g.bar, s.runSpeed, dt, canopyPitch, { place: this.place.multiplyMatrices(this.group.matrix, this.pilot.group.matrix), ground });

    const hy = g.pilotY + HANG;
    this.canopy.group.position.set(0, 0, 0);
    this.canopy.group.quaternion.identity();
    // backwards from overhead, about the hang point, until it lies on the ground
    const lies = canopyPitch > 0.2 ? clamp01(1 - (s.layAngle() - canopyPitch) / 0.55) : 0;
    if (canopyPitch !== 0) {
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), canopyPitch);
      this.canopy.group.quaternion.copy(q);
      const at = this.canopy.group.position.set(0, hy, 0).sub(new THREE.Vector3(0, hy, 0).applyQuaternion(q));
      if (lies) {
        // on the ground it leans with the slope, about its own middle
        const mid = new THREE.Vector3(0, g.canopyY, 0).applyQuaternion(q).add(at), lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), s.layRoll * lies);
        at.sub(mid).applyQuaternion(lean).add(mid);
        this.canopy.group.quaternion.premultiply(lean);
      }
    }
    if (lies) {
      this.canopy.group.updateMatrix();
      this.canopy.drape(this.place.multiplyMatrices(this.group.matrix, this.canopy.group.matrix), ground);
      this.canopy.lain(this.place, clamp01(lies * 3 - 2));
    } else shared.uLainGeo.value.w = 0;
    this.canopy.update(g, time, s.rough, inflation, this.turn.multiplyQuaternions(this.bodyQ, this.canopy.group.quaternion), lies);
    this.shadePilot(clamp01(1.2 - 3 * Math.abs(canopyPitch)) * inflation, dt);
  }

  private readonly place = new THREE.Matrix4();
  private readonly turn = new THREE.Quaternion();
  private shade = -1;
  /** Does the wing stand between the sun and the pilot? */
  private shadePilot(over: number, dt: number) {
    const g = this.g, s = shared.uSunDir.value, d = new THREE.Vector3(s.x, s.y, s.z).applyQuaternion(this.bodyQ.clone().invert());
    let k = 0;
    if (over && d.y > 0.05) {
      // the ray from the pilot meets the arc of the wing at this angle and depth
      const cy = g.canopyY - g.arcRadius - g.pilotY, b = d.y * cy, l2 = d.x * d.x + d.y * d.y, t = (b + Math.sqrt(Math.max(0, b * b - l2 * (cy * cy - g.arcRadius * g.arcRadius)))) / l2;
      const phi = Math.atan2(d.x * t, d.y * t - cy), z = d.z * t, c = g.chord * 1.24;
      k = clamp01((g.arcHalf - Math.abs(phi)) * 8) * clamp01((z + 0.28 * c + 0.25) * 2.5) * clamp01((0.72 * c + 0.25 - z) * 2.5) * over;
    }
    this.shade = this.shade < 0 ? k : damp(this.shade, k, 18, dt);
    const L = shared.uSunLight.value, col = this.canopy.color, q = 0.16 * this.shade * Math.max(0, s.y);
    // a reflecting screen is as bright as the day, but always to be read
    this.pilot.screen.material.color.setScalar(clamp(0.45 + 0.55 * (L.y * Math.max(0, s.y) + shared.uAmbient.value.y) * shared.uExposure.value, 0.5, 1));
    this.pilot.setLight(1 - 0.86 * this.shade, L.x * col.x * q, L.y * col.y * q, L.z * col.z * q);
  }

  /** Pictures since the shadow was last drawn. */
  private since = 3;
  /** The glider as the sun sees it. */
  private shadowPicture(renderer: THREE.WebGLRenderer) {
    const { g, shadowCam: c } = this, s = shared.uSunDir.value;
    this.shadowHolder.position.set(0, 0, 0);
    this.shadowHolder.quaternion.copy(this.group.quaternion);
    this.canopy.shadow.position.copy(this.canopy.group.position);
    this.canopy.shadow.quaternion.copy(this.canopy.group.quaternion);
    this.pilot.figure(this.figure);
    // a picture that just holds both the wing, wherever it is, and the pilot
    const wing = new THREE.Vector3(0, g.canopyY - 1, 0).applyQuaternion(this.canopy.group.quaternion).add(this.canopy.group.position), mid = new THREE.Vector3(0, g.pilotY - 0.3, 0);
    const R = Math.hypot(wing.distanceTo(mid) / 2, g.arcRadius * Math.sin(g.arcHalf)) + 1.3;
    c.left = c.bottom = -R; c.right = c.top = R;
    c.updateProjectionMatrix();
    mid.add(wing).multiplyScalar(0.5).applyQuaternion(this.group.quaternion);
    c.position.copy(mid);
    c.up.set(0, 0, -1);
    if (Math.abs(s.z) > 0.95) c.up.set(1, 0, 0);
    c.lookAt(mid.clone().sub(s));
    c.updateMatrixWorld();
    const old = renderer.getRenderTarget(), auto = renderer.autoClear;
    const cc = new THREE.Color();
    renderer.getClearColor(cc);
    const ca = renderer.getClearAlpha();
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 1);
    renderer.autoClear = true;
    renderer.render(this.shadowScene, c);
    renderer.setRenderTarget(old);
    renderer.setClearColor(cc, ca);
    renderer.autoClear = auto;
  }

  /** Draw the shadow picture and set up the projection for the terrain shader. */
  renderShadow(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, groundY: number) {
    this.pilot.seen((2 * camera.position.distanceTo(this.group.position)) / (camera.projectionMatrix.elements[5] * renderer.domElement.height));
    const s = shared.uSunDir.value;
    if (s.y < 0.06) { shared.uGliderShade.value = 0; return; }
    const g = this.g;
    const h = Math.max(0, g.pos[1] - groundY);
    const dist = h / s.y;
    // At this distance the sun's disc blurs the edges by dist / 107.
    const blur = dist / 107;
    const fade = clamp01(1.25 - blur / 7);
    if (fade <= 0) { shared.uGliderShade.value = 0; return; }
    const c = this.shadowCam;
    // high up it is a soft stain: now and then a new picture of it will do, moved along with the glider
    if (blur < 1.2 || ++this.since % 4 === 0) this.shadowPicture(renderer);
    // camera-relative point -> shadow picture
    const at = this.group.position, rel = new THREE.Matrix4().makeTranslation(camera.position.x - at.x, camera.position.y - at.y, camera.position.z - at.z);
    const m = new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
    const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    shared.uGliderMat.value.copy(bias).multiply(m).multiply(rel);
    shared.uGliderMap.value = this.target.texture;
    shared.uGliderShade.value = lerp(0, 0.8, fade);
    shared.uGliderLod.value = Math.max(0.4, Math.log2((blur * SHADOW_RES) / (2 * c.right)));
  }

  setFirstPerson(v: boolean) {
    this.pilot.setFirstPerson(v);
  }

  dispose() {
    this.canopy.dispose();
    this.pilot.dispose();
    this.target.dispose();
    this.figure.geometry.dispose();
    (this.figure.material as THREE.Material).dispose();
    this.figure.dispose();
  }
}
