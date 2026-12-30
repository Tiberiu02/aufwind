import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { Units, type Settings } from '../src/game/store';
import type { World } from '../src/game/world';
import { Labels } from '../src/ui/labels';

/** What is drawn in one picture: the canvas of each name, with its opacity. */
let drawn = new Map<unknown, number>();

beforeAll(() => {
  const context = () => ({
    globalAlpha: 1, font: '', measureText: (t: string) => ({ width: t.length * 7 }), drawImage(this: { globalAlpha: number }, i: unknown) { drawn.set(i, this.globalAlpha); },
    setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() {}, fill() {}, scale() {}, strokeText() {}, fillText() {},
  });
  const canvas = () => { const c = context(); return { width: 0, height: 0, getContext: () => c }; };
  Object.assign(globalThis, { devicePixelRatio: 1, document: { createElement: canvas, fonts: { check: () => true } } });
});

const labels = (peaks: { name: string; x: number; y: number; z: number }[]) => {
  const l = new Labels({ append() {} } as unknown as HTMLElement, new Units({ units: 'metric' } as Settings));
  l.attach({ site: { peaks: peaks.map((p) => ({ name: p.name, ele: p.y, lat: p.z, lon: p.x })) }, geo: { toLocal: (p: { lat: number; lon: number }) => ({ x: p.lon, z: p.lat }) }, scenery: { labels: [] }, cond: {}, heightAt: () => 0 } as unknown as World);
  return l;
};
const camera = () => { const c = new THREE.PerspectiveCamera(60, 16 / 9, 1, 1e5); c.position.set(0, 1500, 0); return c; };

describe('names in the landscape', () => {
  it('fade in and out instead of popping, also when two of them cross', () => {
    // flying past: the near peak moves across the far one
    const l = labels([{ name: 'Near peak', x: 300, y: 2000, z: -9000 }, { name: 'Far and higher', x: 0, y: 2700, z: -21000 }]), cam = camera();
    let last = drawn = new Map(), jump = 0, most = 0;
    for (let k = 0; k < 900; k++) {
      cam.position.x = -2500 + k * 6; cam.updateMatrixWorld();
      drawn = new Map();
      l.update(1 / 60, cam, 1280, 720);
      for (const i of new Set([...drawn.keys(), ...last.keys()])) jump = Math.max(jump, Math.abs((drawn.get(i) ?? 0) - (last.get(i) ?? 0)));
      most = Math.max(most, drawn.size);
      last = drawn;
    }
    expect(most).toBe(2);
    expect(jump).toBeLessThan(0.18);
  });
  it('make way for the glider and come back', () => {
    const l = labels([{ name: 'Peak', x: 0, y: 1700, z: -9000 }]), cam = camera(), at = { x: 0, y: 1504, z: -30, r: 5 };
    const run = (n: number, clear?: typeof at) => { for (let k = 0; k < n; k++) { drawn = new Map(); cam.updateMatrixWorld(); l.update(1 / 60, cam, 1280, 720, clear); } return [...drawn.values()][0] ?? 0; };
    expect(run(120)).toBeGreaterThan(0.95);
    expect(run(5, at)).toBeGreaterThan(0.1);
    expect(run(60, at)).toBe(0);
    expect(run(120)).toBeGreaterThan(0.95);
  });
});
