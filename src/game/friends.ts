/** Flying together: who is there, where they fly, and the same air for all of them. Loaded only when somebody asks for it. */
import * as THREE from 'three';
import { DEG, clamp, damp, lerp, smoothstep } from '../core/math';
import { invite, newCode, packWeather, readInvite, secrets, unpackWeather, type Invitation } from '../net/code';
import { NostrSignal } from '../net/nostr';
import { Kind, Room, newId } from '../net/room';
import { LocalSignal } from '../net/signal';
import { Track } from '../net/track';
import { cleanName, foreign, mergeThermals, momentOf, newer, readMoment, readNews, writeMoment, writeNews, type About, type Air, type Moment, type News, type Rect, type Result } from '../net/wire';
import { GliderView } from '../render/gliderView';
import { solidMaterial } from '../render/objects';
import { lin } from '../render/sdf';
import { Smoke } from '../render/smoke';
import type { Conditions, Thermal } from '../sim/weather';
import { wingById, type WingSpec } from '../sim/wings';
import type { Person } from '../ui/labels';
import { Party, askPanel } from '../ui/party';
import { scout } from './anywhere';
import type { App } from './app';
import { liveryById } from './liveries';
import { STAND, Session } from './session';
import { SITES, type Site } from './sites';
import { gliderGeometry } from './traffic';
import type { World } from './world';

/** Messages a second while flying, and while nothing much happens. */
const OFTEN = 15, SELDOM = 3;
/** Seconds without a word until a glider disappears, and until its pilot is taken off the list. */
const HOLD = 8, FORGET = 70;
/** Rank of somebody who does not know yet who came before him. */
const NEW = 1e5;
/** Friends drawn with everything, by picture quality, and how close they have to be, m. */
const FULL = { low: 1, medium: 2, high: 4, ultra: 7 }, CLOSE = 170;

export interface Friend {
  id: string;
  about: About | null;
  /** When the connection was lost, ms; 0 while it is there. */
  gone: number;
  track: Track | null;
  /** As shown now, in this game's metres; null while he is not in the air here. */
  now: Moment | null;
  distance: number;
  /** Climb over the last seconds, m/s. */
  climb: number;
  /** Of the flight he is on: height gained and distance from the launch, m. */
  gain: number;
  far: number;
  low: number;
  flight: number;
  /** Until when his call is shown, ms. */
  called: number;
  puppet: { s: Session; view: GliderView } | null;
  smoke: Smoke | null;
  told: boolean;
  /** When he last changed his wing or its colours, ms. */
  dressed: number;
}

const same = (a: Conditions, b: Conditions) => packWeather(a) === packWeather(b);

export class Friends {
  readonly me = newId();
  code = '';
  air: Air | null = null;
  readonly list = new Map<string, Friend>();
  room: Room | null = null;
  readonly party: Party;
  /** The last flight here, for the others and the report. */
  best: Result | null = null;
  full = false;
  /** Somebody plays another version of the game. */
  stranger = false;
  /** Came by a link. */
  guest = false;
  private rank = NEW;
  /** On this clock: when the air of the group began, ms. */
  private zero = 0;
  private readonly since = performance.now();
  private flight = 0;
  private flying: Session | null = null;
  /** Clock of the simulation, which runs more evenly than the pictures come, ms. */
  private clock = performance.now();
  private wait = 0;
  private ticked = performance.now();
  private second = 0;
  private last: Moment | null = null;
  private said = '';
  /** Goes where the group goes, unless the player has chosen another place. */
  private follow = true;
  private leading = false;
  private going = false;
  private world: World | null = null;
  /** Thermals as worked out here, and as others have sent them. */
  private own: { field: object; rect: Rect; list: Thermal[] } | null = null;
  private readonly theirs = new Map<string, { rank: number; rev: number; rect: Rect; list: Thermal[] }>();
  private readonly far: THREE.InstancedMesh;
  private readonly tint: THREE.InstancedBufferAttribute;
  private readonly tmp = { m: new THREE.Matrix4(), q: new THREE.Quaternion(), r: new THREE.Quaternion(), p: new THREE.Vector3(), s: new THREE.Vector3(), x: new THREE.Vector3(1, 0, 0) };
  private readonly off = new AbortController();

