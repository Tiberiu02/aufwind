/** Renderer, scene and picture quality, including automatic resolution to hold the frame rate. */
import * as THREE from 'three';
import { clamp } from '../core/math';
import type { ForestQuality } from '../world/forest';
import { makeDetailTexture, shared } from './shared';
import { Glare } from './glare';
import { Sky } from './sky';
import { VolumeClouds, type VolumeQuality } from './volume';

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
  /** Pixels a side of the relief per terrain node, and of the close-up surfaces. */
  relief: number;
  surface: number;
  /** Radius for houses, m. */
  scenery: number;
  forest: ForestQuality;
  /** Sun shadow maps from near to far: half width in metres and pixels a side. */
  shadows: { half: number; pixels: number }[];
  clouds: number;
  /** Steps to look for mountains that mirror in water. */
  mirror: number;
  /** Moving and parked vehicles, boats, and how far away they are drawn. */
  life: { moving: number; parked: number; boats: number; reach: number };
  /** Clouds with volume: share of the resolution, steps along the view and towards the sun. */
  volume: VolumeQuality | null;
  workers: number;
}

export const QUALITY: Record<QualityName, Quality> = {
  low: { name: 'low', cells: 64, detail: 2.5, budget: 90, maxPixelRatio: 1.25, relief: 128, surface: 256, scenery: 700, clouds: 0.55, mirror: 0, life: { moving: 36, parked: 50, boats: 6, reach: 1000 }, volume: null, workers: 2, forest: { reach: 650, near: 26, density: 0.6, frame: 64, detail: 0.5, workers: 1 }, shadows: [{ half: 420, pixels: 1024 }] },
  medium: { name: 'medium', cells: 64, detail: 2.0, budget: 130, maxPixelRatio: 1.75, relief: 128, surface: 512, scenery: 1200, clouds: 0.8, mirror: 7, life: { moving: 80, parked: 140, boats: 14, reach: 1500 }, volume: { share: 0.2, steps: 44, light: 4 }, workers: 2, forest: { reach: 1100, near: 50, density: 0.85, frame: 96, detail: 0.7, workers: 1 }, shadows: [{ half: 90, pixels: 1024 }, { half: 700, pixels: 1536 }] },
  high: { name: 'high', cells: 64, detail: 1.6, budget: 220, maxPixelRatio: 1.75, relief: 256, surface: 512, scenery: 2200, clouds: 1, mirror: 11, life: { moving: 170, parked: 340, boats: 26, reach: 2300 }, volume: { share: 0.33, steps: 72, light: 5 }, workers: 3, forest: { reach: 1900, near: 95, density: 1, frame: 128, detail: 1, workers: 2 }, shadows: [{ half: 110, pixels: 2048 }, { half: 1000, pixels: 2048 }] },
  ultra: { name: 'ultra', cells: 128, detail: 1.15, budget: 380, maxPixelRatio: 2, relief: 256, surface: 1024, scenery: 3200, clouds: 1.25, mirror: 14, life: { moving: 260, parked: 640, boats: 34, reach: 3000 }, volume: { share: 0.4, steps: 96, light: 6 }, workers: 4, forest: { reach: 3000, near: 140, density: 1, frame: 160, detail: 1, workers: 2 }, shadows: [{ half: 130, pixels: 2048 }, { half: 1400, pixels: 4096 }] },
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
  readonly glare: Glare;
  volume: VolumeClouds | null = null;
  quality: Quality;
  /** Current share of the full resolution. */
  scale = 1;
  autoScale = true;
  private frameAvg = 16;
  private settle = 0;
  private cpuAvg = 3;
  /** Milliseconds the GPU spends on a picture; 0 where it cannot be measured. */
  gpuAvg = 0;
  private readonly timer: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private readonly queries: WebGLQuery[] = [];
  private running: WebGLQuery | null = null;
  private tick = 0;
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
    this.timer = this.renderer.getContext().getExtension('EXT_disjoint_timer_query_webgl2');
    shared.uDetail.value = makeDetailTexture();
    this.sky = new Sky(this.renderer.capabilities.reversedDepthBuffer);
    this.scene.add(this.sky.mesh);
    this.glare = new Glare(this.renderer, this.renderer.capabilities.reversedDepthBuffer);
    this.scene.add(this.glare.group);
    this.makeVolume();
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.onContextLost(); });
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  private makeVolume() {
    this.volume?.dispose();
    const v = this.quality.volume;
    this.volume = v && VolumeClouds.supported(this.renderer) ? new VolumeClouds(this.renderer, v) : null;
    if (this.volume) this.scene.add(this.volume.mesh);
  }

  setQuality(q: QualityName) {
    this.quality = QUALITY[q];
    this.makeVolume();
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

  /**
   * Feed the real frame time and the time the CPU needed for it; lowers or raises the resolution
   * in small, infrequent steps. Where the browser can time the GPU that decides, otherwise the
   * pace of the pictures does.
   */
  adapt(ms: number, cpu: number) {
    if (!this.autoScale || ms > 250 || document.hidden) return;
    this.frameAvg += (ms - this.frameAvg) * 0.04;
    this.cpuAvg += (cpu - this.cpuAvg) * 0.04;
    if (++this.settle < 75) return;
    this.settle = 0;
    const old = this.scale;
    if (this.gpuAvg > 0) {
      const busy = Math.max(this.gpuAvg, this.cpuAvg * 0.8);
      if (busy > 22) this.setScale(old * 0.82); else if (busy > 14.5) this.setScale(old * 0.92); else if (busy < 10.5) this.setScale(old * 1.05);
      return;
    }
    const t = this.frameAvg;
    if (this.before > 0) {
      // Did the last reduction help? If not, something else sets the pace, such as a battery saver.
      this.futile = t > this.before * 0.95 ? this.futile + 1 : 0;
      this.before = 0;
      if (this.futile >= 2) {
        this.futile = 0;
        this.settle = -1800;
        this.setScale(old / (0.88 * 0.88));
        return;
      }
    }
    if (t > 24) this.setScale(old * 0.88); else if (t > 19.5) this.setScale(old * 0.94); else if (t < 14.5) this.setScale(old * 1.05);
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

  /** Start of a picture: from here on the GPU's time counts. */
  begin() {
    const gl = this.renderer.getContext() as WebGL2RenderingContext, x = this.timer;
    if (!x || this.running || this.queries.length >= 3 || ++this.tick % 6 !== 0) return;
    this.running = gl.createQuery();
    if (this.running) gl.beginQuery(x.TIME_ELAPSED_EXT, this.running);
  }

  render(time: number) {
    shared.uTime.value = time % 3600;
    this.renderer.render(this.scene, this.camera);
    const gl = this.renderer.getContext() as WebGL2RenderingContext, x = this.timer;
    if (!x) return;
    if (this.running) { gl.endQuery(x.TIME_ELAPSED_EXT); this.queries.push(this.running); this.running = null; }
    const f = this.queries[0];
    if (f && gl.getQueryParameter(f, gl.QUERY_RESULT_AVAILABLE)) {
      this.queries.shift();
      const ms = (gl.getQueryParameter(f, gl.QUERY_RESULT) as number) / 1e6;
      if (!gl.getParameter(x.GPU_DISJOINT_EXT) && ms > 0) this.gpuAvg = this.gpuAvg ? this.gpuAvg + (Math.min(ms, 60) - this.gpuAvg) * 0.12 : ms;
      gl.deleteQuery(f);
    }
  }
}
