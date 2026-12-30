/** Everything that belongs to one site: terrain, sky, weather, and what stands on the ground. */
import * as THREE from 'three';
import { cores } from '../core/device';
import { COVER } from '../workers/cover';
import { DEG, clamp, damp, hashString, smoothstep } from '../core/math';
import { Clouds } from '../render/clouds';
import { shared } from '../render/shared';
import { SunShadows } from '../render/shadows';
import type { Stage } from '../render/stage';
import { Weather, groundHeat, type Conditions, type Thermal } from '../sim/weather';
import { sunDirection } from '../world/atmosphere';
import { GeoFrame } from '../world/geo';
import { IMAGERY } from '../world/sources';
import { Boats } from '../world/boats';
import { Falls } from '../world/falls';
import { Forest } from '../world/forest';
import { sway } from '../world/flora/flora';
import { Roads } from '../world/roads';
import { Scenery } from '../world/scenery';
import { hours, seasonAt, seasonal, type Season } from '../world/season';
import { Terrain } from '../world/terrain';
import { Grass } from '../render/grass';
import { groundPainted } from '../render/ground';
import { Mirror, water } from '../render/water';
import { LiftView } from '../render/lift';
import { Crowd } from '../render/crowd';
import { Props } from '../render/props';
import type { Ground } from './session';
import type { Site } from './sites';
import { Traffic } from './traffic';

/** How thick the sea of fog is, m. */
export const FOG_DEPTH = 95;

export class World implements Ground {
  readonly geo: GeoFrame;
  readonly terrain: Terrain;
  readonly scenery: Scenery;
  readonly forest: Forest;
  readonly roads: Roads;
  readonly boats: Boats;
  readonly falls: Falls;
  readonly shadows: SunShadows;
  private readonly ground = new THREE.Vector3();
  private readonly ahead = new THREE.Vector3();
  weather: Weather;
  readonly launch: { x: number; z: number };
  readonly landing: { x: number; z: number };
  readonly sun: [number, number, number] = [0, 1, 0];
  clouds: Clouds | null = null;
  readonly props: Props;
  readonly crowd: Crowd;
  readonly traffic: Traffic;
  private readonly grass: Grass | null;
  private readonly breeze = new Float64Array(3);
  /** Set to draw the rising air. */
  showLift = false;
  showTraffic = true;
  private lift: LiftView | null = null;
  private shadeTex: THREE.DataTexture | null = null;
  private readonly mirror: Mirror | null;
  private readonly draught = new Float64Array(3);
  private sunTimer = 0;
  private sunny = 1;
  private weatherReady: Promise<void> | null = null;
  private disposed = false;
  /** Clouds and mountain shadows are there. */
  private dressed = false;
  private followTimer = 3;
  private readonly rgb: [number, number, number] = [0, 0, 0];

