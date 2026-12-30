/** Ties everything together: menu, loading, flying, pausing and the flight report. */
import * as THREE from 'three';
import { DEG, clamp, damp, wrapPi } from '../core/math';
import { Sound } from '../audio/audio';
import { Ears } from '../audio/ears';
import { GliderView } from '../render/gliderView';
import { Smoke } from '../render/smoke';
import { Stage, guessQuality, type QualityName } from '../render/stage';
import type { Conditions } from '../sim/weather';
import { wingById } from '../sim/wings';
import { Curtain } from '../ui/curtain';
import { duration, h } from '../ui/dom';
import { Hud } from '../ui/hud';
import { Labels } from '../ui/labels';
import { Phone } from '../ui/phone';
import { Picker } from '../ui/picker';
import { Menu, creditsPanel, dialog, pausePanel, reportPanel, resultText, settingsPanel } from '../ui/panels';
import { logbook } from '../ui/logbook';
import { Autopilot } from './autopilot';
import { dailyFor, streak } from './daily';
import { XC_NAMES, scoreFlight, thin, type XcFlight } from './xc';
import { defaultConditions } from './conditions';
import { decodeDuel, encodeDuel, type Course, type Duel } from './duel';
import { painted, liveryById } from './liveries';
import { scout, siteKey } from './anywhere';
import { Summits } from './summits';
import type { Friends } from './friends';
import { Judge, MEDALS, challengesFor, medalFor, raceLevels, soaring, type Challenge, type ChallengeId, type Medal } from './challenges';
import { Ghost, GhostWriter } from './ghost';
import { PhotoMode } from './photo';
import { Recorder, Replay } from './replay';
import { RingCourse } from './rings';
import { Rivals } from './rivals';
import { CameraRig } from './camera';
import { toIgc } from './igc';
import { Input, type Action } from './input';
import { Lesson } from './lesson';
import { ThermalLesson, lessonStart, lessonThermal } from './thermalLesson';
import { Session, type PilotInput } from './session';
import type { Site } from './sites';
import { Store, Units, type Settings } from './store';
import { Task } from './task';
import { World } from './world';

/** Verdicts on slow devices from before this day no longer count: the game has become faster since. */
const SPEEDY = Date.UTC(2026, 11, 30, 15, 30);
type Mode = 'menu' | 'loading' | 'flying' | 'paused' | 'photo' | 'report' | 'replay';

export class App {
  readonly stage: Stage;
  readonly store = new Store();
  readonly units = new Units(this.store.settings);
  readonly input: Input;
  readonly rig: CameraRig;
  readonly sound = new Sound();
  private readonly ears = new Ears();
  readonly hud: Hud;
  readonly menu: Menu;
  readonly labels: Labels;
  readonly curtain: Curtain;
  private readonly phone: Phone;
  private picker: Picker | null = null;
  private readonly white: HTMLElement;
  private readonly counter = h('p', { class: 'counter' });
  private counterTimer = 0;
  mode: Mode = 'menu';
  world!: World;
  session: Session | null = null;
  view: GliderView | null = null;
  private auto: Autopilot | null = null;
  private lesson: Lesson | null = null;
  private lessonMode = false;
  /** The lesson on thermals. */
  private climbMode = false;
  private climb: ThermalLesson | null = null;
  private race = false;
  private ringMode = false;
  rings: RingCourse | null = null;
  photo: PhotoMode | null = null;
  private photoFrom: Mode = 'flying';
  private rec = new Recorder();
  replay: Replay | null = null;
  private smoke: Smoke | null = null;
  private ghost: Ghost | null = null;
  private rivals: Rivals | null = null;
  private writer: GhostWriter | null = null;
  /** The finished course of this flight, to send to a friend. */
  private done: { course: Course; time: number; hits: number; path: string } | null = null;
  private lastReport: (() => void) | null = null;
  private judge = new Judge();
  private summits: Summits | null = null;
  private hinted = false;
  private challenges: Challenge[] = [];
  /** Medals won on this flight, for the report. */
  private won: { challenge: Challenge; medal: Medal; value: number }[] = [];
  private readonly held = new Map<ChallengeId, Medal>();
  task: Task | null = null;
  private warp = 1;
  private last = performance.now();
  private time = 0;
  private reportDelay = 0;
  /** When somebody last tapped or pressed something. */
  private touched = 0;
  private waiting = 0;
  private loadingSince = 0;
  private menuOffset = { x: 0, y: 0 };
  private menuYaw = 0;
  private menuTime = 0;
  private profileTimer = 0;
  private dialog: { close(): void } | null = null;
  private readonly idle: PilotInput = { brakeL: 0, brakeR: 0, shift: 0, bar: 0, launch: false };
  /** Those who fly along, if there are any. */
  friends: Friends | null = null;
  /** The link that was opened leads to friends, and they have not been joined yet. */
  private invited = false;
  frames = 0;

  constructor(canvas: HTMLCanvasElement, readonly ui: HTMLElement) {
    const s = this.store.settings;
    this.stage = new Stage(canvas, this.wanted());
    let give = 0;
    this.stage.onLost = () => {
      this.pause();
      give = window.setTimeout(() => dialog(ui, 'lost', h('h2', {}, 'The graphics stopped'), h('p', {}, 'The browser has taken the 3D view away. Reload the page to go on. If it happens again, choose a lower picture quality in the settings.'), h('button', { class: 'go', onclick: () => location.reload() }, 'Reload')), 8000);
    };
    // Everything is built again behind the still, and the flight goes on where it was.
    this.stage.onBack = () => {
      clearTimeout(give);
      this.world.renew();
      this.cover(false);
      void this.stage.warmUp(this.world.shadows.scene);
    };
    this.labels = new Labels(ui, this.units);
    this.white = h('div', { class: 'white' });
    ui.append(this.white, this.counter);
    this.curtain = new Curtain(ui, canvas, () => this.stop());
    this.counter.hidden = !s.counter;
    this.stage.pace.saver = s.rate === 'save';
    this.input = new Input(canvas);
    this.rig = new CameraRig(this.stage.camera, (x, z) => this.world.heightAt(x, z), (x, y, z) => { const o = this.world.obstacle(x, y, z, 0.6); return o === 'house' || o === 'tree'; });
    this.hud = new Hud(ui, this.input, this.rig, this.units, this.store, { ears: () => this.act('ears'), call: () => this.act('call'), pause: () => this.pause(), camera: () => this.act('camera'), mute: () => this.act('mute'), marks: () => this.marks() });
    this.menu = new Menu(ui, this.store, this.units, {
      select: (site) => { this.recall(); this.friends?.stray(); this.seeking = this.eager = null; this.failure = false; this.open(site); },
      weather: (c) => { this.recall(); void this.world.setConditions(c).then(() => this.demo()); this.friends?.stray(); },
      friends: () => void this.together(),
      group: () => this.friends?.party.strip ?? null,
      own: () => { this.picker = new Picker(ui, this.units, this.world.site.launch, (s) => this.menu.addOwn(s)); },
      glider: () => { this.recall(); this.demo(); },
      fly: (mode) => this.fly(mode === 'lesson', mode === 'race', mode === 'rings', mode === 'climb'),
      settings: () => this.settings(),
      credits: () => creditsPanel(ui),
      book: () => logbook(ui, this.store, this.units),
    });
    this.phone = new Phone(() => this.back(), () => this.mode !== 'menu' || this.menu.over || !!this.picker?.root.isConnected || !!ui.querySelector('.veil:not(.gone)'), () => this.pause());
    for (const e of ['pointermove', 'pointerdown']) addEventListener(e, () => this.replay?.stir(), { passive: true });
    addEventListener('hashchange', () => location.reload()); // another friend's link in the same tab
    this.input.onLook = (x, y) => this.rig.look(x, y);
    this.input.onZoom = (d) => this.rig.scroll(d);
    this.input.onAction = (a) => this.act(a);
    // whoever does not want to watch the last seconds presses or taps anything
    const on = (e: Event) => { this.touched = performance.now(); if (this.mode === 'flying' && this.session?.over && this.reportDelay > 0.8 && !(e as KeyboardEvent).repeat) this.reportDelay = 99; };
    addEventListener('keydown', on);
    addEventListener('pointerdown', on);
    this.sound.volume = s.volume;
    this.sound.varioOn = s.vario;
    this.input.assist = s.relaxed;
    this.labels.enabled = s.labels;
    for (const e of ['pointerdown', 'pointerup', 'touchend', 'click', 'keydown']) addEventListener(e, () => { if (this.mode !== 'paused' && this.mode !== 'photo') this.sound.start(); }, { passive: true });
    let left = 0;
    document.addEventListener('visibilitychange', () => {
      const now = performance.now();
      if (document.hidden) { left = now; this.sound.suspend(); if (this.mode === 'flying' && this.session?.phase === 'fly') this.pause(); else this.input.release(); return; }
      this.loadingSince += now - left; this.curtain.since += now - left; // nothing was loaded meanwhile
      if (this.mode !== 'paused' && this.mode !== 'photo') this.sound.again();
    });

    const q = new URLSearchParams(location.search), today = q.has('day') ? dailyFor(new Date()) : null, site = today?.site ?? this.store.site(q.get('site') ?? s.site);
    if (today) this.menu.pickDay(false); else this.menu.pick(site, false);
    const duel = /^#vs=([\w-]+)$/.exec(location.hash), rival = duel && !q.has('at') ? decodeDuel(duel[1]) : null;
    if (rival) this.menu.pickDuel(site, rival, false);
    this.invited = location.hash.startsWith('#fly=');
    if (this.invited) void this.together(location.hash);
    this.open(site);
    // a launch somebody has shared
    const at = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(q.get('at') ?? '');
    if (at) void this.find({ lat: clamp(Number(at[1]), -84, 84), lon: clamp(Number(at[2]), -180, 180) }, duel ? decodeDuel(duel[1]) : null);
    requestAnimationFrame(this.frame);
  }