  constructor(private readonly app: App) {
    this.party = new Party(app.ui, this, app.units, app.store.settings);
    const g = gliderGeometry();
    g.setAttribute('aTint', (this.tint = new THREE.InstancedBufferAttribute(new Float32Array(7 * 4).fill(1), 4)));
    this.far = new THREE.InstancedMesh(g, solidMaterial({ instanced: true, side: THREE.DoubleSide }), 7);
    this.far.frustumCulled = false;
    this.far.count = 0;
    app.stage.scene.add(this.far);
    const { signal } = this.off;
    addEventListener('online', () => this.room?.wake(), { signal });
    addEventListener('pagehide', () => this.room?.leave(), { signal });
    addEventListener('pageshow', (e: PageTransitionEvent) => { if (e.persisted) location.reload(); }, { signal });
    // nothing is drawn or sent while the page is hidden, so the others are told once that we stand still
    document.addEventListener('visibilitychange', () => { if (!document.hidden) this.room?.wake(); else if (this.last && this.doing === 'here') { const b = writeMoment({ ...this.last, at: this.last.at + 1, paused: true }); for (let i = 0; i < 3; i++) this.room?.fast(b); } }, { signal });
  }

  get name() {
    return cleanName(this.app.store.settings.name);
  }
  set name(n: string) {
    this.app.store.settings.name = cleanName(n);
    this.app.store.save();
    this.tellAbout();
  }

  // ------------------------------------------------------------------ coming and going

  /** A new group in the place and the weather of the moment. */
  start() {
    const w = this.app.world, s = w.site;
    this.code = newCode();
    this.air = { rev: 1, by: this.me, site: s.id, cond: packWeather(w.cond), ...(s.own ? { at: [s.launch.lat, s.launch.lon] as [number, number] } : {}) };
    this.rank = 0;
    this.connect();
  }

  /** Into the group of a link. Its place is already on the screen. */
  join(i: Invitation) {
    this.code = i.code;
    this.guest = true;
    const at = placeIn(location.search);
    this.air = { rev: 0, by: 'f'.repeat(16), site: at ? 'own' : this.app.world.site.id, cond: packWeather(i.cond ?? this.app.world.cond), ...(at ? { at } : {}) };
    this.connect();
  }

  private connect() {
    this.zero = performance.now() - this.app.world.weather.t * 1000;
    try { sessionStorage.setItem('aufwind.group', this.code); } catch { /* private mode */ }
    history.replaceState(null, '', this.search);
    void secrets(this.code).then(({ topic, key }) => {
      if (this.off.signal.aborted) return;
      // on the developer's own machine: 'local' for tabs of one browser, or the port of a relay there
      const how = /^(127\.0\.0\.1|localhost)$/.test(location.hostname) ? localStorage.getItem('aufwind.signal') ?? '' : '';
      const signal = how === 'local' ? new LocalSignal(topic) : new NostrSignal(topic, /^\d+$/.test(how) ? [`ws://127.0.0.1:${how}`] : undefined);
      this.room = new Room(this.me, signal, key, {
        join: (id) => this.joined(id), leave: (id, said) => this.left(id, said), fast: (id, d) => this.moved(id, d), sure: (id, t) => this.heard(id, t),
        full: () => { this.full = true; this.party.refresh(); }, change: () => this.party.refresh(),
      });
    });
    this.party.refresh();
  }

  /** The address of the group: where it flies, and the way in. */
  get search() {
    const a = this.air!;
    return `${a.at ? `?at=${a.at[0].toFixed(5)},${a.at[1].toFixed(5)}` : `?site=${a.site}`}${invite({ code: this.code, cond: unpackWeather(a.cond)! })}`;
  }
  get invitation() {
    return `Fly with me${this.app.world.site.name ? ` at ${this.placeName}` : ''}: ${location.origin}${location.pathname}${this.search}`;
  }
  /** The others are at the same place, but in another weather. */
  get otherWeather() {
    const a = this.air, s = this.app.world.site;
    return !this.isHere && !!a && !a.at && a.site === s.id;
  }
  get placeName() {
    const a = this.air;
    return a ? (SITES.find((s) => s.id === a.site) ?? (this.isHere ? this.app.world.site : null))?.name ?? 'another launch' : '';
  }

  /** The player has had enough of company. */
  quit() {
    this.leave();
    this.app.friends = null;
    this.app.alone();
  }

  private leave() {
    this.off.abort();
    this.room?.leave();
    try { sessionStorage.removeItem('aufwind.group'); } catch { /* private mode */ }
    for (const f of this.list.values()) this.clear(f);
    this.list.clear();
    this.app.stage.scene.remove(this.far);
    this.far.geometry.dispose();
    (this.far.material as THREE.Material).dispose();
    this.far.dispose();
    this.app.labels.people = [];
    this.app.hud.company(false);
    this.app.world.traffic.birdsOnly = false;
    this.app.world.crowd.taken = [];
    this.app.world.crowd.timer = 0;
    this.party.close();
  }

