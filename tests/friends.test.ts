/** Two and three games in one group, with real weather and real gliders, but without pictures and without a network. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { App } from '../src/game/app';
import { Session, type PilotInput } from '../src/game/session';
import { SITES } from '../src/game/sites';
import { Units } from '../src/game/store';
import { GliderView } from '../src/render/gliderView';
import { Weather, type Conditions, type Thermal } from '../src/sim/weather';
import { wingById } from '../src/sim/wings';
import type { Person } from '../src/ui/labels';
import { GeoFrame } from '../src/world/geo';
import { unpackWeather } from '../src/net/code';
import { Peer } from './paper';

/** Just enough of a page for the interface to be built. */
class El {
  children: (El | string)[] = []; className = ''; hidden = false; isConnected = true; dataset = {}; style = {}; value = ''; attrs: Record<string, string> = {};
  constructor(readonly tag: string) {}
  append(...c: (El | string)[]) { this.children.push(...c); }
  replaceChildren(...c: (El | string)[]) { this.children = c; }
  setAttribute(k: string, v: string) { this.attrs[k] = v; }
  addEventListener() {} remove() { this.isConnected = false; } querySelector() { return null; } focus() {} blur() {}
  set innerHTML(_: string) { throw new Error('foreign text must never become HTML'); }
  get textContent(): string { return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join(' '); }
}

const site = SITES.find((s) => s.id === 'interlaken')!;
const geo = () => new GeoFrame({ lat: (site.launch.lat + site.landing.lat) / 2, lon: (site.launch.lon + site.landing.lon) / 2 });
const height = (g: GeoFrame) => { const L = g.toLocal(site.launch); return (x: number, z: number) => 700 + 900 * Math.exp(-(((x - L.x) / 2600) ** 2) - ((z - L.z + 300) / 1700) ** 2) * (1 + 0.12 * Math.sin(x / 800)); };
const day: Conditions = { windDir: 230, windSpeed: 10, thermals: 0.8, base: 2700, time: 13, dayOfYear: 196, turbulence: 1, clouds: true };
const hands: PilotInput = { brakeL: 0, brakeR: 0, shift: 0, bar: 0, launch: false };

/** @param shade how this device sees the colours of the ground: pictures are not decoded alike everywhere */
async function country(cond: Conditions, shade = 0, at = site) {
  const g = geo(), h = height(g), L = g.toLocal(at.launch), T = g.toLocal(at.landing);
  const terrain = {
    rootsReady: true, heightAt: h,
    requestGrid: async (z: number, x0: number, y0: number, nx: number, ny: number) => {
      const c = g.tileSize(z) / 512, o = g.tileOrigin(z, 0, 0), a = new Float32Array(nx * ny);
      for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) a[j * nx + i] = h(o.x + (x0 + i + 0.5) * c, o.z + (y0 + j + 0.5) * c);
      return a;
    },
  };
  const weather = new Weather({
    terrain, geo: g, conditions: cond, sun: [0.1, 0.85, 0.5], centre: { x: 0, z: 0 }, coastal: false, valleyWind: 1, launch: { ...L, heading: at.launch.heading }, hotspots: [], seed: 5,
    colorAt: (x, z, o) => { o[0] = 110 + shade * Math.sin(x / 300); o[1] = 125 + shade * Math.sin(z / 270); o[2] = 80; return true; },
  }, false);
  await weather.init();
  return { site: at, cond, geo: g, terrain, weather, launch: L, landing: T, traffic: { birdsOnly: false }, crowd: { taken: [] as { x: number; z: number }[], timer: 0 }, heightAt: h, isWater: () => false, obstacle: () => null, adopted: 0, adopt(l: Thermal[]) { this.adopted++; weather.adopt(l); } };
}
type Country = Awaited<ReturnType<typeof country>>;

const store: Record<string, string> = {};
let busy = 0, url = new URL('http://localhost/'), owner = '';
const games: Game[] = [];