  /** While the launch in a link is being looked for, and the flight asked for meanwhile. */
  private seeking: object | null = null;
  private failure = false;
  private eager: [boolean, boolean, boolean, boolean] | null = null;

  private async find(p: { lat: number; lon: number }, rival: Duel | null) {
    const take = (s: Site) => { this.menu.addOwn(s); if (rival) this.menu.pickDuel(s, rival); };
    const known = this.store.spots.find((s) => s.id === siteKey(p));
    if (known) return take(known);
    const me = this.seeking = {};
    this.menu.setStatus('Looking for the launch in the link');
    const r = await scout(p, true).catch(() => null), go = this.eager;
    if (this.seeking !== me) return; // another site has been chosen meanwhile
    this.seeking = this.eager = null;
    if (!r?.ok) { this.failure = true; this.menu.setStatus(`The launch in the link cannot be flown. ${r ? r.why : 'The map servers do not answer.'}`); return; }
    take(r.site);
    if (go) this.fly(...go);
  }

  /** Flying with friends. Its code is loaded only when somebody asks for it, or comes with an invitation. */
  private async together(hash = this.invited ? location.hash : null) {
    const m = await import('./friends').catch(() => null);
    if (m) m.together(this, hash);
    else this.menu.setStatus('This part of the game could not be loaded. Check the connection and try again.');
  }

  /** On one's own again, or still. */
  alone() {
    this.invited = false;
    history.replaceState(null, '', this.address(this.world.site));
    this.menu.refresh();
  }

  get searching() {
    return !!this.seeking;
  }

  /** What the map shows besides the track: other pilots, race course, lift, and official landing fields nearby. */
  private marks() {
    const w = this.world, y = this.session?.g.pos[1] ?? 0, t = this.task;
    const circles: { x: number; z: number; r: number; color: string; label?: string; fill?: boolean }[] = [];
    for (const f of w.site.alternates ?? []) circles.push({ ...w.geo.toLocal(f), r: 45, color: '#1a5c9e', label: f.name });
    if (t) t.points.forEach((p, i) => circles.push({ x: p.x, z: p.z, r: p.r, color: i < t.index ? '#8e969b' : '#d52b1e', label: i < 2 ? String(i + 1) : undefined, fill: i === t.index }));
    if (w.showLift) for (const q of w.weather.thermals) if (q.active > 0.15) { const l = w.weather.lean(q, y); circles.push({ x: q.x + l.x, z: q.z + l.z, r: q.radius, color: '#0b7a3b', fill: true }); }
    const peaks = this.summits?.all.map((p) => ({ x: p.x, z: p.z, mine: this.summits!.has(p) }));
    return { peaks, others: [...(w.showTraffic ? w.traffic.positions : []), ...(this.rivals?.positions ?? [])], line: t ? [w.launch, ...t.points] : this.xc && this.xc.distance > 2500 ? this.xc.route : undefined, circles, friends: this.friends?.marks };
  }

  // ------------------------------------------------------------------ worlds

  /** Load a site and let a glider fly there behind the menu. */
  open(site: Site, cond: Conditions = this.menu.conditions) {
    this.cover();
    const usual = defaultConditions(site);
    this.curtain.place(!site.own && !cond.fog && Math.abs(cond.time - usual.time) < 1.3 && Math.abs(cond.dayOfYear - usual.dayOfYear) < 40 ? site.id : null);
    this.dropFlight();
    if (this.world) this.world.dispose();
    this.store.settings.site = site.id;
    this.store.save();
    history.replaceState(null, '', this.address(site)); // so that the address can be shared
    this.world = new World(this.stage, site, cond);
    this.world.showLift = false;
    this.world.showTraffic = this.store.settings.traffic;
    this.labels.attach(this.world);
    const L = this.world.launch;
    // Look from the launch towards the landing until terrain arrives.
    const cam = this.stage.camera;
    cam.position.set(L.x, site.launch.altitude + 60, L.z);
    cam.rotation.set(-0.12, -(site.look ?? site.launch.heading) * DEG, 0, 'YXZ');
    if (this.frames) this.stage.sky.computeNow(site.launch.altitude); // on the first visit its worker does it, and the page stays free to load
    this.profileTimer = 0;
    void this.stage.warmUp(this.world.shadows.scene);
  }

  private address(site: Site) {
    return this.friends?.search ?? (this.menu.day ? '?day' : this.menu.duel || this.invited ? location.search + location.hash : site.own ? `?at=${site.launch.lat.toFixed(5)},${site.launch.lon.toFixed(5)}` : `?site=${site.id}`);
  }

  /** The glider to fly: today's for the flight of the day, otherwise the chosen one, in the chosen colours. */
  private get wing() {
    const s = this.store.settings;
    return painted(this.menu.day?.wing ?? wingById(this.menu.duel?.wing ?? s.wing), s.livery, this.store.points);
  }

  /** Something else was chosen while a flight was being laid out: back to the menu. */
  private recall() {
    if (this.mode !== 'loading') return;
    this.mode = 'menu';
    this.dropFlight();
    this.menu.setStatus('');
    this.curtain.announce(null);
    this.menu.show(true);
  }

  /** The player does not want to wait for the flight. */
  private stop() {
    if (this.mode !== 'loading') return;
    this.recall();
    if (this.world.ready) this.demo();
  }

  /** The present picture stays on the screen while the scene behind it is rebuilt. */
  private cover(picture = true) {
    this.calm = this.readyAt = 0;
    if (picture && !this.curtain.up) this.stage.render(this.time);
    this.curtain.freeze(picture);
    this.stage.covered = true;
    this.labels.enabled = false;
  }
  /** Pictures in a row for which nothing was missing any more. */
  private calm = 0;
  private hidden = 0;
  private most = 1;

