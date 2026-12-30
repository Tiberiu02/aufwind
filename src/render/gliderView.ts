/** Canopy and pilot together, plus the shadow they cast on the ground. */
import * as THREE from 'three';
import { clamp, clamp01, damp, lerp } from '../core/math';
import type { Glider } from '../sim/glider';
import { CanopyView, HANG } from './canopy';
import { PilotView, type Pose } from './pilot';
import { shared } from './shared';

const SHADOW_SIZE = 26; // metres covered by the shadow picture
const SHADOW_RES = 256;

export class GliderView {
  readonly group = new THREE.Group();
  readonly canopy: CanopyView;
  readonly pilot: PilotView;
  readonly screenTexture: THREE.Texture;
  private readonly shadowScene = new THREE.Scene();
  private readonly shadowCam = new THREE.OrthographicCamera(-SHADOW_SIZE / 2, SHADOW_SIZE / 2, SHADOW_SIZE / 2, -SHADOW_SIZE / 2, -60, 60);
  private readonly target: THREE.WebGLRenderTarget;
  private readonly shadowHolder = new THREE.Group();
  private readonly pilotBlob: THREE.Mesh;
  private readonly bodyQ = new THREE.Quaternion();
  /** Pilot swing relative to the canopy, for show. */
  private swingX = 0;
  private swingZ = 0;