  private joined(id: string) {
    const f = this.list.get(id);
    if (f) f.gone = 0;
    else this.list.set(id, { id, about: null, gone: 0, track: null, now: null, distance: Infinity, climb: 0, gain: 0, far: 0, low: Infinity, flight: -1, called: 0, puppet: null, smoke: null, told: false, dressed: 0 });
    this.full = false;
    this.tellAbout(id);
    if (this.air!.rev) this.say({ k: 'air', air: this.air! }, id);
    this.tellThermals(id);
    this.party.refresh();
  }

  private left(id: string, said: boolean) {
    const f = this.list.get(id);
    if (!f) return;
    if (!said) { f.gone = performance.now(); this.party.refresh(); return; }
    this.drop(f);
    if (f.told) this.notice(`${f.about!.name} has left`);
  }

  private drop(f: Friend) {
    this.clear(f);
    this.list.delete(f.id);
    this.party.refresh();
  }

  private notice(text: string) {
    if (this.app.mode === 'flying') this.app.hud.say(text, 3);
  }

  /** Friends who can be talked to. */
  get company() {
    let n = 0;
    for (const f of this.list.values()) if (!f.gone && f.about) n++;
    return n;
  }

  // ------------------------------------------------------------------ talking

  private say(n: News, to?: string) {
    this.room?.sure(writeNews(n), to);
  }

  private get doing(): About['doing'] {
    const m = this.app.mode;
    return m === 'menu' || m === 'loading' ? 'menu' : this.isHere ? 'here' : 'away';
  }

  private tellAbout(to?: string) {
    const { settings: s, points } = this.app.store, o = this.app.world.geo.origin, l = liveryById(s.livery);
    const about: About = { name: this.name || 'Pilot', wing: this.app.session?.wing.id ?? s.wing, livery: l && points >= l.points ? l.id : '', who: this.who, rank: this.rank, zero: this.zero, origin: [o.lat, o.lon], doing: this.doing, best: this.best };
    this.told = this.zero;
    this.said = JSON.stringify({ ...about, zero: 0 });
    this.say({ k: 'about', about }, to);
  }
  private told = 0;
  private shouted = 0;

  /** The same after the page has been loaded again, so that nobody appears twice. */
  private readonly who = (() => { try { const k = 'aufwind.who', v = sessionStorage.getItem(k) ?? newId(); sessionStorage.setItem(k, v); return v; } catch { return newId(); } })();

  private heard(id: string, text: string) {
    const f = this.list.get(id), n = readNews(text), { app } = this;
    if (f && !n && foreign(text)) { this.stranger = true; this.party.refresh(); }
    if (!f || !n) return;
    if (n.k === 'about') {
      const before = f.about;
      f.about = n.about;
      if (!before) {
        const old = [...this.list.values()].find((o) => o !== f && o.about?.who === n.about.who && (o.gone || (o.track?.silent(performance.now()) ?? 0) > 2));
        if (old) this.drop(old);
        f.told = true;
        if (!old) { this.notice(`${n.about.name} is here`); app.sound.event({ ring: 4 }); }
      } else if (before.wing !== n.about.wing || before.livery !== n.about.livery) {
        // building a glider takes a moment, so not at every whim
        if (performance.now() - f.dressed < 1500) { f.about.wing = before.wing; f.about.livery = before.livery; } else { f.dressed = performance.now(); this.clear(f, true); }
      }
      this.settleRank();
      this.party.refresh();
    } else if (n.k === 'air') {
      if (this.air && !newer(n.air, this.air)) return;
      this.air = n.air;
      this.theirs.clear();
      this.follow = true;
      history.replaceState(null, '', this.search);
      if (!this.isHere) this.notice(`${f.about?.name ?? 'A friend'} has taken the group to ${this.placeName}. You follow when you leave this flight`);
      this.party.refresh();
    } else if (n.k === 'thermals') {
      if (n.rev !== this.air?.rev) return;
      this.theirs.set(id, { rank: f.about?.rank ?? NEW, rev: n.rev, rect: n.rect, list: n.list });
      this.mix();
    } else if (n.k === 'call') {
      const now = performance.now();
      if (now < f.called - 1500) return;
      f.called = now + 3500;
      if (this.isHere && f.now) app.sound.event('call', clamp(1.1 - f.distance / 1500, 0.15, 1), this.side(f));
    }
  }