  /** Everything is there: show it. */
  private uncover() {
    this.stage.covered = false;
    this.stage.pace.reset();
    this.curtain.lift();
    this.labels.enabled = this.store.settings.labels;
  }

  /** While the view is hidden: is the country around the eye complete, or complete enough after a long wait? */
  private look() {
    const w = this.world, waited = (performance.now() - this.curtain.since) / 1000;
    if (!w.ready) { this.calm = 0; this.readyAt = waited; return false; }
    this.most = Math.max(this.most, w.missing);
    this.calm = w.missing || this.stage.building ? 0 : this.calm + 1;
    return this.calm > 9;
  }
  /** Seconds it took until the base was there. */
  private readyAt = 0;

  private newFlight(airborne: boolean) {
    this.dropFlight();
    const { world, store } = this, site = world.site;
    const s = new Session(this.wing, world.weather, world, world.geo, site.launch, site.landing);
    s.assist = store.settings.relaxed;
    this.session = s;
    this.view = new GliderView(s.g, this.hud.deckTexture, this.stage.quality.name !== 'low');
    this.stage.scene.add(this.view.group);
    this.smoke = new Smoke(liveryById(s.wing.colors === wingById(s.wing.id).colors ? '' : store.settings.livery)?.smoke ?? [s.wing.colors.accent]);
    this.stage.scene.add(this.smoke.mesh);
    this.rig.set(airborne ? 'orbit' : store.settings.camera);
    s.onEvent = (e) => {
      if (this.mode === 'menu') return;
      if (e === 'takeoff') navigator.vibrate?.(12);
      else if (e === 'touchdown') { this.thump(s); navigator.vibrate?.(35); }
      else if (e === 'landed') { const w = this.world, n = w.crowd.near(s.g.pos[0], s.g.pos[2], 120); if (n && s.stats.toTarget < 15) { w.crowd.cheer(); this.sound.applause(n); } }
      else if (e === 'crash') { this.thump(s); navigator.vibrate?.([90, 40, 140]); }
      else if (e === 'collapse') { this.sound.event('collapse', ...this.folded(s)); navigator.vibrate?.([40, 30, 40]); this.hud.say('Collapse! Hands up, keep your course, let it reopen', 3.5); }
      else if (e === 'reopen') this.sound.event('reopen', ...this.folded(s));
      else if (e === 'stall') { navigator.vibrate?.([60, 30, 60]); this.hud.say('Stalled. Raise both hands and wait for the wing to surge', 3.5); }
    };
    return s;
  }

  /** The end of the flight as it sounds. */
  private thump(s: Session) {
    const p = s.phase;
    this.sound.event(p === 'water' ? 'water' : p === 'tree' ? 'branches' : p === 'crashed' || p === 'line' ? 'crash' : 'touchdown', s.stats.touchVs);
  }

  /** The film has the same bumps as the flight. */
  private retell(s: Session, t: number) {
    const was = this.told, now = (this.told = { t, phase: s.phase, folded: s.g.collapsed > 0.12 });
    if (t <= was.t || t > was.t + 1 || was.phase !== 'fly') return;
    if (now.phase !== 'fly') this.thump(s);
    else if (now.folded !== was.folded) this.sound.event(now.folded ? 'collapse' : 'reopen', ...this.folded(s));
  }
  private told = { t: 0, phase: 'ready' as Session['phase'], folded: false };

  /** How much of the wing is folded, for the ear, and on which side. */
  private folded(s: Session): [number, number] {
    let l = 0, r = 0;
    s.g.infl.forEach((v, i, a) => { if (i < a.length / 2) l += 1 - v; else r += 1 - v; });
    return [clamp(0.45 + 1.4 * s.g.collapsed, 0.45, 1.2), (0.6 * (r - l)) / (l + r + 0.1)];
  }

  private readonly overGround = (x: number, z: number) => this.world.heightAt(x, z);

  private dropFlight() {
    this.sound.cut();
    if (this.view) { this.stage.scene.remove(this.view.group); this.view.dispose(); }
    this.view = null;
    this.session = null;
    this.auto = null;
    this.lesson = null;
    this.climb = null;
    if (this.task) { this.stage.scene.remove(this.task.group); this.task.dispose(); this.task = null; }
    if (this.rings) { this.stage.scene.remove(this.rings.group); this.rings.dispose(); this.rings = null; }
    this.ghost?.dispose();
    this.rivals?.dispose();
    this.rivals = null;
    this.ghost = this.writer = null;
    if (this.smoke) { this.stage.scene.remove(this.smoke.mesh); this.smoke.dispose(); this.smoke = null; }
    this.replay?.root.remove();
    this.replay = null;
    this.dialog?.close();
    this.dialog = null;
  }

  /** A glider on autopilot in front of the launch. */
  private demo() {
    if (this.mode !== 'menu') return;
    const { world } = this, site = world.site, L = world.launch, hd = site.launch.heading * DEG;
    const s = this.newFlight(true);
    s.assist = true;
    if (this.curtain.up) void this.stage.warmUp();
    const at = (d: number, side: number) => ({ x: L.x + Math.sin(hd) * d + Math.cos(hd) * side, z: L.z - Math.cos(hd) * d + Math.sin(hd) * side });
    const p = at(site.coastal ? 90 : 260, 0);
    const y = Math.max(world.heightAt(L.x, L.z) + 70, world.heightAt(p.x, p.z) + 90);
    s.startAirborne(p.x, y, p.z, hd + 1.1);
    this.auto = new Autopilot(s, [at(site.coastal ? 110 : 420, 500), at(site.coastal ? 110 : 900, 0), at(site.coastal ? 110 : 420, -500), at(site.coastal ? 90 : 220, 0)], (a, b) => world.heightAt(a, b));
    this.rig.zoom = 1.3;
    this.menuYaw = hd + 1.1 + 0.8 * Math.PI - (site.look ?? site.launch.heading) * DEG - 0.25;
    this.menuTime = 0;
  }

  // ------------------------------------------------------------------ flow

  fly(lesson: boolean, race = false, rings = false, climb = false) {
    if (this.seeking) { this.eager = [lesson, race, rings, climb]; this.sound.start(); this.menu.setStatus('Looking for the launch in the link. You take off as soon as it is found'); return; }
    this.race = race;
    this.ringMode = rings;
    this.climbMode = climb;
    this.sound.start();
    this.hud.hide();
    this.lessonMode = lesson || climb;
    this.failure = false;
    this.cover();
    this.menu.show(false);
    this.most = 1;
    this.curtain.announce(null);
    this.curtain.announce(this.world.site.name, this.world.ready ? 'Laying out the wing' : 'Loading the terrain');
    this.mode = 'loading';
    this.laid = 0;
    this.loadingSince = performance.now();
    this.warp = 1;
    const day = this.world.cond;
    // the lesson needs a day with thermals
    if (climb && (day.thermals < 0.55 || day.windSpeed > 14 || day.fog)) void this.world.setConditions({ ...defaultConditions(this.world.site), thermals: 0.8, windSpeed: 6, time: 13.5, dayOfYear: this.world.site.launch.lat < 0 ? 15 : 196 });
    this.newFlight(false);
    if (rings) { this.rings = new RingCourse(this.world); this.stage.scene.add(this.rings.group); this.rings.group.visible = false; }
    void this.stage.warmUp();
    this.rig.zoom = 1;
    this.input.release();
    if (this.input.touchMode) this.phone.fill();
    if (this.store.settings.tilt && !this.input.tiltOn) void this.applySetting('tilt'); // iPhones want to be asked after a tap, every time
  }