  constructor(readonly stage: Stage, readonly site: Site, public cond: Conditions) {
    this.geo = new GeoFrame({ lat: (site.launch.lat + site.landing.lat) / 2, lon: (site.launch.lon + site.landing.lon) / 2 });
    this.launch = this.geo.toLocal(site.launch);
    this.landing = this.geo.toLocal(site.landing);
    const q = stage.quality, year = seasonAt({ lat: site.launch.lat, snow: site.snow }, cond.dayOfYear);
    this.terrain = new Terrain({
      season: seasonal(year), fog: !!cond.fog,
      geo: this.geo, imagery: IMAGERY[site.imagery], elevationMax: site.elevationMax, tint: site.tint ?? [1, 1, 1],
      cells: q.cells, workers: Math.min(q.workers, Math.max(2, cores - 3)), detail: q.detail, budget: q.budget, maxAnisotropy: Math.min(stage.maxAnisotropy, { low: 2, medium: 4, high: 4, ultra: 8 }[q.name]),
      relief: q.relief, surface: q.surface, lidar: site.swiss, trees: q.forest.reach, mirror: q.mirror, dune: site.id === 'pilat', renderer: stage.renderer,
    });
    stage.scene.add(this.terrain.group);
    this.mirror = q.mirror ? new Mirror(this.terrain, IMAGERY[site.imagery].grade) : null;
    this.shadows = new SunShadows(stage.renderer, q.shadows);
    const L = this.launch, T = this.landing, hd = site.launch.heading * DEG, a = Math.atan2(L.x - T.x, L.z - T.z);
    const clear = [
      { ax: L.x - Math.sin(hd) * 8, az: L.z + Math.cos(hd) * 8, bx: L.x + Math.sin(hd) * 140, bz: L.z - Math.cos(hd) * 140, r: 24 },
      { ax: T.x, az: T.z, bx: T.x + Math.sin(a) * 60, bz: T.z + Math.cos(a) * 60, r: 32 },
    ];
    this.scenery = new Scenery(this.geo, this.terrain, q, site.swiss || site.id === 'chamonix' || site.id === 'annecy' || (!!site.own && site.flora === 'alpine'), this.shadows, clear, site.swiss);
    stage.scene.add(this.scenery.group);
    const u = this.terrain.uniforms;
    clear.forEach((c, i) => { u.uClear.value[i].set(c.ax, c.az, c.bx, c.bz); u.uClearR.value.setComponent(i, c.r); });
    this.forest = new Forest(stage.renderer, this.geo, this.terrain, cores < 6 ? { ...q.forest, workers: 1 } : q.forest, site.flora, IMAGERY[site.imagery], site.swiss, site.larch ?? 0.15, this.shadows, clear, site.tint);
    this.scenery.forest = this.forest;
    stage.scene.add(this.forest.group);
    this.roads = new Roads(this.terrain, { ...q.life, leftHand: !!site.leftHand, train: site.train ?? null, postbus: site.swiss });
    this.scenery.roads = this.roads;
    this.boats = new Boats(this.terrain, q.life.boats, q.life.reach, site.swiss || site.id === 'annecy', (x, z) => this.scenery.waterAt(x, z));
    this.falls = new Falls(this.terrain);
    this.scenery.falls = this.falls;
    stage.scene.add(this.roads.group, this.boats.group, this.falls.group);
    this.applySun();
    this.weather = this.makeWeather();
    void this.startWeather();
    this.props = new Props(this);
    this.crowd = new Crowd(this);
    this.traffic = new Traffic(this, q.name === 'low' ? 6 : 10, q.name === 'low' ? 3 : 6);
    stage.scene.add(this.props.group, this.crowd.group, this.traffic.group);
    // Dunes have no grass. Satellite pictures do not show the clearing a launch in the woods lies in.
    const space = site.imagery === 'sentinel';
    this.grass = site.id === 'pilat' ? null : new Grass(this.terrain, IMAGERY[site.imagery].grade, q.name, this.landing, site.flora === 'alpine' || site.flora === 'mixed' ? 0.13 : 0.03, (x, z) => this.scenery.waterAt(x, z) || this.crowd.covers(x, z), space ? (x, z) => this.forest.cleared(x, z) && this.scenery.kindAt(x, z) === COVER.wood : undefined);
    if (this.grass) stage.scene.add(this.grass.group);
  }

  private makeWeather() {
    const { site, geo } = this;
    const c = { x: (this.launch.x + this.landing.x) / 2, z: (this.launch.z + this.landing.z) / 2 };
    return new Weather({
      terrain: this.terrain, geo, conditions: this.cond, sun: this.sun, centre: c, coastal: !!site.coastal, south: site.launch.lat < 0, snowLine: this.season.amount > 0.3 ? this.season.line : undefined, valleyWind: site.valleyWind ?? 1,
      launch: { ...this.launch, heading: site.launch.heading },
      hotspots: (site.hotspots ?? []).map((h) => ({ ...geo.toLocal(h), strength: h.strength })),
      colorAt: (x, z, o) => this.terrain.colorAt(x, z, o), seed: hashString(site.id),
    });
  }