class Game {
  readonly settings = { name: '', wing: 'kite', livery: '', smoke: false, units: 'metric' as const };
  readonly said: string[] = []; readonly heard: unknown[] = [];
  readonly app: App;
  readonly picked: string[] = [];
  readonly time: { t: number };
  constructor(readonly who: string, public world: Country) {
    const game = this, camera = new THREE.PerspectiveCamera();
    this.time = { t: 0 };
    this.app = {
      ui: new El('div'), units: new Units(this.settings as never), store: { settings: this.settings, points: 200, save() {}, spots: [] },
      stage: { scene: new THREE.Scene(), camera, quality: { name: 'high' } }, get world() { return game.world; }, session: null, mode: 'menu', replay: null, searching: false, curtain: { up: false }, friends: null,
      hud: { company() {}, say: (t: string) => this.said.push(t), deckTexture: new THREE.Texture() }, sound: { event: (e: unknown) => this.heard.push(e) }, labels: { people: [] as Person[] },
      menu: { refresh() {}, root: { classList: { add() {} } }, addOwn() {}, pickAir: (s: { id: string }, c: Conditions) => { this.picked.push(s.id); this.next = { id: s.id, c }; } },
      alone() {},
    } as unknown as App;
    games.push(this);
  }
  next: { id: string; c: Conditions } | null = null;
  get f() { return this.app.friends!; }
  get people() { return this.app.labels.people; }
  async enter(hash: string | null, name = this.who) {
    owner = this.who;
    const { Friends } = await import('../src/game/friends'), { readInvite } = await import('../src/net/code');
    this.settings.name = name;
    for (const k of Object.keys(store)) delete store[k]; // every browser has its own
    const f = (this.app.friends = new Friends(this.app));
    if (hash) f.join(readInvite(hash)!); else f.start();
    return url.search + url.hash;
  }
  /** Takes off, or is put into the air. */
  fly(x: number, y: number, z: number, heading = 0) {
    const w = this.world, s = new Session({ ...wingById(this.settings.wing) }, w.weather, w as never, w.geo, site.launch, site.landing);
    this.f.seat(s);
    s.assist = true;
    if (y) s.startAirborne(x, y, z, heading);
    (this.app as { session: Session }).session = s;
    this.app.mode = 'flying';
    return s;
  }
  input = hands;
  tick(dt: number) {
    const s = this.app.session;
    if (this.app.mode === 'flying' && s) { s.update(dt, this.input); this.app.stage.camera.position.set(s.g.pos[0], s.g.pos[1] + 3, s.g.pos[2] + 12); this.app.stage.camera.updateMatrixWorld(); }
    else if (this.app.mode === 'menu') this.world.weather.update(dt, 0, 1500, 0);
    this.app.friends?.tick(dt);
  }
}

/** Everybody's pictures and the post between them, 50 a second. */
async function run(seconds: number, each?: (t: number) => void) {
  for (let i = 0; i < seconds * 50; i++) {
    await vi.advanceTimersByTimeAsync(20);
    do await new Promise((r) => setImmediate(r)); while (busy);
    for (const g of games) g.tick(0.02);
    each?.(i / 50);
  }
}