  private laid = 0;
  /** Instruments and map get ready while the flight is still being prepared. */
  private ready() {
    if (this.laid++) return;
    this.hud.begin(this.world);
  }

  private begin() {
    this.mode = 'flying';
    this.curtain.announce(null);
    this.uncover();
    this.menu.show(false);
    if (this.race && !this.task) { this.task = new Task(this.world); this.stage.scene.add(this.task.group); }
    this.ready();
    this.hud.show();
    this.judge = new Judge();
    this.hinted = false;
    this.summits = new Summits(this.world.scenery.peaks, this.overGround, this.world.geo, this.store);
    this.labels.owned = (n, x, z) => !!this.summits?.owns(n, x, z);
    this.xc = null;
    this.xcTimer = 0;
    this.rec = new Recorder();
    if (this.task || this.rings) {
      const w = this.world, o = { x: w.launch.x, y: w.site.launch.altitude, z: w.launch.z }, course = this.task ? 'race' : 'rings', rival = this.menu.duel, best = rival?.course === course ? rival : this.store.ghost(w.site.id, course);
      this.writer = new GhostWriter(o);
      if (best) { this.ghost = new Ghost(best.path, o); this.stage.scene.add(this.ghost.mesh); }
    }
    this.done = null;
    this.won = [];
    this.challenges = challengesFor(this.world.site);
    if (this.task) {
      const w = this.world, levels = (this.challenges.find((c) => c.id === 'race')!.levels = raceLevels(this.task.length));
      if (this.store.settings.traffic) {
        this.rivals = new Rivals({ launch: w.launch, heading: w.site.launch.heading * DEG, h0: w.heightAt(w.launch.x, w.launch.z), goal: w.heightAt(w.landing.x, w.landing.z), points: this.task.points, ground: (x, z) => w.heightAt(x, z), soar: soaring(w.site) }, levels);
        this.stage.scene.add(this.rivals.mesh);
      }
    }
    this.held.clear();
    for (const [id, w] of Object.entries(this.store.medals(this.world.site.id))) this.held.set(id as ChallengeId, w.medal);
    if (this.rings) { this.rings.group.visible = true; if (this.rings.failed || !this.rings.rings.length) this.hud.say('No room for a ring course here today. Enjoy the flight', 5); }
    this.input.enabled = true;
    this.input.recentreTilt();
    this.lesson = new Lesson(this.lessonMode && !this.climbMode, !this.store.settings.taught, !!this.world.site.coastal, () => this.input.touchMode, (v) => `${this.units.speed(v)} ${this.units.speedUnit}`, this.rings ? 'next ring' : this.task ? 'next turnpoint' : undefined);
    this.reportDelay = 0;
    if (this.climbMode) this.startClimb();
    this.menuOffset.x = 0;
    this.menuOffset.y = this.bar / 2;
    this.hud.update(0.2, this.session!, this.world); // no empty instruments, not even for one picture
    const day = this.menu.day;
    if (day && !this.lessonMode) { const c = this.challenges.find((x) => x.id === day.challenge.id)!; this.hud.say(`Flight of the day: ${c.name.toLowerCase()}. Gold ${c.less ? 'within' : 'from'} ${resultText(c, c.levels[2], this.units)}`, 6); }
  }

  /** Puts the pilot in front of a thermal. */
  private startClimb() {
    const w = this.world, q = lessonThermal(w.weather, w.launch), s = this.session!;
    if (!q) { this.hud.say('No thermals here today. Enjoy the flight', 5); this.climbMode = this.lessonMode = false; return; }
    const p = lessonStart(w.weather, w, q, w.launch);
    s.startAirborne(p.x, p.y, p.z, p.heading);
    this.climb = new ThermalLesson(w.weather, q, () => this.input.touchMode, (m) => this.units.altText(Math.round(m / 10) * 10));
  }

  pause() {
    if (this.mode !== 'flying') return;
    this.mode = 'paused';
    this.input.enabled = false;
    this.input.release();
    this.sound.suspend();
    this.dialog = pausePanel(this.ui, this.input.touchMode, this.warp > 1, this.store.settings.smoke, this.friends ? 'Friends' : 'Fly with friends', { friends: () => void this.together(), smoke: () => this.act('smoke'), fast: () => this.rush(), resume: () => this.resume(), restart: () => this.restart(), photo: () => this.startPhoto(), settings: () => this.settings(), leave: () => this.leave() });
  }

  /** The flight stands still, the camera is free. */
  private startPhoto() {
    if (!this.session || !this.view) return;
    this.photoFrom = this.mode === 'replay' ? 'replay' : 'flying';
    if (this.replay) { this.replay.playing = false; this.replay.root.hidden = true; }
    if (this.ghost) this.ghost.mesh.visible = false;
    if (this.mode === 'flying') { this.input.enabled = false; this.input.release(); }
    this.sound.suspend();
    this.dialog?.close();
    this.dialog = null;
    this.mode = 'photo';
    this.hud.hide();
    this.labels.enabled = false;
    for (const o of [this.rings, this.task]) if (o) o.group.visible = false;
    const g = this.session.g;
    this.view.setFirstPerson(false);
    this.photo = new PhotoMode(this.ui, this.stage, this.world, new THREE.Vector3(g.pos[0], g.pos[1] + (this.session.phase === 'fly' ? 2.6 : 0.6), g.pos[2]), () => this.tick(0), () => this.endPhoto());
  }

  private endPhoto() {
    this.photo?.dispose();
    this.photo = null;
    if (this.photoFrom === 'replay' && this.replay) { this.mode = 'replay'; this.replay.root.hidden = false; this.replay.film.cut(); this.sound.start(); return; }
    this.hud.root.hidden = false;
    this.labels.enabled = this.store.settings.labels;
    for (const o of [this.rings, this.task]) if (o) o.group.visible = true;
    this.resume();
  }

  /** Time runs faster, unless friends are there who share it. */
  private rush() {
    this.warp = this.warp > 1 || this.friends?.company ? 1 : 4;
    this.hud.say(this.friends?.company ? 'With friends in the air time runs the same for everybody' : this.warp > 1 ? 'Time runs four times faster' : 'Normal time', this.friends?.company ? 3 : 1.6);
  }

  private resume() {
    if (this.input.touchMode) this.phone.fill();
    this.dialog = null;
    this.mode = 'flying';
    this.input.enabled = true;
    this.sound.start();
    this.last = performance.now();
  }

  restart() {
    if (this.lighten()) this.open(this.world.site);
    this.fly(this.lessonMode && !this.climbMode && !this.store.settings.taught, this.race, this.ringMode, this.climbMode);
  }

  leave() {
    this.cover();
    this.mode = 'menu';
    this.input.enabled = false;
    this.hud.hide();
    this.white.style.opacity = '0';
    this.menu.show(true);
    if (this.lighten()) this.open(this.world.site); else this.demo();
    this.profileTimer = 0;
  }

  /** Cross-country distance so far. */
  private xc: XcFlight | null = null;
  private xcTimer = 0;