  /** Apply new conditions without reloading the terrain. */
  setConditions(c: Conditions) {
    this.cond = c;
    this.applySun();
    this.weather.dispose();
    this.weather = this.makeWeather();
    this.weatherReady = null;
    this.dressed = false;
    return this.startWeather();
  }

  applySun() {
    const c = this.cond, lat = this.site.launch.lat, day = hours(lat, c.dayOfYear);
    this.season = seasonAt({ lat, snow: this.site.snow }, c.dayOfYear);
    shared.uSnow.value.set(this.season.line, this.season.amount, lat < 0 ? -1 : 1, 0);
    shared.uFall.value.set(this.season.gold, this.season.bare);
    void this.terrain.setLook(seasonal(this.season), !!c.fog, this.stage.camera);
    this.forest.flora.setBare(this.season.bare > 0.5);
    // how white the country is around the height one flies at
    this.stage.sky.snow = this.season.amount * smoothstep(900, -300, this.season.line - (this.site.launch.altitude * 0.7 + this.site.landing.altitude * 0.3));
    c.time = clamp(c.time, ...day);
    const s = sunDirection(lat, c.dayOfYear, c.time);
    this.sun[0] = s[0]; this.sun[1] = s[1]; this.sun[2] = s[2];
    this.lightTime = c.time;
    this.stage.sky.setSun(...s);
    this.stage.sky.haze = this.site.haze;
    this.stage.sky.cirrus = 0.55;
    // The waves keep their direction: turning them would make them slide over the lake.
    water.uWind.value.set(-Math.sin(c.windDir * DEG), Math.cos(c.windDir * DEG), Math.max(1.5, c.windSpeed / 3.6), c.base);
  }

  /** The nearest village, if its bells can be heard. */
  steeple: { x: number; z: number } | null = null;
  private steepleTimer = 0;
  /** How well one hears the church of the nearest village, 0..1; only where villages have church bells. */
  village(x: number, z: number, agl: number): number {
    const { lat, lon } = this.site.launch;
    if (lat < 36 || lat > 55 || lon < -10 || lon > 20) return 0;
    if (--this.steepleTimer < 0) {
      this.steepleTimer = 90;
      let best = 1800;
      this.steeple = null;
      for (const l of this.scenery.labels) if (l.kind === 'place' && /city|town|village/.test(l.cls)) { const d = Math.hypot(l.x - x, l.z - z); if (d < best) { best = d; this.steeple = l; } }
    }
    const s = this.steeple;
    return s ? clamp(1 - Math.hypot(s.x - x, s.z - z) / 1800, 0, 1) * clamp(1.15 - agl / 1300, 0, 1) : 0;
  }

  /** The sun goes on its way during a flight, a quarter of a degree at a time, which nobody sees. */
  clock(time: number) {
    const t = clamp(time, ...hours(this.site.launch.lat, this.cond.dayOfYear));
    if (Math.abs(t - this.lightTime) > 0.0166) this.relight(t);
  }

