/** Renderer, scene and picture quality, including automatic resolution to hold the frame rate. */
import * as THREE from 'three';
import { clamp } from '../core/math';
import { makeDetailTexture, shared } from './shared';
import { Sky } from './sky';

export type QualityName = 'low' | 'medium' | 'high' | 'ultra';

export interface Quality {
  name: QualityName;
  /** Elevation cells per terrain node side. */
  cells: number;
  /** Photo pixels per screen pixel before a node is refined. */
  detail: number;
  /** Terrain nodes kept in memory. */
  budget: number;
  maxPixelRatio: number;
  /** Radius for trees and houses, m, and tree count. */
  scenery: number;
  trees: number;
  clouds: number;
  workers: number;
}

export const QUALITY: Record<QualityName, Quality> = {
  low: { name: 'low', cells: 64, detail: 2.1, budget: 110, maxPixelRatio: 1.25, scenery: 450, trees: 2500, clouds: 0.55, workers: 2 },
  medium: { name: 'medium', cells: 64, detail: 1.6, budget: 170, maxPixelRatio: 1.75, scenery: 700, trees: 6000, clouds: 0.8, workers: 2 },
  high: { name: 'high', cells: 128, detail: 1.25, budget: 320, maxPixelRatio: 1.75, scenery: 1100, trees: 14000, clouds: 1, workers: 3 },
  ultra: { name: 'ultra', cells: 128, detail: 0.95, budget: 520, maxPixelRatio: 2, scenery: 1500, trees: 26000, clouds: 1.25, workers: 4 },
};

/** First guess from the device; the player can change it and the resolution adapts anyway. */
export function guessQuality(): QualityName {
  const coarse = matchMedia('(pointer: coarse)').matches;
  if (/iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) return 'medium'; // reports few cores, has a fast GPU
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 8;
  const cores = navigator.hardwareConcurrency ?? 4;
  if (coarse) return mem <= 3 || cores <= 4 ? 'low' : 'medium';
  return cores >= 8 && mem >= 8 ? 'high' : 'medium';
}

export class Stage {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(58, 1, 0.5, 160000);
  readonly sky: Sky;
  quality: Quality;
  /** Current share of the full resolution. */
  scale = 1;
  autoScale = true;
  private frameAvg = 16;
  private settle = 0;
  private before = 0;
  private futile = 0;
  width = 1;
  height = 1;
  onContextLost: () => void = () => {};

  constructor(readonly canvas: HTMLCanvasElement, q: QualityName) {
    this.quality = QUALITY[q];
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, stencil: false, powerPreference: 'high-performance', reversedDepthBuffer: true });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // materials encode their own output
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.sortObjects = true;
    this.renderer.info.autoReset = true;
    shared.uDetail.value = makeDetailTexture();
    this.sky = new Sky(this.renderer.capabilities.reversedDepthBuffer);
    this.scene.add(this.sky.mesh);
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.onContextLost(); });
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  setQuality(q: QualityName) {
    this.quality = QUALITY[q];
    this.scale = 1;
    this.resize();
  }

  get maxAnisotropy() {
    return this.renderer.capabilities.getMaxAnisotropy();
  }

  resize() {
    const w = Math.max(1, innerWidth), h = Math.max(1, innerHeight);
    this.width = w; this.height = h;
    const pr = Math.min(devicePixelRatio || 1, this.quality.maxPixelRatio) * this.scale;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Vertical resolution actually rendered. */
  get pixels() {
    return this.renderer.domElement.height;
  }

  /** Feed the real frame time; lowers or raises the resolution in small, infrequent steps. */
  adapt(ms: number) {
    if (!this.autoScale || ms > 250 || document.hidden) return;
    this.frameAvg += (ms - this.frameAvg) * 0.04;
    if (++this.settle < 75) return;
    this.settle = 0;
    const t = this.frameAvg, old = this.scale;
    if (this.before > 0) {
      // Did the last reduction help? If not, something else sets the pace, such as a battery saver.
      this.futile = t > this.before * 0.95 ? this.futile + 1 : 0;
      this.before = 0;
      if (this.futile >= 2) {
        this.futile = 0;
        this.settle = -1800;
        this.setScale(Math.min(1, old / (0.88 * 0.88)));
        return;
      }
    }
    if (t > 24) this.setScale(old * 0.88); else if (t > 19.5) this.setScale(old * 0.94); else if (t < 14.5 && old < 1) this.setScale(old * 1.05);
    if (this.scale < old) this.before = t;
  }

  private setScale(s: number) {
    s = clamp(s, 0.5, 1);
    if (Math.abs(s - this.scale) < 0.015) return;
    this.scale = s;
    this.resize();
  }

  get fps() {
    return 1000 / this.frameAvg;
  }

  render(time: number) {
    shared.uTime.value = time % 3600;
    this.renderer.render(this.scene, this.camera);
  }
}