  /** Challenges: what the flight has brought so far, and what comes next. */
  private compete(dt: number, s: Session) {
    const { judge, hud, units: u, rings: r } = this;
    const feat = judge.update(dt, s);
    const top = this.summits?.update(dt, s.g.pos, s.phase === 'fly');
    if (top?.fresh) {
      const n = Object.keys(this.store.climbed).length;
      hud.summit(top.summit.name, `${u.altText(top.summit.ele)}, ${n === 1 ? 'your first summit' : `summit number ${n}`}`);
      this.sound.event('summit');
      navigator.vibrate?.([30, 40, 60]);
    }
    // until the first one is collected, say once a flight how it works
    if (!this.hinted && !r && !this.task && s.phase === 'fly' && s.flightTime > 25 && !Object.keys(this.store.climbed).length) {
      const near = this.summits?.close(s.g.pos);
      if (near) { this.hinted = true; hud.say(`${near.name}, ${u.altText(near.ele)}, is within your glide. Fly over a summit to collect it`, 6); }
    }
    if (feat) { hud.feat(feat.name, `${feat.chain > 1 ? `${feat.chain} in a row, ` : ''}+${feat.points}`); this.sound.event('trick'); }
    if (r?.ready) {
      const e = r.update(dt, s), n = r.rings.length;
      if (e === 'hit') { this.sound.event({ ring: r.chain - 1 }); navigator.vibrate?.(20); if (r.chain > 2) hud.feat(`${r.chain} in a row`); }
      else if (e === 'missed') { this.sound.event('missed'); hud.feat('Missed'); }
      if (e && r.finished) this.finish('rings', s.flightTime, r.hits);
      if (e && r.finished) hud.say(`${r.hits} of ${n} rings. Now land safely`, 5);
      if (r.next && s.phase === 'fly') { const d = Math.hypot(r.next.x - s.g.pos[0], r.next.z - s.g.pos[2]); hud.goal = { x: r.next.x, z: r.next.z, name: `ring ${r.index + 1}`, left: d }; }
    }
    if ((this.xcTimer -= dt) < 0 && s.flightTime > 60) { this.xcTimer = 8; this.xc = scoreFlight([...s.track, { x: s.g.pos[0], z: s.g.pos[2] }], 60); }
    const race = this.task, xc = this.xc;
    if (r?.ready && !r.finished) hud.setScore(`${r.hits} of ${r.rings.length}`, r.index - r.hits ? `rings, ${r.index - r.hits} missed` : 'rings');
    else if (race && race.finish === null && s.flightTime > 0) hud.setScore(duration(s.flightTime), this.rivals ? this.rivals.standing(race.remaining(s.g.pos[0], s.g.pos[2]), (m) => u.dist(m)) : `gold under ${duration(raceLevels(race.length)[2])}`);
    else if (judge.pass > 20) hud.setScore(u.dist(judge.pass), 'low pass');
    else if (judge.chain && judge.points) hud.setScore(`${judge.points}`, 'points for tricks');
    else if (!r && !race && xc && xc.distance > 2500 && s.phase === 'fly') hud.setScore(u.dist(xc.distance), `${XC_NAMES[xc.kind]}, ${xc.points.toFixed(1)} points`);
    else hud.setScore('');

    const st = s.stats;
    this.check('climb', st.gain, u.altText(st.gain));
    this.check('low', judge.low, u.dist(judge.low));
    this.check('tricks', judge.points, `${judge.points} points`);
    if (xc) this.check('xc', xc.points, `${u.dist(xc.distance)}, ${xc.points.toFixed(1)} points`);
    if (r) this.check('rings', r.hits, `${r.hits} of ${r.rings.length}`);
    if (race?.finish) this.check('race', race.finish, duration(race.finish));
    if (s.phase === 'landed') this.check('spot', st.toTarget, `${u.near(st.toTarget)} from the middle`);
  }

  /** The end of a course: keep the way if it is the best one so far, and have it ready for a friend. */
  private finish(course: Course, time: number, hits: number) {
    if (!this.writer) return;
    const path = this.writer.text;
    this.writer = null;
    this.done = { course, time, hits, path };
    this.store.keepGhost(this.world.site.id, course, time, hits, path);
  }

  /** How this flight compares with the one in the link, and a link to fly against this one. */
  private duelReport() {
    const d = this.done, r = this.menu.duel, w = this.world;
    let line = '';
    if (r && d && r.course === d.course) {
      const lead = d.hits - r.hits, gap = Math.abs(d.time - r.time), clock = gap < 60 ? `${gap.toFixed(1)} s` : duration(gap);
      line = lead ? `${lead > 0 ? 'You win' : 'Not this time'}: ${d.hits} rings against ${r.hits}.` : `${d.time < r.time ? 'You win' : 'Not this time'}, by ${clock}.`;
    } else if (r) line = 'You did not finish the course.';
    if (!d) return line ? { line, text: null } : null;
    const c = this.challenges.find((x) => x.id === d.course)!, q = w.site.own ? `?at=${w.site.launch.lat.toFixed(5)},${w.site.launch.lon.toFixed(5)}` : `?site=${w.site.id}`;
    const link = `${location.origin}${location.pathname}${q}#vs=${encodeDuel({ ...d, wing: this.session!.wing.id, cond: w.cond })}`;
    return { line, text: `Fly against me: ${c.name.toLowerCase()} at ${w.site.name}, ${d.course === 'rings' ? `${d.hits} rings in ` : ''}${duration(d.time)}\n${link}` };
  }

  private check(id: ChallengeId, value: number, text: string) {
    const c = this.challenges.find((x) => x.id === id);
    if (!c) return;
    const m = medalFor(c, value);
    if (m <= (this.held.get(id) ?? 0)) return;
    this.held.set(id, m);
    this.store.win(this.world.site.id, id, value, m, !!c.less);
    const had = this.won.find((w) => w.challenge.id === id);
    if (had) { had.medal = m; had.value = value; } else this.won.push({ challenge: c, medal: m, value });
    this.hud.medal(m, c.name, text);
    this.sound.event('medal');
    navigator.vibrate?.([30, 40, 60]);
  }

  private report() {
    const s = this.session!, st = s.stats, w = this.world;
    this.mode = 'report';
    this.input.enabled = false;
    this.input.release();
    this.hud.hide();
    if (st.duration > 8 && s.phase === 'landed') this.store.settings.taught = true;
    this.store.save();
    const broke = st.duration > 5 ? this.store.record(w.site.id, { duration: st.duration, gain: st.gain, distance: st.distance, spot: s.phase === 'landed' ? st.toTarget : null, race: this.task?.finish ?? null }) : [];
    if (broke.length) this.sound.event('goal');
    this.xc = st.duration > 60 ? scoreFlight(s.track) : null;
    if (!this.lessonMode && st.duration > 5) {
      // best results count even without a new medal
      const keep = (id: ChallengeId, v: number | null | undefined) => { const c = this.challenges.find((x) => x.id === id); if (c && v !== null && v !== undefined && (c.less || v > 0)) this.store.win(w.site.id, id, v, medalFor(c, v), !!c.less); };
      keep('climb', st.gain); keep('low', this.judge.low); keep('tricks', this.judge.points); keep('xc', this.xc?.points);
      keep('rings', this.rings?.hits); keep('race', this.task?.finish);
      if (s.phase === 'landed') keep('spot', st.toTarget);
      const now: Partial<Record<ChallengeId, number>> = { climb: st.gain, low: this.judge.low, tricks: this.judge.points, rings: this.rings?.hits, xc: this.xc?.points };
      const day = this.menu.day;
      if (day) {
        const c = this.challenges.find((x) => x.id === day.challenge.id)!, v = { climb: st.gain, low: this.judge.low, tricks: this.judge.points, xc: this.xc?.points ?? 0, rings: this.rings?.hits ?? 0, race: this.task?.finish ?? Infinity, spot: s.phase === 'landed' ? st.toTarget : Infinity }[c.id];
        this.store.flewDay(day.key, Number.isFinite(v) ? v : 1e9, medalFor(c, v), !!c.less);
      }
      for (const x of this.won) x.value = now[x.challenge.id] ?? x.value;
    }
    if (st.duration > 5) {
      this.store.enter({
        at: Date.now(), site: w.site.id, name: w.site.name, wing: s.wing.name, time: Math.round(st.duration), gain: Math.round(st.gain), track: Math.round(st.track), far: Math.round(st.distance), xc: +(this.xc?.points ?? 0).toFixed(1), top: Math.round(st.maxAlt),
        end: s.phase, medals: this.won.map((x) => x.medal), way: thin(s.track, 48).flatMap((p) => [Math.round((p.x - s.launchPos.x) / 10), Math.round((p.z - s.launchPos.z) / 10)]),
      });
    }
    if (st.duration > 5) this.friends?.landed({ time: Math.round(st.duration), gain: Math.round(st.gain), far: Math.round(st.distance), top: Math.round(st.maxAlt) });
    const slope = w.terrain.normalAt(s.g.pos[0], s.g.pos[2], 12);
    const steep = Math.acos(clamp(slope.y, 0, 1)) / DEG;
    const relaunch = s.phase === 'landed' && steep > 9 && steep < 38 ? () => this.relaunch(Math.atan2(slope.x, -slope.z)) : null;
    const data = { session: s, world: w, broke, race: this.task?.finish ?? null, rings: this.rings?.ready ? ([this.rings.hits, this.rings.rings.length] as [number, number]) : null, won: this.won, low: this.judge.low, tricks: this.judge.points, xc: this.xc, day: this.dayReport(), duel: this.duelReport(), friends: this.friends?.party.table() ?? null, summits: (this.summits?.today ?? []).map((t) => ({ name: t.summit.name, ele: t.summit.ele, fresh: t.fresh })) };
    const show = () => (this.dialog = reportPanel(this.ui, data, this.units, {
      watch: this.rec.length > 8 ? () => this.watch() : null,
      again: () => { this.dialog = null; this.restart(); },
      menu: () => { this.dialog = null; this.leave(); },
      save: () => this.saveIgc(s),
      relaunch,
    }));
    this.lastReport = show;
    show();
  }

