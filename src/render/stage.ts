/** Renderer, scene and picture quality, including automatic resolution to hold the frame rate. */
import * as THREE from 'three';
import { cores } from '../core/device';
import type { ForestQuality } from '../world/forest';
import { makeDetailTexture, shared } from './shared';
import { Glare } from './glare';
import { Pace, hand } from './pace';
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
  /** On a small page the ratio may be higher, up to this many million pixels. */
  pixels: number;
  /** Pixels a side of the relief per terrain node, and of the close-up surfaces. */
  relief: number;
  surface: number;
  /** Radius for houses, m. */
  scenery: number;
  /** Surveyed buildings this close to the eye, m; further away they are guessed. */
  survey: number;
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
  /** That fetch and prepare the ground, on processors with enough cores. */
  workers: number;
}

export const QUALITY: Record<QualityName, Quality> = {
  low: { name: 'low', cells: 32, detail: 2.5, budget: 90, maxPixelRatio: 1.25, pixels: 1.05, relief: 128, surface: 256, scenery: 700, survey: 0, clouds: 0.55, mirror: 0, life: { moving: 36, parked: 50, boats: 6, reach: 1000 }, volume: null, workers: 2, forest: { reach: 650, near: 26, density: 0.6, frame: 64, detail: 0.5, workers: 1 }, shadows: [{ half: 420, pixels: 1024 }] },
  medium: { name: 'medium', cells: 32, detail: 2.0, budget: 130, maxPixelRatio: 1.75, pixels: 2, relief: 128, surface: 512, scenery: 1200, survey: 320, clouds: 0.8, mirror: 7, life: { moving: 80, parked: 140, boats: 14, reach: 1500 }, volume: { share: 0.26, steps: 44, light: 4 }, workers: 3, forest: { reach: 1100, near: 50, density: 0.85, frame: 96, detail: 0.7, workers: 2 }, shadows: [{ half: 90, pixels: 1024 }, { half: 700, pixels: 1536 }] },
  high: { name: 'high', cells: 64, detail: 1.6, budget: 220, maxPixelRatio: 1.75, pixels: 3, relief: 256, surface: 512, scenery: 2200, survey: 520, clouds: 1, mirror: 11, life: { moving: 170, parked: 340, boats: 26, reach: 2300 }, volume: { share: 0.36, steps: 72, light: 5 }, workers: 3, forest: { reach: 1900, near: 95, density: 1, frame: 128, detail: 1, workers: 2 }, shadows: [{ half: 110, pixels: 2048 }, { half: 1000, pixels: 2048 }] },
  ultra: { name: 'ultra', cells: 128, detail: 1.15, budget: 380, maxPixelRatio: 2, pixels: 4.4, relief: 256, surface: 1024, scenery: 3200, survey: 760, clouds: 1.25, mirror: 14, life: { moving: 260, parked: 640, boats: 34, reach: 3000 }, volume: { share: 0.42, steps: 96, light: 6 }, workers: 4, forest: { reach: 3000, near: 140, density: 1, frame: 160, detail: 1, workers: 2 }, shadows: [{ half: 130, pixels: 2048 }, { half: 1400, pixels: 4096 }] },
};