  /** Another time of day for the eye only: sun, sky and shadows move, the weather stays. */
  relight(time: number) {
    time = clamp(time, ...hours(this.site.launch.lat, this.cond.dayOfYear));
    const s = sunDirection(this.site.launch.lat, this.cond.dayOfYear, time), turn = ++this.lightTurn;
    this.lightTime = time;
    this.sun[0] = s[0]; this.sun[1] = s[1]; this.sun[2] = s[2];
    this.stage.sky.setSun(...s);
    this.sunTimer = 0;
    // mountains cast their shadows a moment later
    clearTimeout(this.lightWait);
    this.lightWait = window.setTimeout(() => {
      if (this.disposed || !this.weather.ready) return;
      void this.weather.shade([...this.sun]).then((shade) => {
        if (this.disposed || turn !== this.lightTurn || !this.shadeTex || (this.shadeTex.image.data as Uint8Array).length !== shade.length) return;
        (this.shadeTex.image.data as Uint8Array).set(shade);
        this.shadeTex.needsUpdate = true;
        const f = this.weather.coarseField;
        if (this.mirror && f && Math.abs(time - this.mirrored) > 0.066) { this.mirrored = time; void this.mirror.set(f, shade); }
      });
    }, 160);
  }
  season: Season = { line: 9999, amount: 0, gold: 0, bare: 0 };
  /** Time of day in the mountains that the lakes mirror. */
  private mirrored = 0;
  private lightTurn = 0;
  private lightWait = 0;
  lightTime = 0;

  startWeather(): Promise<void> {
    this.weatherReady ??= this.weather.init(this.terrain.arrival).then(() => this.dress({ x: (this.launch.x + this.landing.x) / 2, z: (this.launch.z + this.landing.z) / 2 }));
    return this.weatherReady;
  }

  /** Clouds and terrain shadows for the weather grid around `centre`. */
  private async dress(centre: { x: number; z: number }) {
    if (this.disposed) return;
    const w = this.weather, f = w.coarseField!;
    this.raiseClouds(centre);
    const shade = await w.shade([...this.sun]);
    if (this.disposed || w !== this.weather || f !== w.coarseField) return;
    this.dressed = true;
    this.shadeTex?.dispose();
    const t = new THREE.DataTexture(shade, f.n, f.n, THREE.RedFormat, THREE.UnsignedByteType);
    t.magFilter = t.minFilter = THREE.LinearFilter;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    this.shadeTex = t;
    const ext = f.n * f.cell;
    shared.uShadeMap.value = t;
    shared.uShadeRect.value.set(f.ox + ext / 2 - f.cell / 2, f.oz + ext / 2 - f.cell / 2, 1 / ext, 1);
    if (this.mirror) {
      this.mirrored = this.lightTime;
      void this.mirror.set(f, shade);
      // Once more when the finer pictures have arrived.
      setTimeout(() => { if (!this.disposed && w === this.weather && f === w.coarseField) void this.mirror!.set(f, shade); }, 9000);
    }
  }

  private centre = { x: 0, z: 0 };
  /** Clouds stand on top of the thermals. */
  private raiseClouds(centre: { x: number; z: number }) {
    this.centre = centre;
    this.clouds?.dispose();
    this.clouds = null;
    if (!this.cond.clouds) return;
    this.clouds = new Clouds(this.weather, centre, this.cond.base, this.stage.quality.clouds, hashString(this.site.id), (x, z) => this.terrain.heightAt(x, z));
    this.stage.scene.add(this.clouds.mesh);
  }

  /** The thermals of friends who fly in the same air. */
  adopt(list: Thermal[]) {
    this.weather.adopt(list);
    if (this.clouds) this.raiseClouds(this.centre);
  }

  /** On long flights the weather comes along. */
  private async follow(p: { x: number; z: number }) {
    const w = this.weather, f = w.coarseField;
    if (!w.ready || !f) return;
    const cx = f.ox + (f.n * f.cell) / 2, cz = f.oz + (f.n * f.cell) / 2;
    if (Math.hypot(p.x - cx, p.z - cz) < 6500) return;
    const at = { x: p.x, z: p.z };
    if ((await w.recentre(at.x, at.z)) && w === this.weather) await this.dress(at);
  }

  /** The base terrain and its weather are in place. */
  get ready() {
    return this.terrain.rootsReady && this.weather.ready;
  }

