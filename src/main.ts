import * as THREE from 'three';
import { DEG } from './core/math';
import { CameraRig, type CameraMode } from './game/camera';
import { Input } from './game/input';
import { Session } from './game/session';
import { siteById } from './game/sites';
import { World, defaultConditions } from './game/world';
import { GliderView } from './render/gliderView';
import { Stage, guessQuality, type QualityName } from './render/stage';
import { wingById } from './sim/wings';

const q = new URLSearchParams(location.search);
const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const stage = new Stage(canvas, (q.get('q') as QualityName) ?? guessQuality());
const site = siteById(q.get('site') ?? 'interlaken');
const world = new World(stage, site, defaultConditions(site));
const input = new Input(canvas);
input.enabled = true;
const cv = document.createElement('canvas');
cv.width = 256; cv.height = 160;
const screen = new THREE.CanvasTexture(cv);
const session = new Session(wingById(q.get('wing') ?? 'kite'), world.weather, world, world.geo, site.launch, site.landing);
const view = new GliderView(session.g, screen, true);
stage.scene.add(view.group);
const rig = new CameraRig(stage.camera, (x, z) => world.heightAt(x, z));
rig.set((q.get('view') as CameraMode) ?? 'chase');
input.onLook = (x, y) => rig.look(x, y);
input.onZoom = (d) => rig.scroll(d);
input.onAction = (a) => { if (a === 'camera') rig.next(); };
stage.sky.computeNow(site.launch.altitude);

let last = performance.now(), quiet = 0, time = 0;
function frame(now: number) {
  const real = now - last;
  const dt = Math.min(0.1, real / 1000);
  last = now;
  time += dt;
  session.settle();
  const inp = input.update(dt);
  if (world.ready && !(window as unknown as { __freeze?: boolean }).__freeze) session.update(dt, inp);
  draw(dt);
  stage.adapt(real);
  quiet = world.terrain.pending === 0 && world.ready && world.scenery.loadedTiles > 5 ? quiet + 1 : 0;
  Object.assign(window, { done: quiet > 25, stats: { phase: session.phase, alt: session.g.pos[1], drawn: world.terrain.drawn, gpu: world.terrain.gpuNodes, tris: stage.renderer.info.render.triangles, fail: world.terrain.failures, chunks: world.scenery.treeChunks, vt: world.scenery.loadedTiles, cables: world.scenery.cableCount } });
  requestAnimationFrame(frame);
}
function draw(dt: number) {
  const pose = session.phase === 'fly' ? (session.agl < 7 ? 'stand' : 'fly') : session.phase === 'crashed' ? 'fallen' : session.runSpeed > 0.3 ? 'run' : 'stand';
  view.update(time, dt, pose, session.runSpeed, session.rough, session.canopyPitch, session.inflation, session.footY);
  rig.update(dt, session, view);
  stage.camera.updateMatrixWorld();
  world.update(dt, { x: session.g.pos[0], y: session.g.pos[1], z: session.g.pos[2] });
  view.renderShadow(stage.renderer, stage.camera, world.heightAt(session.g.pos[0], session.g.pos[2]));
  stage.render(time);
}
requestAnimationFrame(frame);
Object.assign(window, { session, world, stage, input, rig, view, THREE, DEG, draw });