  /** Where he is heard: -1 left, 1 right. */
  private side(f: Friend) {
    const c = this.app.stage.camera, v = this.tmp.p.set(f.now!.p[0], f.now!.p[1], f.now!.p[2]).applyMatrix4(c.matrixWorldInverse);
    return clamp(v.x / (Math.hypot(v.x, v.y, v.z) + 1), -1, 1);
  }

  /** A shout across the valley. */
  call() {
    const now = performance.now();
    if (now - this.shouted < 1500 || !this.company) return;
    this.shouted = now;
    this.say({ k: 'call' });
    this.app.sound.event('call', 0.9);
  }

  /** Takes the group to where this player is. */
  bring() {
    const w = this.app.world, s = w.site;
    this.air = { rev: (this.air?.rev ?? 0) + 1, by: this.me, site: s.id, cond: packWeather(w.cond), ...(s.own ? { at: [s.launch.lat, s.launch.lon] as [number, number] } : {}) };
    this.theirs.clear();
    this.follow = true;
    history.replaceState(null, '', this.search);
    this.say({ k: 'air', air: this.air });
    this.tellThermals();
    this.party.refresh();
  }

  // ------------------------------------------------------------------ the same place, the same air

  private checked: { world: World; cond: Conditions; air: Air; time: number; here: boolean } | null = null;
  /** Does this player fly where the group flies, in the same weather? */
  get isHere(): boolean {
    const { world: w } = this.app, a = this.air, c = this.checked;
    if (!a || !w) return false;
    if (c && c.world === w && c.cond === w.cond && c.air === a && c.time === w.cond.time) return c.here;
    const s = w.site, place = a.at ? !!s.own && Math.hypot((s.launch.lat - a.at[0]) * 111000, (s.launch.lon - a.at[1]) * 111000 * Math.cos(a.at[0] * DEG)) < 60 : s.id === a.site;
    // the hours of daylight may have cut the time a little
    const cond = unpackWeather(a.cond)!, here = place && same({ ...cond, time: w.cond.time }, w.cond) && Math.abs(cond.time - w.cond.time) < 0.3;
    this.checked = { world: w, cond: w.cond, air: a, time: w.cond.time, here };
    return here;
  }

  /** The player has chosen something else in the menu. */
  stray() {
    if (!this.leading) this.follow = false;
    if (!this.leading && !this.list.size && this.air?.rev) queueMicrotask(() => { if (!this.isHere) this.bring(); }); // nobody has come yet, so the group is wherever its maker is
    this.party.refresh();
  }

  /** Back to the others. */
  async go() {
    const a = this.air;
    if (!a || this.going || this.app.searching) return;
    this.going = this.follow = this.leading = true;
    let site: Site | null = SITES.find((s) => s.id === a.site) ?? null;
    if (a.at) {
      const p = { lat: a.at[0], lon: a.at[1] }, near = (s: Site) => Math.abs(s.launch.lat - p.lat) < 3e-4 && Math.abs(s.launch.lon - p.lon) < 4e-4;
      site = this.app.store.spots.find(near) ?? null;
      if (!site) { const r = await scout(p, true).catch(() => null); if (r?.ok && this.app.mode === 'menu') this.app.menu.addOwn((site = r.site)); }
    }
    this.going = this.leading = false;
    if (this.air !== a || this.off.signal.aborted) return;
    if (!site || this.app.mode !== 'menu') { this.follow = !!site; return; }
    this.leading = true;
    this.app.menu.pickAir(site, unpackWeather(a.cond)!);
    this.leading = false;
    this.follow = this.isHere; // or it would be tried again and again
    this.party.refresh();
  }

  /** Who came first sets the clock. Whoever knows nobody who came earlier becomes the first after a while. */
  private settleRank() {
    if (this.rank < NEW) return;
    const all = [...this.list.values()].filter((f) => f.about && !f.gone), known = all.filter((f) => f.about!.rank < NEW);
    if (known.length) this.rank = Math.max(...known.map((f) => f.about!.rank)) + 1;
    else if (performance.now() - this.since > (all.length ? 2500 : 9000) && all.every((f) => this.me < f.id)) { this.rank = 500; if (this.air && !this.air.rev) this.air = { ...this.air, rev: 1, by: this.me }; }
    else return;
    this.tellAbout();
    if (this.air?.rev) this.say({ k: 'air', air: this.air });
  }

  /** Seconds since the air of the group began. */
  get time() {
    return clamp((performance.now() - this.zero) / 1000, 0, 43200);
  }