describe('friends in the air', () => {
  beforeEach(() => {
    for (const n of ['encrypt', 'decrypt', 'digest', 'deriveBits', 'deriveKey', 'importKey'] as const) {
      const real = (crypto.subtle[n] as (...a: unknown[]) => Promise<unknown>).bind(crypto.subtle);
      vi.spyOn(crypto.subtle, n).mockImplementation((async (...a: unknown[]) => { busy++; try { return await real(...a); } finally { busy--; } }) as never);
    }
    url = new URL('http://localhost/?site=interlaken');
    const page = { createElement: (t: string) => new El(t), addEventListener() {}, hidden: false };
    vi.stubGlobal('document', page);
    vi.stubGlobal('addEventListener', () => {});
    vi.stubGlobal('location', { get search() { return url.search; }, get hash() { return url.hash; }, hostname: 'localhost', origin: 'http://localhost', pathname: '/', reload() {} });
    vi.stubGlobal('history', { replaceState: (_a: unknown, _b: string, u: string) => { url = new URL(u, 'http://localhost/'); } });
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } });
    vi.stubGlobal('localStorage', { getItem: (k: string) => (k === 'aufwind.signal' ? 'local' : null), setItem() {} });
    vi.stubGlobal('RTCPeerConnection', class { constructor() { return new Peer(owner) as never; } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    Peer.walls.clear();
  });
  afterEach(async () => { for (const g of games.splice(0)) g.f?.quit(); await vi.advanceTimersByTimeAsync(600); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('meet over a link, in one air, though their devices would have made two', async () => {
    const a = new Game('Ana', await country(day)), link = await a.enter(null);
    expect(link).toMatch(/^\?site=interlaken#fly=/);
    await run(20);
    const other = await country(unpackWeather(link.split('.').at(-1)!)!, 14);
    const mine = other.weather.thermals.map((t) => Math.round(t.x)).join(), hers = a.world.weather.thermals.map((t) => Math.round(t.x)).join();
    expect(mine).not.toBe(hers);
    const b = new Game('Ben', other);
    await b.enter(new URL(link, 'http://localhost').hash);
    await run(6);
    expect(a.f.company).toBe(1); expect(b.f.company).toBe(1);
    expect([...b.f.list.values()][0].about!.name).toBe('Ana');
    expect(a.f.isHere && b.f.isHere).toBe(true);
    // the same thermals at the same moment of their lives
    expect(b.world.weather.thermals).toHaveLength(a.world.weather.thermals.length);
    a.world.weather.thermals.forEach((t, i) => { const o = b.world.weather.thermals[i]; for (const k of ['x', 'z', 'ground', 'strength', 'radius', 'period', 'offset', 'top'] as const) expect(o[k]).toBeCloseTo(t[k], 2); });
    expect(a.world.adopted).toBe(0); expect(b.world.adopted).toBe(1);
    expect(b.world.weather.t).toBeGreaterThan(24);
    await run(20);
    expect(Math.abs(a.world.weather.t - b.world.weather.t)).toBeLessThan(0.05);
    a.world.weather.thermals.forEach((t, i) => expect(Math.abs(t.active - b.world.weather.thermals[i].active)).toBeLessThan(0.02));
    const p = [300, 1700, 200] as const, wa = a.world.weather.windAt(...p, new Float64Array(3), false), wb = b.world.weather.windAt(...p, new Float64Array(3), false);
    for (let k = 0; k < 3; k++) expect(wa[k]).toBeCloseTo(wb[k], 1);
  });

  it('see each other where they are, with the right wing, near and far', async () => {
    const a = new Game('Ana', await country(day)), link = await a.enter(null), hash = new URL(link, 'http://localhost').hash;
    const b = new Game('Ben', await country(day)); b.settings.wing = 'swift'; b.settings.livery = 'gold'; b.settings.smoke = true;
    await b.enter(hash, 'Ben <i>'); await run(5);
    const sa = a.fly(0, 2100, 0), sb = b.fly(30, 2105, 10);
    b.input = { ...hands, brakeR: 0.45, shift: 0.4 };
    const was: number[][] = [];
    let worst = 0;
    await run(12, (t) => { was.push([...sb.g.pos]); const m = [...a.f.list.values()][0].now; if (t > 3 && m) worst = Math.max(worst, Math.min(...was.slice(-40).map((p) => Math.hypot(p[0] - m.p[0], p[1] - m.p[1], p[2] - m.p[2])))); });
    const f = [...a.f.list.values()][0];
    expect(worst).toBeLessThan(0.2);
    expect(f.puppet!.view).toBeInstanceOf(GliderView);
    expect(f.puppet!.view.group.visible).toBe(true);
    expect(f.puppet!.view.g.spec.id).toBe('swift'); expect(f.puppet!.view.g.spec.colors.pattern).toBe(7);
    expect(f.puppet!.s.g.brakeR).toBeCloseTo(sb.g.brakeR, 1);
    expect(f.smoke!.mesh.visible).toBe(true);
    expect(a.people).toHaveLength(1);
    expect(a.people[0].name).toBe('Ben i');
    expect(a.world.traffic.birdsOnly).toBe(true);
    // further away the simple one
    sb.startAirborne(900, 2300, 0, 0); await run(4);
    expect(f.puppet!.view.group.visible).toBe(false);
    expect((a.app.stage.scene.children.find((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh).count).toBe(1);
    expect(a.people[0].text).toMatch(/^\d+ m/);
    expect(a.f.marks[0]).toMatchObject({ name: 'Ben i', color: '#e0a21b' });
    void sa;
  });

  it('stand side by side on the launch, run, fly and land', async () => {
    const a = new Game('Ana', await country(day)), link = await a.enter(null), b = new Game('Ben', await country(day)), c = new Game('Cla', await country(day)), hash = new URL(link, 'http://localhost').hash;
    await b.enter(hash); await run(4); await c.enter(hash); await run(5);
    const all = [a, b, c].map((g) => g.fly(0, 0, 0));
    await run(2);
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]]) expect(Math.hypot(all[i].g.pos[0] - all[j].g.pos[0], all[i].g.pos[2] - all[j].g.pos[2])).toBeGreaterThan(13);
    const seen = (g: Game, n: string) => [...g.f.list.values()].find((f) => f.about!.name === n)!;
    expect(seen(a, 'Ben').now!.phase).toBe('ready');
    expect(a.world.crowd.taken).toHaveLength(3);
    expect(seen(a, 'Ben').puppet!.view.g.pos[1]).toBeCloseTo(all[1].g.pos[1], 1);
    b.input = { ...hands, launch: true };
    const phases = new Set<string>();
    await run(12, () => { const m = seen(a, 'Ben').now; if (m) phases.add(m.phase); if (all[1].phase === 'fly') b.input = hands; });
    expect([...phases]).toEqual(['ready', 'inflate', 'run', 'fly']);
    const L = b.world.landing;
    all[1].startAirborne(L.x, b.world.heightAt(L.x, L.z) + 3, L.z, 0);
    b.input = { ...hands, brakeL: 0.8, brakeR: 0.8 };
    await run(10);
    expect(all[1].phase).toBe('landed');
    expect(seen(a, 'Ben').now!.phase).toBe('landed');
    b.f.landed({ time: 62, gain: 5, far: 900, top: 1800 });
    await run(1);
    expect(seen(a, 'Ben').about!.best).toEqual({ time: 62, gain: 5, far: 900, top: 1800 });
    expect((a.f.party.table() as unknown as El).textContent).toContain('Ben');
  });

  it('pause, call, get lost and come back', async () => {
    const a = new Game('Ana', await country(day)), link = await a.enter(null), hash = new URL(link, 'http://localhost').hash, b = new Game('Ben', await country(day));
    await b.enter(hash); await run(5);
    a.fly(0, 2100, 0); b.fly(200, 2100, 0); await run(2);
    b.app.mode = 'paused'; await run(2);
    const p = [...a.f.list.values()][0];
    expect(p.now!.paused).toBe(true); expect(a.people[0].text).toBe('paused');
    const held = b.world.weather.t; await run(5);
    b.app.mode = 'flying'; await run(1);
    expect(b.world.weather.t - held).toBeGreaterThan(5.5); // the air has gone on meanwhile
    b.f.call(); await run(0.5);
    expect(a.people[0].text).toBe('Juhui!'); expect(a.heard.at(-1)).toBe('call');
    for (const q of Peer.all.values()) q.cut = true;
    let alone = 0;
    await run(17, () => { if (!a.f.company) alone++; });
    expect(alone).toBeGreaterThan(10); expect(alone).toBeLessThan(250); // up to five seconds

    expect(a.f.company).toBe(1); expect(b.f.company).toBe(1); expect(a.f.list.size).toBe(1);
    b.f.quit(); await run(1);
    expect(a.f.list.size).toBe(0); expect(a.people).toHaveLength(0); expect(a.said.at(-1)).toBe('Ben has left');
    expect(a.app.stage.scene.children.filter((o) => o.type === 'Group')).toHaveLength(0);
  });

  it('go on when the first one leaves, and take the group elsewhere', async () => {
    const a = new Game('Ana', await country(day)), link = await a.enter(null), hash = new URL(link, 'http://localhost').hash, b = new Game('Ben', await country(day));
    await run(15); await b.enter(hash); await run(5);
    const t = b.f.time; a.f.quit(); games.splice(games.indexOf(a), 1); await run(3);
    expect(b.f.time - t).toBeCloseTo(3, 0);
    const c = new Game('Cla', await country(day)); await c.enter(hash); await run(6);
    expect(c.f.company).toBe(1); expect(Math.abs(c.f.time - b.f.time)).toBeLessThan(0.2);
    // Ben goes to Verbier and takes Cla along
    const verbier = SITES.find((s) => s.id === 'verbier')!;
    b.world = { ...(await country({ ...day, thermals: 0.5 })), site: verbier }; b.f.stray(); await run(1);
    expect(b.f.isHere).toBe(false); expect([...c.f.list.values()][0].now).toBeNull();
    b.f.bring(); await run(2);
    expect(c.picked).toEqual(['verbier']); expect(c.next!.c.thermals).toBe(0.5);
    expect(b.f.isHere).toBe(true);
  });

  it('are left alone by strangers and by nonsense', async () => {
    const a = new Game('Ana', await country(day)); await a.enter(null); await run(1);
    const before = a.world.weather.thermals.length;
    const f = a.f as unknown as { heard(i: string, t: string): void; moved(i: string, d: DataView): void; joined(i: string): void };
    f.heard('0'.repeat(16), '{}'); f.joined('1'.repeat(16));
    for (const t of ['x', '{"v":1,"k":"thermals","rev":1,"rect":[0,0,9,9],"list":[[1,2]]}', '{"v":9}', '{"v":1,"k":"about","about":{"name":"<script>"}}']) f.heard('1'.repeat(16), t);
    f.moved('1'.repeat(16), new DataView(new ArrayBuffer(3)));
    await run(1);
    expect(a.f.company).toBe(0); expect(a.world.weather.thermals).toHaveLength(before);
  });
});