  /** What the report says about the flight of the day. */
  private dayReport() {
    const d = this.menu.day, got = d && this.store.day(d.key);
    if (!d || !got) return null;
    const c = this.challenges.find((x) => x.id === d.challenge.id) ?? d.challenge, n = streak(this.store.flownDays, new Date()), done = got.best < 1e8;
    const result = done ? resultText(c, got.best, this.units) : 'not finished yet';
    const text = `Aufwind, flight of the day, ${new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}\n${d.site.name}, ${c.name.toLowerCase()}: ${result}${got.medal ? `, ${MEDALS[got.medal].toLowerCase()}` : ''}\n${location.origin}${location.pathname}?day`;
    return { text, line: `${c.name}: ${result}${got.medal ? `, ${MEDALS[got.medal].toLowerCase()}` : ''}.`, streak: n };
  }

  /** The flight once more, filmed. */
  private watch() {
    const s = this.session, v = this.view;
    if (!s || !v) return;
    this.dialog = null;
    this.mode = 'replay';
    this.labels.enabled = false;
    for (const o of [this.rings, this.task]) if (o) o.group.visible = false;
    if (this.ghost) this.ghost.mesh.visible = false;
    if (this.rivals) this.rivals.mesh.visible = false;
    v.setFirstPerson(false);
    this.smoke?.clear();
    s.g.att.fill(1); // not recorded: a stall at the end must not be heard all through the film
    this.sound.start();
    this.replay = new Replay(this.ui, this.rec, s, (x, z) => this.world.heightAt(x, z), (x, y, z) => this.world.obstacle(x, y, z, 1.5) !== null, (p) => this.world.crowd.before(p, 6.5), () => this.world.terrain.blurred > 0, {
      view: (m) => { if (m !== 'film') this.rig.set(m); else v.setFirstPerson(false); },
      photo: () => this.startPhoto(),
      done: () => this.endReplay(),
    });
  }

  private endReplay() {
    this.replay?.dispose();
    this.replay = null;
    this.smoke?.clear();
    this.mode = 'report';
    this.labels.enabled = this.store.settings.labels;
    this.view?.setFirstPerson(false);
    this.rig.set('chase');
    this.lastReport?.();
  }

  /** Top landing: lay the wing out where you stand and go again. */
  private relaunch(heading: number) {
    const old = this.session!, p = this.world.geo.toLatLon(old.g.pos[0], old.g.pos[2]);
    this.newFlight(false);
    const s = new Session(this.wing, this.world.weather, this.world, this.world.geo, { ...p, heading: heading / DEG }, this.world.site.landing);
    s.assist = this.store.settings.relaxed;
    s.onEvent = this.session!.onEvent;
    this.view!.dispose();
    this.stage.scene.remove(this.view!.group);
    this.session = s;
    this.view = new GliderView(s.g, this.hud.deckTexture, this.stage.quality.name !== 'low');
    this.stage.scene.add(this.view.group);
    this.rig.set(this.store.settings.camera);
    this.laid = 0;
    this.begin();
  }

  private saveIgc(s: Session) {
    const w = this.world, text = toIgc(w.site, w.geo, s.track, s.wing.name, w.cond.time);
    const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' })), download: `aufwind-${w.site.id.replace(/[^\w.-]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.igc` });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  private settings() {
    settingsPanel(this.ui, this.store, 'DeviceOrientationEvent' in window && matchMedia('(pointer: coarse)').matches, (k) => this.applySetting(k), () => creditsPanel(this.ui));
  }

  private async applySetting(k: keyof Settings) {
    const s = this.store.settings;
    if (k === 'volume') this.sound.volume = s.volume;
    else if (k === 'vario') this.sound.varioOn = s.vario;
    else if (k === 'labels') this.labels.enabled = s.labels && !this.curtain.up;
    else if (k === 'traffic') this.world.showTraffic = s.traffic;
    else if (k === 'units') { if (this.mode === 'menu') this.menu.refresh(); }
    else if (k === 'counter') this.counter.hidden = !s.counter;
    else if (k === 'rate') { this.stage.pace.saver = s.rate === 'save'; this.stage.pace.reset(); }
    else if (k === 'quality') { s.tuned = ''; this.lighter = false; this.store.save(); this.stage.setQuality(this.wanted()); }
    else if (k === 'tilt') { if (!(await this.input.enableTilt(s.tilt))) { s.tilt = false; this.store.save(); this.hud.say('The phone did not allow motion access', 3); } }
  }

  /** Closes what lies on top of the rest. */
  private uncovered() {
    const top = [...this.ui.querySelectorAll<HTMLElement>('.veil:not(.gone)')].pop();
    if (!top?.querySelector('.settings, .credits, .logbook, .party')) return false;
    top.dispatchEvent(new Event('close'));
    return true;
  }

  /** The back button of a phone. */
  private back() {
    if (this.uncovered()) return;
    if (this.picker?.root.isConnected) this.picker.close();
    else if (this.mode === 'menu') this.menu.root.classList.remove('open');
    else if (this.mode === 'report') { this.dialog?.close(); this.dialog = null; this.leave(); }
    else this.act('pause');
  }

  /** Until when a second press of R ends the flight. */
  private sure = 0;