/** First guess from the device; the player can change it and the resolution adapts anyway. */
export function guessQuality(): QualityName {
  const coarse = matchMedia('(pointer: coarse)').matches;
  if (/iPhone|iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) return 'medium'; // reports few cores, has a fast GPU
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 8;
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
  /** Frame rate and resolution. */
  readonly pace = new Pace();
  private readonly phone = matchMedia('(pointer: coarse)').matches && devicePixelRatio >= 1.8;
  /** Milliseconds the GPU spends on a picture; 0 where it cannot be measured. */
  gpuAvg = 0;
  private timer: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private readonly queries: WebGLQuery[] = [];
  private running: WebGLQuery | null = null;
  private tick = 0;
  /** Measurements still on their way that belong to another resolution. */
  private stale = 0;
  private fresh = true;
  /** Size on the page. On phones that is the whole screen, the part under the browser's bar too. */
  width = 1;
  height = 1;
  /** The part of the window that can be seen. Kept, because asking the page makes it lay itself out again. */
  readonly seen = { width: innerWidth, height: innerHeight };
  /** Something lies over the picture while the country is being built: loading comes before smooth motion. */
  covered = true;
  private stretched = true;
  /** The browser has taken the graphics card away, as phones do when they run out of memory: nothing can be drawn. */
  lost = false;
  onLost: () => void = () => {};
  /** It is back, and has forgotten everything. */
  onBack: () => void = () => {};

  constructor(readonly canvas: HTMLCanvasElement, q: QualityName) {
    this.quality = QUALITY[q];
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, stencil: false, powerPreference: 'high-performance', reversedDepthBuffer: true });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // materials encode their own output
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.sortObjects = true;
    this.renderer.info.autoReset = true;
    this.timer = this.clock();
    this.pace.halves = this.phone;
    shared.uDetail.value = makeDetailTexture();
    this.sky = new Sky(this.renderer.capabilities.reversedDepthBuffer);
    this.scene.add(this.sky.mesh);
    this.glare = new Glare(this.renderer, this.renderer.capabilities.reversedDepthBuffer);
    this.scene.add(this.glare.group);
    this.makeVolume();
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; this.onLost(); });
    canvas.addEventListener('webglcontextrestored', () => { this.lost = false; this.renew(); this.onBack(); });
    new ResizeObserver(() => this.fit()).observe(canvas);
    addEventListener('resize', () => { this.seen.width = innerWidth; this.seen.height = innerHeight; this.fit(); }); // the pixel ratio may change without the size
    this.apply();
  }

  private clock() {
    return this.renderer.getContext().getExtension('EXT_disjoint_timer_query_webgl2') as Stage['timer'];
  }

  /** three.js sends its own things to the card again by itself; the rest is made anew. */
  private renew() {
    this.timer = this.clock();
    this.queries.length = this.stale = 0;
    this.running = null;
    this.fresh = true;
    this.glare.renew();
    this.makeVolume();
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
    this.pace.reset(1);
    this.resize();
  }

  get maxAnisotropy() {
    return this.renderer.capabilities.getMaxAnisotropy();
  }

  private dpr = 0;
  private fit() {
    if (this.canvas.clientWidth === this.width && this.canvas.clientHeight === this.height && devicePixelRatio === this.dpr) return;
    this.pace.reset();
    this.resize();
  }

  /** Takes effect with the next picture. A new size wipes the canvas, so doing it any earlier would show an empty one. */
  resize() {
    this.stretched = true;
  }

  private apply() {
    this.stretched = false;
    const w = Math.max(1, this.canvas.clientWidth), h = Math.max(1, this.canvas.clientHeight);
    this.width = w; this.height = h; this.dpr = devicePixelRatio;
    const q = this.quality, full = Math.min(devicePixelRatio || 1, Math.max(q.maxPixelRatio, Math.sqrt((q.pixels * 1e6) / (w * h))));
    if (this.phone) this.pace.steps = hand(full);
    this.renderer.setPixelRatio(full * this.pace.scale);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /**
   * Shaders are being built. Drawing with them now would make the page wait for one after the other, on phones for
   * seconds, in which nothing could be loaded either.
   */
  get building() {
    return this.builds > 0;
  }
  private builds = 0;

  /** Builds the shaders of everything in the scene, hidden things too, so that none has to be built in mid-flight. */
  async warmUp(...more: THREE.Scene[]) {
    const r = this.renderer;
    if (!r.extensions.has('KHR_parallel_shader_compile')) { r.compile(this.scene, this.camera); return; }
    this.builds++;
    const all = [this.scene, ...more, ...(this.volume ? [this.volume.shaders] : [])].map((s) => r.compileAsync(s, this.camera).catch(() => {}));
    await Promise.race([Promise.all(all), new Promise((f) => setTimeout(f, 10000))]);
    this.builds--;
  }

  /** Vertical resolution actually rendered. */
  get pixels() {
    return this.renderer.domElement.height;
  }

  /** After every picture: time since the last one, and the processor's part of it. */
  adapt(ms: number, cpu: number) {
    if (document.hidden || this.covered || !this.pace.drawn(ms, cpu, this.gpuAvg)) return;
    this.stale = this.queries.length + (this.running ? 1 : 0);
    this.fresh = true;
    this.resize();
  }

  /** Start of a picture: from here on the GPU's time counts. */
  begin() {
    if (this.stretched) this.apply();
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
      if (this.stale > 0) this.stale--;
      else if (!gl.getParameter(x.GPU_DISJOINT_EXT) && ms > 0) { this.gpuAvg = this.fresh ? ms : this.gpuAvg + (Math.min(ms, 60) - this.gpuAvg) * 0.12; this.fresh = false; }
      gl.deleteQuery(f);
    }
  }
}