  constructor(readonly g: Glider, screenTexture: THREE.Texture, high: boolean) {
    this.screenTexture = screenTexture;
    this.canopy = new CanopyView(g.spec, g, high);
    this.pilot = new PilotView(g.spec, screenTexture);
    this.pilot.group.position.y = g.pilotY + HANG;
    this.group.add(this.canopy.group, this.pilot.group);
    this.target = new THREE.WebGLRenderTarget(SHADOW_RES, SHADOW_RES, { format: THREE.RedFormat, type: THREE.UnsignedByteType, depthBuffer: false, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    this.shadowScene.add(this.shadowHolder);
    this.shadowHolder.add(this.canopy.shadow);
    this.pilotBlob = new THREE.Mesh(new THREE.SphereGeometry(0.42, 10, 8), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
    this.pilotBlob.scale.set(0.8, 1.4, 1.6);
    this.pilotBlob.position.y = g.pilotY;
    this.shadowHolder.add(this.pilotBlob);
  }

  /** World position of the hang point. */
  hang(out: THREE.Vector3) {
    return out.set(0, this.g.pilotY + HANG, 0).applyQuaternion(this.bodyQ).add(new THREE.Vector3(this.g.pos[0], this.g.pos[1], this.g.pos[2]));
  }

  get quaternion() {
    return this.bodyQ;
  }

  /**
   * @param canopyPitch extra backwards rotation of the canopy about the hang point (launch, landing)
   * @param layRoll slope of the ground across a wing that lies on it
   * @param ground height of the ground, for cloth that lies on it
   * @param inflation how much shape the canopy has
   */
  update(time: number, dt: number, pose: Pose, groundSpeed: number, rough: number, canopyPitch = 0, inflation = 1, footY = -1.32, brakes?: [number, number], layRoll = 0, ground?: (x: number, z: number) => number) {
    const g = this.g;
    this.bodyQ.set(g.q[0], g.q[1], g.q[2], g.q[3]);
    this.group.position.set(g.pos[0], g.pos[1], g.pos[2]);
    this.group.quaternion.copy(this.bodyQ);
    const bl = brakes ? brakes[0] : g.brakeL, br = brakes ? brakes[1] : g.brakeR;
    this.pilot.pose(pose, bl, br, g.shift, g.bar, groundSpeed, dt, footY);
    // The body lags behind the wing a little.
    const tx = pose === 'fly' ? clamp(-g.acc[2] * 0.035 + g.w[0] * 0.10, -0.35, 0.35) : 0, tz = pose === 'fly' ? clamp(g.acc[0] * 0.03 - g.w[2] * 0.08, -0.25, 0.25) : 0;
    this.swingX = damp(this.swingX, tx, 5, dt);
    this.swingZ = damp(this.swingZ, tz, 5, dt);
    this.pilot.group.rotation.set(this.swingX, 0, this.swingZ);

    const hy = g.pilotY + HANG;
    const hands: [THREE.Vector3, THREE.Vector3] = [this.pilot.hands[0].clone(), this.pilot.hands[1].clone()];
    hands[0].y += hy; hands[1].y += hy;
    this.canopy.group.position.set(0, 0, 0);
    this.canopy.group.quaternion.identity();
    const lies = clamp01((canopyPitch - 0.7) / 0.4);
    if (canopyPitch !== 0) {
      // rotate about the hang point
      const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), canopyPitch);
      this.canopy.group.quaternion.copy(q);
      const at = this.canopy.group.position.set(0, hy, 0).sub(new THREE.Vector3(0, hy, 0).applyQuaternion(q));
      if (lies * layRoll !== 0) {
        // on the ground it leans with the slope, about its own middle
        const mid = new THREE.Vector3(0, g.canopyY, 0).applyQuaternion(q).add(at), lean = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), layRoll * lies);
        at.sub(mid).applyQuaternion(lean).add(mid);
        this.canopy.group.quaternion.premultiply(lean);
      }
    }
    if (lies && ground) {
      this.group.updateMatrix(); this.canopy.group.updateMatrix();
      this.canopy.drape(this.place.multiplyMatrices(this.group.matrix, this.canopy.group.matrix), ground);
    }
    this.canopy.update(g, time, rough, inflation, hands, lies);
    this.shadePilot(pose === 'fly' ? 1 : 0, inflation);
  }

  private readonly place = new THREE.Matrix4();
  private shade = 0;
  /** Does the wing stand between the sun and the pilot? */
  private shadePilot(flying: number, inflation: number) {
    const g = this.g, s = shared.uSunDir.value, d = new THREE.Vector3(s.x, s.y, s.z).applyQuaternion(this.bodyQ.clone().invert());
    let k = 0;
    if (flying && d.y > 0.05) {
      // the ray from the pilot meets the arc of the wing at this angle and depth
      const cy = g.canopyY - g.arcRadius - g.pilotY, b = d.y * cy, l2 = d.x * d.x + d.y * d.y, t = (b + Math.sqrt(Math.max(0, b * b - l2 * (cy * cy - g.arcRadius * g.arcRadius)))) / l2;
      const phi = Math.atan2(d.x * t, d.y * t - cy), z = d.z * t, c = g.chord * 1.24;
      k = clamp01((g.arcHalf - Math.abs(phi)) * 8) * clamp01((z + 0.28 * c + 0.25) * 2.5) * clamp01((0.72 * c + 0.25 - z) * 2.5) * inflation;
    }
    this.shade += (k - this.shade) * 0.3;
    const L = shared.uSunLight.value, col = this.canopy.color, q = 0.16 * this.shade * Math.max(0, s.y);
    this.pilot.setLight(1 - 0.86 * this.shade, L.x * col.x * q, L.y * col.y * q, L.z * col.z * q);
  }

  /** Draw the shadow picture and set up the projection for the terrain shader. */
  renderShadow(renderer: THREE.WebGLRenderer, camera: THREE.Camera, groundY: number) {
    const s = shared.uSunDir.value;
    if (s.y < 0.06) { shared.uGliderShade.value = 0; return; }
    const g = this.g;
    const h = Math.max(0, g.pos[1] - groundY);
    const dist = h / s.y;
    // At this distance the sun's disc blurs the edges by dist / 107.
    const blur = dist / 107;
    const fade = clamp01(1.25 - blur / 7);
    if (fade <= 0) { shared.uGliderShade.value = 0; return; }
    this.shadowHolder.position.set(0, 0, 0);
    this.shadowHolder.quaternion.copy(this.group.quaternion);
    this.canopy.shadow.position.copy(this.canopy.group.position);
    this.canopy.shadow.quaternion.copy(this.canopy.group.quaternion);
    const c = this.shadowCam;
    const mid = new THREE.Vector3(0, 3, 0).applyQuaternion(this.group.quaternion);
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
    // camera-relative point -> shadow picture
    const rel = new THREE.Matrix4().makeTranslation(camera.position.x - g.pos[0], camera.position.y - g.pos[1], camera.position.z - g.pos[2]);
    const m = new THREE.Matrix4().multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
    const bias = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    shared.uGliderMat.value.copy(bias).multiply(m).multiply(rel);
    shared.uGliderMap.value = this.target.texture;
    shared.uGliderShade.value = lerp(0, 0.8, fade);
    shared.uGliderLod.value = Math.max(0, Math.log2((blur * SHADOW_RES) / SHADOW_SIZE));
  }

  setFirstPerson(v: boolean) {
    this.pilot.setFirstPerson(v);
  }

  dispose() {
    this.canopy.dispose();
    this.pilot.dispose();
    this.target.dispose();
    this.pilotBlob.geometry.dispose();
  }
}
