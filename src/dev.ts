/** Development viewer: /dev.html?lat=..&lon=..&src=swisstopo&dem=16&cam=x,y,z&look=yaw,pitch&time=11 */
import * as THREE from 'three';
import { DEG } from './core/math';
import { makeDetailTexture, shared } from './render/shared';
import { Sky } from './render/sky';
import { sunDirection } from './world/atmosphere';
import { GeoFrame } from './world/geo';
import { IMAGERY, type ImageryId } from './world/sources';
import { Terrain } from './world/terrain';
import { GliderView } from './render/gliderView';
import { Glider } from './sim/glider';
import { wingById } from './sim/wings';

const W = window as unknown as Record<string, unknown>;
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
const terrain = new Terrain({ geo, imagery: IMAGERY[src], elevationMax: num('dem', 16), cells: num('cells', 128), workers: 3, detail: num('detail', 1.2), budget: 400, maxAnisotropy: renderer.capabilities.getMaxAnisotropy(), relief: 256, surface: 512, lidar: src === 'swisstopo', trees: 0, mirror: 11 });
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
W.terrain = terrain; W.cam = cam; W.shared = shared; W.THREE = THREE; W.sky = sky;
let gv: GliderView | null = null;
if (q.has('wing')) {
  const g = new Glider(wingById(q.get('wing')!));
  const cv = document.createElement('canvas'); cv.width = 256; cv.height = 160;
  const cx = cv.getContext('2d')!; cx.fillStyle = '#dfe6dc'; cx.fillRect(0, 0, 256, 160); cx.fillStyle = '#111'; cx.font = 'bold 60px sans-serif'; cx.fillText('+2.4', 20, 80);
  gv = new GliderView(g, new THREE.CanvasTexture(cv), true);
  g.reset(0, c[1], 0, num('hdg', 0) * DEG);
  g.brakeL = num('bl', 0); g.brakeR = num('br', 0); g.shift = num('shift', 0); g.bar = num('bar', 0);
  const inf = q.get('infl')?.split(',').map(Number); inf?.forEach((v, i) => (g.infl[i] = v));
  scene.add(gv.group);
  W.gv = gv; W.g = g;
}
let quiet = 0;
function frame() {
  if (agl) cam.position.y = c[1] + terrain.heightAt(c[0], c[2]);
  cam.updateMatrixWorld();
  sky.update(cam.position.y);
  terrain.update(cam, innerHeight, 8);
  if (gv) {
    const pose = (q.get('pose') ?? 'fly') as 'fly';
    for (let i = 0; i < 4; i++) gv.update(num('t', 3), 0.3, pose, num('spd', 0), 0.2, num('cp', 0), num('inflation', 1));
    if (q.has('orbit')) {
      const [yaw, pit, dist, ty] = q.get('orbit')!.split(',').map(Number);
      const tgt = new THREE.Vector3(gv.g.pos[0], gv.g.pos[1] + (ty ?? 2.5), gv.g.pos[2]);
      cam.position.set(Math.sin(yaw * DEG) * Math.cos(pit * DEG), Math.sin(pit * DEG), -Math.cos(yaw * DEG) * Math.cos(pit * DEG)).multiplyScalar(dist).add(tgt);
      cam.lookAt(tgt);
      cam.near = 0.2; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    }
    if (q.has('fpv')) {
      gv.setFirstPerson(true);
      const [yaw, pit] = q.get('fpv')!.split(',').map(Number);
      gv.hang(cam.position); cam.position.add(new THREE.Vector3(0, 0.27, 0.10).applyQuaternion(gv.quaternion));
      cam.quaternion.copy(gv.quaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(pit * DEG, -yaw * DEG, 0, 'YXZ')));
      cam.near = 0.08; cam.updateProjectionMatrix(); cam.updateMatrixWorld();
    }
    gv.renderShadow(renderer, cam, terrain.heightAt(0, 0));
  }
  renderer.render(scene, cam);
  quiet = terrain.pending === 0 && terrain.rootsReady ? quiet + 1 : 0;
  W.done = quiet > 3;
  W.stats = { drawn: terrain.drawn, gpu: terrain.gpuNodes, pending: terrain.pending, tris: renderer.info.render.triangles, fail: terrain.failures };
  requestAnimationFrame(frame);
}
frame();