  private act(a: Action) {
    const s = this.store.settings;
    if (a === 'pause' && this.uncovered()) return; // Escape first closes what lies on top
    if (this.ui.querySelector('.veil:not(.gone) :is(.settings, .credits, .logbook, .party, .lost)')) return; // and keys do nothing below it
    if (a === 'mute') { this.sound.muted = !this.sound.muted; this.hud.setMuted(this.sound.muted); if (this.mode === 'flying') this.hud.say(this.sound.muted ? 'Sound off' : 'Sound on', 1.4); return; }
    if (a === 'labels') { s.labels = !s.labels; this.labels.enabled = s.labels && !this.curtain.up; this.store.save(); if (this.mode === 'flying') this.hud.say(s.labels ? 'Names of peaks and places' : 'No names', 1.4); return; }
    if (this.mode === 'photo') { if (a === 'photo' || a === 'pause') this.endPhoto(); return; }
    if (this.mode === 'replay') { if (a === 'pause') this.endReplay(); else if (a === 'photo') this.startPhoto(); return; }
    if (a === 'photo' && (this.mode === 'flying' || this.mode === 'paused')) { this.startPhoto(); return; }
    if (this.mode === 'paused' && a === 'pause') { this.dialog?.close(); this.resume(); return; }
    if (a === 'smoke' && (this.mode === 'flying' || this.mode === 'paused')) { s.smoke = !s.smoke; this.store.save(); this.hud.say(s.smoke ? 'Smoke on' : 'Smoke off', 1.4); return; }
    if (this.mode === 'loading' && a === 'pause') { this.stop(); return; }
    if (this.mode === 'report' && a === 'pause') { this.dialog?.close(); this.dialog = null; this.leave(); return; }
    if (this.mode !== 'flying') return;
    if (a === 'pause' || a === 'help') { if (this.hud.mapOpen) this.hud.toggleMap(); else this.pause(); }
    else if (a === 'camera') { this.rig.next(); this.hud.cameraName(); if (this.rig.mode !== 'spectator' && this.rig.mode !== 'orbit') { s.camera = this.rig.mode; this.store.save(); } }
    else if (a === 'map') this.hud.toggleMap();
    else if (a === 'recentre') this.rig.reset();
    else if (a === 'restart') { // R lies between a brake and the time
      const s = this.session, now = performance.now();
      if (s?.phase !== 'fly' || s.flightTime < 15 || now < this.sure) this.restart(); else { this.sure = now + 3000; this.hud.say('Press R again to go back to launch', 3); }
    }
    else if (a === 'ears') { if (this.session?.phase === 'fly') { this.input.ears = !this.input.ears; this.hud.say(this.input.ears ? 'Big ears: wingtips in, sinking faster. Steer by leaning' : 'Wingtips open again', 2.6); } }
    else if (a === 'call') this.friends?.call();
    else if (a === 'fast') this.rush();
  }

  // ------------------------------------------------------------------ loop

  private readonly frame = (now: number) => {
    requestAnimationFrame(this.frame);
    if (this.stage.lost || !this.stage.pace.beat(now)) return;
    const ms = now - this.last;
    if (this.mode === 'paused' && ms < 180 && !this.curtain.up) return; // nothing moves
    // a phone that nobody touches may cool down behind the menu and the report: half the pictures will do
    const rest = this.input.touchMode && !this.curtain.up && (this.mode === 'menu' || this.mode === 'report') && now - this.touched > 15000;
    if (rest && ms < 31) return;
    this.last = now;
    const dt = this.mode === 'paused' ? 1 / 60 : Math.min(0.1, this.stage.pace.step(ms) / 1000);
    this.frames++;
    if (this.mode !== 'photo' && this.mode !== 'paused') this.time += dt;
    const t0 = performance.now();
    this.stage.begin();
    this.phone.update(this.mode === 'flying' || this.mode === 'loading' || this.mode === 'replay');
    this.tick(dt);
    if (this.mode !== 'paused' && !rest) { this.stage.adapt(ms, performance.now() - t0); this.mind(dt); }
    if (this.store.settings.counter && (this.counterTimer -= dt) <= 0) {
      this.counterTimer = 0.5;
      const c = this.stage.canvas;
      this.counter.textContent = `${Math.round(this.stage.pace.fps)} fps, ${c.width} × ${c.height}`;
    }
  };

  /** Automatic quality: a guess from the device, unless it turned out too much not long ago. */
  private wanted(): QualityName {
    const s = this.store.settings;
    return s.quality !== 'auto' ? s.quality : s.tuned && s.tunedAt > SPEEDY && Date.now() - s.tunedAt < 14 * 864e5 ? s.tuned : guessQuality();
  }
  private slow = 0;
  /** The next flight gets a simpler picture. */
  private lighter = false;
  /** When even half the resolution does not run well, the picture has to become simpler. */
  private mind(dt: number) {
    const p = this.stage.pace, name = this.stage.quality.name;
    if (this.store.settings.quality !== 'auto' || p.saver || name === 'low' || this.lighter) return;
    const bad = p.lowest && p.fps < 32 && this.world.ready && this.world.terrain.pending < 6;
    this.slow = bad ? this.slow + dt : Math.max(0, this.slow - 2 * dt);
    if (this.slow < 12) return;
    this.slow = 0;
    this.lighter = true;
    if (this.mode === 'menu') { this.lighten(); this.open(this.world.site); }
    else if (this.mode === 'flying') this.hud.say('This device has a hard time. The next flight starts with a simpler picture', 5);
  }
  private lighten() {
    if (!this.lighter) return false;
    const s = this.store.settings, order: QualityName[] = ['low', 'medium', 'high', 'ultra'];
    this.lighter = false;
    s.tuned = order[Math.max(0, order.indexOf(this.stage.quality.name) - 1)];
    s.tunedAt = Date.now();
    this.store.save();
    this.stage.setQuality(s.tuned);
    return true;
  }