  private keepTime() {
    const now = performance.now(), w = this.app.world.weather;
    // alone, the group's clock is this player's own, pauses and all
    if (!this.company) { if (this.isHere && this.app.mode !== 'replay') this.zero = now - w.t * 1000; return; }
    const first = [...this.list.values()].filter((f) => f.about && !f.gone && this.room!.ahead(f.id) !== null).sort((a, b) => a.about!.rank - b.about!.rank || (a.id < b.id ? -1 : 1))[0];
    if (first && (first.about!.rank < this.rank || (first.about!.rank === this.rank && first.id < this.me))) {
      const zero = first.about!.zero - this.room!.ahead(first.id)!, d = zero - this.zero;
      this.zero += Math.abs(d) > 500 ? d : d * 0.02;
    }
  }

  private tellThermals(to?: string) {
    if (this.own && this.isHere && this.air!.rev) this.say({ k: 'thermals', rev: this.air!.rev, rect: this.own.rect, list: this.own.list }, to);
  }

  /** Puts together the thermals everybody has sent. */
  private mix() {
    const { world: w } = this.app, o = this.own;
    if (!o || !this.isHere || !w.weather.ready) return;
    const sets = [{ rank: this.rank, id: this.me, rect: o.rect, list: o.list }, ...[...this.theirs].map(([id, t]) => ({ id, ...t, rank: this.list.get(id)?.about?.rank ?? t.rank }))].sort((a, b) => a.rank - b.rank || (a.id < b.id ? -1 : 1));
    const all = mergeThermals(sets), have = w.weather.thermals;
    const alike = (s: Thermal, t: Thermal) => Math.abs(s.x - t.x) + Math.abs(s.z - t.z) + Math.abs(s.offset - t.offset) + Math.abs(s.period - t.period) < 1 && Math.abs(s.strength - t.strength) < 0.02;
    if (all.length === have.length && all.every((t) => have.some((s) => alike(s, t)))) return;
    w.adopt(all.map((t) => ({ ...t })));
  }

  // ------------------------------------------------------------------ every picture

  tick(dt: number) {
    const { app } = this, now = performance.now(), w = app.world;
    if (w !== this.world) { this.world = w; for (const f of this.list.values()) this.clear(f, true); }
    // in the pause the game's own time crawls, but the others want to hear from us all the same
    const real = Math.min(1, (now - this.ticked) / 1000);
    this.ticked = now;
    const d = now - (this.clock += dt * 1000);
    this.clock += Math.abs(d) > 250 ? d : d * 0.03;
    if (!this.room) return;
    const here = this.isHere, still = app.mode === 'paused' || app.mode === 'photo', film = app.mode === 'replay' || (app.mode === 'photo' && !!app.replay);
    w.traffic.birdsOnly = here && this.company > 0;
    app.hud.company(w.traffic.birdsOnly);
    this.keepTime();
    if (here && this.company && w.weather.ready && !still && !film) w.weather.follow(this.time, dt);
    const field = w.weather.ready ? w.weather.coarseField : null;
    if (here && field && this.own?.field !== field) {
      const e = field.n * field.cell;
      this.own = { field, rect: [field.ox, field.oz, field.ox + e, field.oz + e], list: w.weather.thermals.map((t) => ({ ...t })) };
      this.mix();
      this.tellThermals();
    }
    this.tell(real, film);
    if ((this.second -= real) <= 0) this.everySecond(now);
    if (!still && !film) this.draw(dt, here);
    else if (film) this.hide();
    if (app.mode === 'photo' || app.curtain.up) app.labels.people = [];
  }

  private everySecond(now: number) {
    this.second = 0.5;
    this.settleRank();
    for (const f of [...this.list.values()]) if (f.gone && now - f.gone > FORGET * 1000) this.drop(f);
    const l = this.app.store;
    if (this.company && (Math.abs(this.told - this.zero) > 25 || !this.said.includes(`"doing":"${this.doing}"`) || !this.said.includes(`"wing":"${this.app.session?.wing.id ?? l.settings.wing}"`) || !this.said.includes(`"livery":"${liveryById(l.settings.livery)?.id ?? ''}"`))) this.tellAbout();
    if (this.follow && !this.isHere && this.app.mode === 'menu' && this.air?.rev) void this.go();
    this.party.refresh();
  }

  /** Sends where this player is. */
  private tell(dt: number, film: boolean) {
    const { app } = this, s = app.session;
    if (!s || this.doing !== 'here' || !this.company) return;
    if (s !== this.flying) { this.flying = s; this.flight = (this.flight + 1) & 255; }
    const still = app.mode === 'paused' || app.mode === 'photo', often = app.mode === 'flying' && s.phase !== 'ready';
    this.wait -= dt;
    if (this.wait > 0) return;
    this.wait = Math.max(-0.02, this.wait + 1 / (often ? OFTEN : SELDOM));
    const g = s.g;
    // in the film the glider goes back in time; the others see it where it has landed
    if (!film || !this.last) this.last = momentOf(s, this.clock, this.flight, g.pos[1] - app.world.heightAt(g.pos[0], g.pos[2]), app.store.settings.smoke && s.phase === 'fly', still);
    else this.last = { ...this.last, at: this.clock };
    this.room!.fast(writeMoment(this.last));
  }