  /** The count of `todo` after the last update, while the view is hidden. */
  missing = 99;
  /** Pieces of the country around the eye that are still on their way. At 0 nothing more will pop up. */
  get todo() {
    const v = this.stage.volume;
    return (this.ready ? 0 : 8) + (this.dressed ? 0 : 1) + (this.stage.sky.ready ? 0 : 1) + (this.grass?.todo ?? 0) + this.terrain.pending + this.scenery.todo + this.forest.todo(this.stage.camera.position) + (groundPainted() ? 0 : 3) + (v && !v.ready ? 1 : 0);
  }

  /** @param player position of the player's glider, if there is one that others should avoid */
  update(dt: number, focus: { x: number; y: number; z: number }, player: { x: number; y: number; z: number } | null = null) {
    const { stage } = this;
    stage.sky.update(dt, stage.camera.position.y);
    const top = this.cond.fog ?? 0, deep = top ? 1 - smoothstep(top - 75, top + 5, stage.camera.position.y) : 0;
    shared.uFog.value.set(top, top - FOG_DEPTH, top ? 0.03 : 0, deep);
    stage.sky.under = deep;
    // one new piece per picture is plenty, and two would be felt
    this.terrain.update(stage.camera, stage.pixels, stage.covered ? 6 : 1, stage.covered);
    this.scenery.update(dt, stage.camera.position, focus, stage.covered);
    const eye = stage.camera.position, under = this.terrain.heightAt(eye.x, eye.z), above = Math.max(0, eye.y - under);
    stage.camera.getWorldDirection(this.ahead);
    this.forest.facing.copy(this.ahead);
    this.forest.update(dt, eye, this.scenery, !stage.covered, { dir: this.ahead, half: Math.atan(Math.tan((stage.camera.fov * DEG) / 2) * Math.hypot(1, stage.camera.aspect)) });
    // Shadows matter most where the view meets the ground.
    const lead = Math.min(q0(above) * 0.55, above * 1.2), flat = Math.hypot(this.ahead.x, this.ahead.z) || 1;
    this.ground.set(eye.x + (this.ahead.x / flat) * lead, 0, eye.z + (this.ahead.z / flat) * lead);
    this.ground.y = this.terrain.heightAt(this.ground.x, this.ground.z);
    if (!stage.covered || !stage.building) this.shadows.update(dt, eye, this.ground, above, this.terrain.sent);
    if ((this.sunTimer -= dt) <= 0) { this.sunTimer = 0.25; this.sunny = deep < 0.3 && this.seesSun(eye) ? 1 : 0; }
    shared.uSunSeen.value = damp(shared.uSunSeen.value, this.sunny, 1.6, dt);
    if (this.clouds) this.clouds.mesh.visible = !stage.volume;
    this.clouds?.update(dt, stage.camera.position);
    stage.glare.clear = (this.clouds ? this.clouds.sunThrough(eye) : 1) * (1 - deep);
    stage.glare.update(dt, stage.camera);
    if (!stage.covered || (this.missing < 3 && !stage.building)) stage.volume?.render(this.clouds, stage.camera, { x: this.breeze[0], z: this.breeze[2] }, dt, stage.renderer.domElement.width, stage.pixels, stage.pace.target < 11);
    else if (stage.volume) stage.volume.mesh.visible = false; // its last picture was made for another view
    if (this.terrain.rootsReady) { this.props.update(dt, stage.camera.position); this.crowd.update(dt, stage.camera.position, this.showTraffic, player ?? eye); }
    if (this.terrain.rootsReady && this.weather.ready) {
      this.weather.windAt(eye.x, eye.y, eye.z, this.breeze, false);
      this.weather.windAt(this.ground.x, this.ground.y + 12, this.ground.z, this.draught, false);
      sway(dt, this.draught[0], this.draught[2]);
      water.uWind.value.z = damp(water.uWind.value.z, clamp(Math.hypot(this.draught[0], this.draught[2]), 1, 14), 0.4, dt);
    }
    if (this.grass && this.terrain.rootsReady && this.weather.ready) {
      const c = stage.camera.position;
      this.grass.update(dt, c, { x: this.breeze[0], z: this.breeze[2] }, !stage.covered);
    }
    if (this.terrain.rootsReady) { this.roads.update(dt, eye); this.boats.update(dt, eye); }
    this.traffic.group.visible = this.showTraffic;
    if (this.showTraffic) this.traffic.update(dt, stage.camera.position, player);
    if (this.showLift && this.weather.ready) {
      if (!this.lift) { this.lift = new LiftView(); stage.scene.add(this.lift.mesh); }
      this.lift.mesh.visible = true;
      this.lift.update(dt, this.weather, focus);
    } else if (this.lift) this.lift.mesh.visible = false;
    if (stage.covered) {
      const before = this.missing;
      this.missing = this.todo;
      // people and cows take their places before the curtain opens, not a second after it
      if (before && !this.missing) this.props.timer = this.crowd.timer = 0;
      if (!this.missing) this.shadows.hurry();
    }
    this.followTimer -= dt;
    if (player && this.followTimer <= 0) { this.followTimer = 3; void this.follow(player); }
  }