  tick(dt: number) {
    const { world, stage, mode } = this;
    let s = this.session, steps = 1;
    const inp = this.input.update(dt, s?.phase === 'fly' ? s.g : undefined);
    if (this.input.looking) this.rig.keep();

    if (!world.ready && (mode === 'menu' || mode === 'loading')) {
      this.waiting += dt;
      if (this.waiting > 1.5 && !this.seeking && !this.failure) this.menu.setStatus(this.trouble ?? 'Loading the terrain');
    } else if (this.waiting > 0) { this.waiting = 0; if (mode === 'menu' && !this.seeking && !this.failure) this.menu.setStatus(''); }
    if (mode === 'menu') {
      if (!s && world.ready) { this.demo(); s = this.session; }
      if (this.curtain.up) { const done = this.look(); if (s && (done || (performance.now() - this.curtain.since) / 1000 - this.readyAt > (this.curtain.picture ? 11 : 6))) this.uncover(); }
      // Behind the still everything waits in the place where the still was taken.
      if (s && this.auto && this.curtain.up && this.menuTime > 1.5) { /* wait */ }
      else if (s && this.auto) {
        s.update(dt, this.auto.update(dt));
        if (s.over || s.phase !== 'fly' || s.agl < 25) { this.cover(); this.demo(); s = this.session!; } // the next flight fades in over the last picture of this one
        this.menuTime += dt;
        this.rig.yaw = wrapPi(this.menuYaw - this.menuTime * 0.035);
        this.rig.pitch = 0.05 + 0.04 * Math.sin(this.menuTime * 0.11);
      }
      this.profileTimer -= dt;
      if (this.profileTimer <= 0 && world.terrain.rootsReady && (world.terrain.resolutionAt(world.launch.x, world.launch.z) < 30 || performance.now() - this.curtain.since > 8000)) { this.menu.drawProfile(world); this.profileTimer = 1.5; }
    } else if (mode === 'loading' && s) {
      s.settle();
      this.friends?.seat(s);
      this.view?.pilot.refine(); // while nobody waits for a picture
      // the pilot settles in double time: nobody sees it, and whoever starts again is waiting for it
      if (world.ready) { for (let k = 0; k < 2; k++) { this.ready(); s.update(dt, this.idle); } this.hud.update(dt, s, world); }
      const res = world.terrain.resolutionAt(world.launch.x, world.launch.z), wait = performance.now() - this.loadingSince, done = this.look(), late = (performance.now() - this.curtain.since) / 1000 - this.readyAt; // seconds since the base has been there
      this.curtain.announce(world.site.name, world.ready ? 'Laying out the wing' : this.trouble ?? 'Loading the terrain', world.ready ? 0.25 + 0.75 * (1 - world.missing / this.most) : 0.2 * (1 - Math.exp(-wait / 4000)));
      if (world.ready && (!this.rings || this.rings.ready || this.rings.failed) && ((done && res < 0.9 && this.laid > 40) || (late > 10 && res < 1.5) || (late > 14 && res < 4) || late > 20)) this.begin();
    } else if (mode === 'flying' && s) {
      s.settle();
      steps = s.phase === 'fly' && s.agl > 60 && !this.friends?.company ? this.warp : 1;
      for (let i = 0; i < steps; i++) { s.update(dt, inp); this.rec.update(dt, s, this.store.settings.smoke); this.writer?.update(s.flightTime, s); }
      this.smoke?.trail(this.rec.time, s, world.weather, this.store.settings.smoke);
      this.ghost?.update(s.flightTime, s.g.pos[0], s.g.pos[2]);
      this.rivals?.update(s.flightTime, stage.camera.position);
      const taught = this.climb?.update(dt, s) ?? null;
      if (this.climb?.done) this.climb = null;
      if (this.lesson) this.hud.hint(taught ?? this.lesson.update(dt, s));
      const t = this.task, hit = t?.update(s);
      if (t && hit) {
        this.sound.event('goal');
        if (t.finish !== null) this.finish('race', t.finish, 0);
        this.hud.say(t.finish !== null ? `Goal! ${duration(t.finish)}. Now land safely` : `${hit[0].toUpperCase()}${hit.slice(1)} reached. Next: ${t.next.name}`, 4);
      }
      this.hud.goal = t && t.finish === null ? { ...t.next, left: t.remaining(s.g.pos[0], s.g.pos[2]) } : null;
      if (this.climb?.show) { const c = this.climb.axis; this.hud.goal = { ...c, name: 'rising air', left: Math.hypot(c.x - s.g.pos[0], c.z - s.g.pos[2]) }; }
      world.clock(world.cond.time + (this.friends?.company && this.friends.isHere ? Math.min(world.weather.t, 7200) : s.flightTime) / 3600);
      if (!this.lessonMode) this.compete(dt, s);
      this.hud.update(dt, s, world);
      if (s.over) {
        this.reportDelay += dt;
        if (this.reportDelay > (s.phase === 'landed' ? 4.6 : 2.6)) this.report();
      }
    } else if (mode === 'report' && s) s.update(dt, this.idle);

    if (s && this.view) {
      const v = this.view, g = s.g;
      const still = mode === 'paused' || mode === 'photo';
      if (mode === 'replay' && this.replay) { this.replay.update(dt); this.retell(s, this.replay.t); this.smoke?.replay(this.replay.t, this.rec, s, world.weather); }
      const tape = mode === 'replay' ? this.replay : null;
      if (!still) v.update(tape ? tape.t : this.time, dt * (tape ? tape.pace : steps), s, this.overGround); // in slow motion cloth and legs are slow too
      const film = mode === 'replay' && this.replay?.view === 'film' ? this.replay : null;
      if (this.photo) this.photo.apply(dt); else if (film) film.film.update(dt, film.t, film.pace, s, stage.camera); else this.rig.update(still ? 0 : dt, s, v, mode === 'flying' ? steps : mode === 'replay' && this.replay ? this.replay.pace : 1);
      if (!this.photo) this.shiftView(dt);
      stage.camera.updateMatrixWorld();
      this.friends?.tick(dt);
      const here = { x: g.pos[0], y: g.pos[1], z: g.pos[2] };
      world.showLift = (this.store.settings.lift || !!this.climb?.show) && mode !== 'menu';
      world.terrain.coming = film?.film.coming ?? null;
      world.update(still ? 0 : dt, here, here);
      if (!this.curtain.up || !stage.building) v.renderShadow(stage.renderer, stage.camera, Math.max(world.heightAt(g.pos[0], g.pos[2]), world.cond.fog && g.pos[1] > world.cond.fog ? world.cond.fog : -1e9));
      const inside = world.clouds?.inside ?? 0;
      this.white.style.opacity = mode === 'menu' || this.photo ? '0' : String((0.96 * inside).toFixed(3));
      if (!still && this.sound.audible) this.sound.update(dt, this.ears.hear(dt, world, s, stage.camera, { steps: v.pilot.steps, vario: mode !== 'menu', presence: mode === 'menu' ? 0.4 : mode === 'loading' ? 0.6 : mode === 'replay' && !this.replay?.playing ? 0 : 1 }));
    } else {
      this.sound.update(dt, null);
      this.shiftView(dt);
      stage.camera.updateMatrixWorld();
      this.friends?.tick(dt);
      const c = stage.camera.position;
      world.update(dt, { x: c.x, y: c.y, z: c.z });
    }
    // the graphics card had to start again in the middle of something
    if (this.curtain.up && mode !== 'menu' && mode !== 'loading' && (this.look() || performance.now() - this.curtain.since > 12000)) this.uncover();
    // what nobody sees is drawn only now and then, to get everything onto the graphics card
    if (!this.curtain.up || (!stage.building && (this.calm > 2 || this.hidden++ % 3 === 0))) stage.render(this.time);
    const p = s?.g.pos;
    const edge = mode !== 'menu' ? { left: 0, right: 0 } : stage.seen.width < 760 ? { left: stage.seen.width, right: 0 } : this.menu.covered();
    this.labels.update(dt, stage.camera, stage.width, stage.height, p && this.rig.mode !== 'pilot' ? s!.phase === 'fly' ? { x: p[0], y: p[1] + 2.6, z: p[2], r: 5.4 } : { x: p[0], y: p[1], z: p[2], r: 1.6 } : undefined, edge.left, edge.right, mode === 'menu' ? [] : this.hud.covers());
  }

  /** Height of the browser's own bars that lie over the lower end of the picture, on phones. */
  private get bar() {
    return Math.max(0, this.stage.height - this.stage.seen.height);
  }

  /** Centre the picture on what can be seen of it: the part the menu leaves free, above the browser's bar. */
  private shiftView(dt: number) {
    const { width: W, height: H, camera: cam, seen } = this.stage, o = this.menuOffset, menu = this.mode === 'menu', c = menu && seen.width >= 760 ? this.menu.covered() : { left: 0, right: 0 };
    const tx = (c.right - c.left) / 2, ty = (menu && seen.width < 760 ? H * 0.16 : 0) + this.bar / 2, k = this.curtain.up ? 60 : 4;
    o.x = damp(o.x, tx, k, dt);
    o.y = damp(o.y, ty, k, dt);
    if (menu && this.curtain.up) this.curtain.align(o.x, o.y);
    if (Math.abs(o.x) + Math.abs(o.y) > 0.3 || tx || ty) cam.setViewOffset(W, H, o.x, o.y, W, H); else cam.clearViewOffset();
  }

  /** What the player should know when the map servers stay silent. */
  private get trouble() {
    return this.waiting > 9 && this.world.terrain.failures > 3 ? 'The map servers do not answer. Check the connection' : null;
  }

  /** Numbers for tests and bug reports. */
  get info() {
    const s = this.session, w = this.world;
    return {
      mode: this.mode, site: w.site.id, phase: s?.phase, alt: s?.g.pos[1], agl: s?.agl, t: s?.flightTime, fps: Math.round(this.stage.pace.fps), refresh: +this.stage.pace.refresh.toFixed(2), gpu: +this.stage.gpuAvg.toFixed(1), scale: this.stage.pace.scale, quality: this.stage.quality.name,
      tris: this.stage.renderer.info.render.triangles + w.terrain.tris + w.forest.drawn * 2, calls: this.stage.renderer.info.render.calls, nodes: w.terrain.drawn, kept: w.terrain.gpuNodes, pending: w.terrain.pending, failures: w.terrain.failures,
      ready: w.ready, trees: w.forest.trees, tiles: w.scenery.loadedTiles, cables: w.scenery.cableCount, time: duration(s?.flightTime ?? 0),
    };
  }
}

