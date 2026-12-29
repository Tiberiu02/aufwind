/** Development viewer: /dev.html?lat=..&lon=..&src=swisstopo&dem=16&cam=x,y,z&look=yaw,pitch&time=11 */
import * as THREE from 'three';
import { DEG } from './core/math';
import { makeDetailTexture, shared } from './render/shared';
import { Sky } from './render/sky';
import { sunDirection } from './world/atmosphere';
import { GeoFrame } from './world/geo';
import { IMAGERY, type ImageryId } from './world/sources';
import { Terrain } from './world/terrain';

const q = new URLSearchParams(location.search);
const num = (k: string, d: number) => (q.has(k) ? Number(q.get(k)) : d);
const canvas = document.querySelector('canvas')!;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', reversedDepthBuffer: true });
renderer.setPixelRatio(1);
renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
const cam = new THREE.PerspectiveCamera(num('fov', 60), innerWidth / innerHeight, 1, 200000);
const scene = new THREE.Scene();
shared.uDetail.value = makeDetailTexture();
const geo = new GeoFrame({ lat: num('lat', 46.6863), lon: num('lon', 7.8632) });
const src = (q.get('src') ?? 'swisstopo') as ImageryId;
const terrain = new Terrain({ geo, imagery: IMAGERY[src], elevationMax: num('dem', 16), cells: num('cells', 128), workers: 3, detail: num('detail', 1.2), budget: 400, maxAnisotropy: renderer.capabilities.getMaxAnisotropy() });
scene.add(terrain.group);
const sky = new Sky(renderer.capabilities.reversedDepthBuffer);
sky.haze = num('haze', 6);
scene.add(sky.mesh);
sky.setSun(...sunDirection(geo.origin.lat, 200, num('time', 11)));
const c = (q.get('cam') ?? '0,2000,6000').split(',').map(Number);
const l = (q.get('look') ?? '0,-15').split(',').map(Number);
let agl = q.has('agl');
cam.position.set(c[0], c[1], c[2]);
cam.rotation.order = 'YXZ';
cam.rotation.set(l[1] * DEG, -l[0] * DEG, 0);
sky.computeNow(c[1]);
function resize() {
  renderer.setSize(innerWidth, innerHeight, false);
  cam.aspect = innerWidth / innerHeight;
  cam.updateProjectionMatrix();
}
resize();
const W = window as unknown as Record<string, unknown>;
W.terrain = terrain; W.cam = cam; W.shared = shared; W.THREE = THREE; W.sky = sky;
let quiet = 0;
function frame() {
  if (agl) cam.position.y = c[1] + terrain.heightAt(c[0], c[2]);
  cam.updateMatrixWorld();
  sky.update(cam.position.y);
  terrain.update(cam, innerHeight, 8);
  renderer.render(scene, cam);
  quiet = terrain.pending === 0 && terrain.rootsReady ? quiet + 1 : 0;
  W.done = quiet > 3;
  W.stats = { drawn: terrain.drawn, gpu: terrain.gpuNodes, pending: terrain.pending, tris: renderer.info.render.triangles, fail: terrain.failures };
  requestAnimationFrame(frame);
}
frame();