  private moved(id: string, d: DataView) {
    const f = this.list.get(id), m = d.getUint8(0) === Kind.State ? readMoment(d) : null;
    if (!f || !m) return;
    const now = performance.now();
    if (f.track) f.track.push(m, now); else f.track = new Track(m, now);
  }

  /** When this flight is over, for the others and the report. */
  landed(r: Result) {
    this.best = r;
    this.tellAbout();
    this.party.refresh();
  }

  // ------------------------------------------------------------------ drawing

  private specOf(a: About): WingSpec {
    const w = wingById(a.wing), l = liveryById(a.livery);
    return l ? { ...w, colors: l.colors } : w;
  }
  get specOwn() {
    const { settings: s, points } = this.app.store, l = liveryById(s.livery), w = this.app.session?.wing ?? wingById(s.wing);
    return this.app.mode === 'menu' && l && points >= l.points ? { ...wingById(s.wing), colors: l.colors } : this.app.mode === 'menu' ? wingById(s.wing) : w;
  }
  /** Colour for the map and the list. */
  colorOf(a: About) {
    return this.specOf(a).colors;
  }

  private clear(f: Friend, keep = false) {
    if (f.puppet) { this.app.stage.scene.remove(f.puppet.view.group); f.puppet.view.dispose(); f.puppet = null; }
    if (f.smoke) { this.app.stage.scene.remove(f.smoke.mesh); f.smoke.dispose(); f.smoke = null; }
    if (!keep) f.track = null;
    f.now = null;
  }

  private hide() {
    this.far.count = 0;
    this.app.labels.people = [];
    for (const f of this.list.values()) { if (f.puppet) f.puppet.view.group.visible = false; if (f.smoke) f.smoke.mesh.visible = false; }
  }

  private readonly ground = (x: number, z: number) => this.app.world.heightAt(x, z);

  private draw(dt: number, here: boolean) {
    const { app } = this, w = app.world, cam = app.stage.camera.position, now = performance.now(), seen: Friend[] = [];
    if (!here || !w.terrain.rootsReady) { this.hide(); for (const f of this.list.values()) f.now = null; return; }
    for (const f of this.list.values()) {
      f.now = null;
      if (!f.track || !f.about || f.about.doing !== 'here' || (f.track.silent(now) > HOLD && (f.gone || !f.track.newest.paused))) continue;
      const m = f.track.at(this.clock, dt), o = w.geo.origin, [lat, lon] = f.about.origin;
      if (lat !== o.lat || lon !== o.lon) { const d = w.geo.toLocal({ lat, lon }); m.p[0] += d.x; m.p[2] += d.z; }
      // his ground and ours may differ by a little: close to it, its height counts
      const g = this.ground(m.p[0], m.p[2]);
      m.p[1] = lerp(g + m.above, m.p[1], smoothstep(15, 60, m.above));
      f.now = m;
      f.distance = Math.hypot(m.p[0] - cam.x, m.p[1] - cam.y, m.p[2] - cam.z);
      if (m.flight !== f.flight || m.phase !== 'fly') { if (m.flight !== f.flight) f.gain = f.far = 0; f.flight = m.flight; f.low = Infinity; }
      else { f.low = Math.min(f.low, m.p[1]); f.gain = Math.max(f.gain, m.p[1] - f.low); f.far = Math.max(f.far, Math.hypot(m.p[0] - w.launch.x, m.p[2] - w.launch.z)); }
      f.climb = damp(f.climb, m.phase === 'fly' && !m.paused ? m.v[1] : 0, 0.35, dt);
      if (m.phase === 'ready' && Math.hypot(m.p[0] - w.launch.x, m.p[2] - w.launch.z) < 60) this.take({ x: m.p[0], z: m.p[2] });
      seen.push(f);
    }
    seen.sort((a, b) => a.distance - b.distance);
    const quality = app.stage.quality.name, most = FULL[quality];
    let n = 0;
    seen.forEach((f, i) => {
      const m = f.now!, about = f.about!, near = i < most && f.distance < (f.puppet?.view.group.visible ? CLOSE * 1.25 : CLOSE);
      if (near && !f.puppet) {
        const spec = this.specOf(about), s = new Session(spec, w.weather, w, w.geo, w.site.launch, w.site.landing);
        // sewn like the player's own suit, which is there already: modelling another one would be felt in the middle of a flight
        const suit = { jacket: '#3a6c9e', accent: (app.session?.wing ?? spec).colors.accent, helmet: '#f2f2ee', harness: '#363b43', trousers: '#4a525b' }, view = new GliderView(s.g, app.hud.deckTexture, quality === 'high' || quality === 'ultra', suit);
        view.pilot.paint(spec.colors.accent);
        f.puppet = { s, view };
        app.stage.scene.add(view.group);
      }
      const p = f.puppet;
      if (p) {
        p.view.group.visible = near;
        if (near || f.smoke || m.smoke) pull(p.s, m);
        if (near) p.view.update((now / 1000) % 1000, dt, p.s, this.ground);
      }
      if (!near) {
        const t = this.tmp, c = this.specOf(about).colors, far = clamp((f.distance - 500) / 3500, 0, 1);
        t.q.set(m.q[0], m.q[1], m.q[2], m.q[3]);
        // on the ground the wing lies behind its pilot
        if (m.phase !== 'fly') t.q.multiply(t.r.setFromAxisAngle(t.x, m.pitch));
        this.far.setMatrixAt(n, t.m.compose(t.p.set(m.p[0], m.p[1] - 0.4, m.p[2]), t.q, t.s.setScalar(1 + far)));
        this.tint.setXYZW(n++, ...lin(c.top), 1);
      }
      this.trail(f, m, dt, now);
    });
    for (const f of this.list.values()) if (!f.now) { if (f.puppet) f.puppet.view.group.visible = false; if (f.smoke) this.trail(f, null, dt, now); }
    this.far.count = n;
    this.far.instanceMatrix.needsUpdate = this.tint.needsUpdate = true;
    this.names(seen, now);
  }