  /** The graphics card has forgotten everything that three.js does not know about. */
  renew() {
    this.terrain.renew();
    this.forest.renew();
    this.shadows.renew();
  }

  /** Is the way to the sun clear of mountains? */
  private seesSun(p: { x: number; y: number; z: number }) {
    const [x, y, z] = this.sun;
    for (let s = 120; s < 26000; s *= 1.22) {
      const top = p.y + y * s;
      if (top > 4900) return true;
      if (this.terrain.heightAt(p.x + x * s, p.z + z * s) - (s * s) / 14866000 > top) return false;
    }
    return true;
  }

  // ------------------------------------------------------------------ Ground

  heightAt(x: number, z: number) {
    return this.terrain.heightAt(x, z);
  }

  isWater(x: number, z: number) {
    const t = this.terrain, h = t.heightAt(x, z), e = 7;
    if (h < 0.3) return true;
    const flat = Math.abs(t.heightAt(x + e, z) - h) < 0.02 && Math.abs(t.heightAt(x - e, z) - h) < 0.02 && Math.abs(t.heightAt(x, z + e) - h) < 0.02 && Math.abs(t.heightAt(x, z - e) - h) < 0.02;
    return flat && t.colorAt(x, z, this.rgb) && groundHeat(this.rgb) < 0.1;
  }

  obstacle(x: number, y: number, z: number, r: number) {
    return this.scenery.obstacle(x, y, z, r);
  }

  /** Bearing in degrees and distance in metres from one local point to another. */
  static bearing(ax: number, az: number, bx: number, bz: number) {
    return { deg: ((Math.atan2(bx - ax, -(bz - az)) / DEG) + 360) % 360, dist: Math.hypot(bx - ax, bz - az) };
  }

  dispose() {
    this.disposed = true;
    this.stage.scene.remove(this.terrain.group, this.props.group, this.crowd.group, this.traffic.group);
    this.props.dispose(); this.crowd.dispose();
    if (this.grass) { this.stage.scene.remove(this.grass.group); this.grass.dispose(); }
    this.traffic.dispose();
    if (this.lift) { this.stage.scene.remove(this.lift.mesh); this.lift.dispose(); }
    this.scenery.dispose();
    this.roads.dispose();
    this.boats.dispose();
    this.falls.dispose();
    this.forest.dispose();
    this.shadows.dispose();
    this.clouds?.dispose();
    this.terrain.dispose();
    this.weather.dispose();
    this.shadeTex?.dispose();
    this.mirror?.dispose();
    shared.uShadeRect.value.w = 0;
    shared.uCloudRect.value.w = 0;
    shared.uFog.value.z = 0;
    this.stage.sky.under = 0;
    shared.uGliderShade.value = 0;
    shared.uLainGeo.value.w = 0;
  }
}

const q0 = (above: number) => (above < 150 ? 60 : 900);