  private trail(f: Friend, m: Moment | null, _dt: number, now: number) {
    if (m?.smoke && !f.smoke && f.distance < 2500) {
      f.smoke = new Smoke(liveryById(f.about!.livery)?.smoke ?? [this.specOf(f.about!).colors.accent]);
      this.app.stage.scene.add(f.smoke.mesh);
    }
    if (!f.smoke) return;
    f.puppet ??= null;
    const s = f.puppet?.s ?? this.stand;
    if (m && !f.puppet) pull(s, m);
    f.smoke.trail((now - this.since) / 1000, s, this.app.world.weather, !!m?.smoke);
  }
  private spare: Session | null = null;
  /** Whom the smoke follows while his glider is too far away for more than a few points. */
  private get stand() {
    const w = this.app.world;
    return (this.spare ??= new Session(wingById('kite'), w.weather, w, w.geo, w.site.launch, w.site.landing));
  }

  // ------------------------------------------------------------------ names, map, places

  private names(seen: Friend[], now: number) {
    const u = this.app.units, me = this.app.session?.g.pos, own = this.app.mode === 'menu';
    this.app.labels.people = seen.map((f): Person => {
      const m = f.now!, d = me && !own ? Math.hypot(m.p[0] - me[0], m.p[2] - me[2]) : f.distance, parts: string[] = [];
      if (m.paused) parts.push('paused');
      else if (f.track!.silent(now) > 2.5) parts.push('no signal');
      else {
        if (d > 80) parts.push(u.dist(d < 1000 ? Math.round(d / 10) * 10 : d));
        if (m.phase === 'fly' && f.climb > 0.6 && m.time > 20) parts.push(`${u.vario(f.climb)} ${u.varioUnit}`);
        else if (m.phase === 'landed') parts.push('landed');
      }
      return { id: f.id, name: f.about!.name, text: f.called > now ? 'Juhui!' : parts.join(', '), x: m.p[0], y: m.p[1] + (m.phase === 'fly' ? 7.6 : 1.2), z: m.p[2] };
    });
  }

  /** White cloth would be lost on a map. */
  private markOf(a: About) {
    const c = this.colorOf(a), [r, g, b] = [1, 3, 5].map((i) => parseInt(c.top.slice(i, i + 2), 16));
    return Math.min(r, g, b) > 200 ? c.accent : c.top;
  }

  get marks() {
    return [...this.list.values()].flatMap((f) => { const m = f.now; return m ? [{ x: m.p[0], z: m.p[2], course: m.phase === 'fly' ? Math.atan2(m.v[0], -m.v[2]) : m.heading, name: f.about!.name, color: this.markOf(f.about!) }] : []; });
  }

  private seated = 0;
  /** While a flight is being laid out: everybody gets a place of his own on the launch, as laid out wings are eleven metres wide. */
  seat(s: Session) {
    const now = performance.now(), w = this.app.world;
    if (now < this.seated || !this.isHere || !this.company || !w.terrain.rootsReady) return;
    this.seated = now + 400;
    const L = w.launch, h = w.site.launch.heading * DEG, fx = Math.sin(h), fz = -Math.cos(h), y0 = w.heightAt(L.x, L.z), drop = y0 - w.heightAt(L.x + fx * 30, L.z + fz * 30);
    // to the right stands the windsock
    const good = [[0, 0], [-14, 0], [20, -2], [-28, 0], [34, -2], [-7, -19], [9, -20], [-21, -19]].map(([r, f]) => ({ x: L.x - fz * r + fx * f, z: L.z + fx * r + fz * f })).filter((p, i) => {
      if (!i) return true;
      const y = w.heightAt(p.x, p.z), fall = y - w.heightAt(p.x + fx * 30, p.z + fz * 30);
      return Math.abs(y - y0) < 9 && fall > drop * 0.45 && !w.isWater(p.x, p.z) && [0, 8, 18, 30].every((d) => !w.obstacle(p.x + fx * d, w.heightAt(p.x + fx * d, p.z + fz * d) + 1, p.z + fz * d, 2));
    });
    const before = [...this.list.values()].filter((f) => f.about && !f.gone && (f.about.rank < this.rank || (f.about.rank === this.rank && f.id < this.me))).length, p = good[before % good.length];
    if (Math.hypot(p.x - s.launchPos.x, p.z - s.launchPos.z) > 0.5) s.stand(p.x, p.z);
    this.take(p);
  }

  /** Onlookers make room where somebody lays out his wing. */
  private take(p: { x: number; z: number }) {
    const c = this.app.world.crowd;
    if (c.taken.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 3)) return;
    c.taken.push(p);
    c.timer = 0;
  }
}

const placeIn = (search: string): [number, number] | null => {
  const m = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/.exec(new URLSearchParams(search).get('at') ?? '');
  return m && [clamp(Number(m[1]), -84, 84), clamp(Number(m[2]), -180, 180)];
};

/**
 * Asks for the name and starts a group, or joins the one in the link.
 * @param hash the end of the link that was opened, if this is an invitation
 */
export function together(app: App, hash: string | null) {
  if (app.friends) { app.friends.party.open(); return; }
  const i = hash ? readInvite(hash) : null;
  if (hash && !i) { app.alone(); return; }
  const begin = (name: string) => {
    app.store.settings.name = cleanName(name);
    app.store.save();
    const f = (app.friends = new Friends(app));
    if (i) f.join(i); else f.start();
    app.menu.refresh();
    return f;
  };
  if (i) {
    // the country is still loading: it may as well do so in the right weather
    if (i.cond && !placeIn(location.search)) app.menu.pickAir(app.world.site, i.cond); else app.menu.root.classList.add('open');
    let back = false;
    try { back = sessionStorage.getItem('aufwind.group') === i.code; } catch { /* private mode */ }
    if (back) { begin(app.store.settings.name); return; }
  }
  askPanel(app.ui, {
    place: i && placeIn(location.search) ? 'a launch a friend has found' : app.world.site.name, invited: !!i, name: app.store.settings.name,
    go: (name) => { const f = begin(name); if (!i) void f.party.invite(); },
    alone: () => { if (i) app.alone(); },
  });
}

/** Puts a friend's glider into the state it has at this moment. */
function pull(s: Session, m: Moment) {
  const g = s.g;
  for (let k = 0; k < 3; k++) { g.pos[k] = m.p[k]; g.vel[k] = m.v[k]; g.w[k] = m.w[k]; g.acc[k] = k === 1 ? 9.8 : 0; }
  for (let k = 0; k < 4; k++) g.q[k] = m.q[k];
  g.brakeL = m.brakeL; g.brakeR = m.brakeR; g.shift = m.shift; g.bar = m.bar; g.ears = m.ears;
  for (let i = 0; i < g.infl.length; i++) g.infl[i] = m.infl[i];
  g.airspeed = Math.hypot(m.v[0], m.v[1], m.v[2]);
  s.phase = m.phase; s.canopyPitch = m.pitch; s.inflation = m.inflation; s.runSpeed = m.run; s.vario = m.vario; s.rough = m.rough; s.heading = m.heading; s.flightTime = m.time;
  s.agl = Math.max(0, m.above - STAND + 0.4);
}
