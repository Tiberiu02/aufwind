/** Flying together: links, first contact, the mesh, what is written and read, and smooth gliders out of a bad line. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { schnorr } from '@noble/secp256k1';
import { rng } from '../src/core/math';
import { invite, newCode, open, packWeather, readInvite, seal, secrets, unpackWeather } from '../src/net/code';
import { NostrSignal, kindOf, note, type Note } from '../src/net/nostr';
import { MOST, Room, newId, type RoomEvents } from '../src/net/room';
import type { Signal } from '../src/net/signal';
import { Track, pose } from '../src/net/track';
import { cleanName, mergeThermals, newer, readMoment, readNews, writeMoment, writeNews, type About, type Moment } from '../src/net/wire';
import type { Thermal } from '../src/sim/weather';

const cond = { dayOfYear: 291, time: 13.25, windDir: 230, windSpeed: 12, thermals: 0.65, base: 2850, clouds: true, turbulence: 1, fog: 1050 };

describe('the link of a group', () => {
  it('carries a secret and the exact weather', () => {
    const code = newCode(), h = invite({ code, cond });
    expect(h).toMatch(/^#fly=[0-9a-z]{16}\.[\w-]{22}$/);
    expect(readInvite(h)).toEqual({ code, cond });
    const clear = { ...cond, fog: undefined };
    delete clear.fog;
    expect(unpackWeather(packWeather(clear))).toEqual(clear);
  });
  it('works without the weather, and other links are none', () => {
    expect(readInvite('#fly=0123456789abcdef')).toEqual({ code: '0123456789abcdef', cond: null });
    for (const h of ['', '#fly=', '#fly=short', '#vs=abc', '#fly=0123456789abcdeu', '#fly=0123456789abcdef.x', '#fly=0123456789abcdef<b>']) expect(readInvite(h)).toBeNull();
  });
  it('shows the relays neither code nor words', async () => {
    const a = await secrets('0123456789abcdef'), b = await secrets('0123456789abcdeg'), again = await secrets('0123456789abcdef');
    expect(a.topic).toMatch(/^[0-9a-f]{32}$/);
    expect(again.topic).toBe(a.topic);
    expect(b.topic).not.toBe(a.topic);
    const t = await seal(a.key, 'wörter');
    expect(await open(again.key, t)).toBe('wörter');
    expect(await open(b.key, t)).toBeNull();
    expect(await open(a.key, t.slice(0, -4) + 'AAAA')).toBeNull();
    expect(await open(a.key, '%%%')).toBeNull();
  });
});

// ------------------------------------------------------------------------ writing and reading

const still: Moment = {
  at: 1000, flight: 3, phase: 'fly', smoke: true, paused: false, p: [1234.5, 1800.25, -4321.75], above: 412.4, q: [0.1, -0.7, 0.05, 0.7053367989832943], v: [9.5, -1.1, 3.2], w: [0.02, -0.3, 0.1],
  brakeL: 0.4, brakeR: 0, shift: -0.5, bar: 1, ears: 0, inflation: 1, run: 0, vario: -1.1, rough: 0.6, pitch: 0, heading: 1.2, time: 321.5, infl: Array.from({ length: 14 }, (_, i) => (i < 3 ? 0.2 : 1)),
};

describe('what friends write', () => {
  it('fits a moment of a glider into 64 bytes and gets it back', () => {
    const b = writeMoment(still), m = readMoment(new DataView(b.buffer))!;
    expect(b.length).toBe(64);
    expect(m.phase).toBe('fly'); expect(m.smoke).toBe(true); expect(m.paused).toBe(false); expect(m.flight).toBe(3); expect(m.at).toBe(1000);
    for (let k = 0; k < 3; k++) { expect(m.p[k]).toBeCloseTo(still.p[k], 2); expect(m.v[k]).toBeCloseTo(still.v[k], 1); expect(m.w[k]).toBeCloseTo(still.w[k], 2); }
    for (let k = 0; k < 4; k++) expect(m.q[k]).toBeCloseTo(still.q[k], 3);
    expect(m.above).toBeCloseTo(412.4, 1); expect(m.brakeL).toBeCloseTo(0.4, 2); expect(m.shift).toBeCloseTo(-0.5, 2); expect(m.time).toBeCloseTo(321.5, 1);
    m.infl.forEach((v, i) => expect(v).toBeCloseTo(still.infl[i], 1));
  });
  it('refuses nonsense and never lets a wild number through', () => {
    const ok = writeMoment(still), R = rng(5);
    expect(readMoment(new DataView(ok.buffer, 0, 60))).toBeNull();
    const nan = ok.slice(); new DataView(nan.buffer).setFloat32(8, NaN); expect(readMoment(new DataView(nan.buffer))).toBeNull();
    const far = ok.slice(); new DataView(far.buffer).setFloat32(8, 1e30); expect(readMoment(new DataView(far.buffer))).toBeNull();
    const flat = ok.slice(); flat.fill(0, 22, 30); expect(readMoment(new DataView(flat.buffer))).toBeNull();
    const later = ok.slice(); later[1] = (later[1] & 63) | 128; expect(readMoment(new DataView(later.buffer))).toBeNull();
    let through = 0;
    for (let i = 0; i < 20000; i++) {
      const b = ok.slice();
      for (let k = 0; k < 6; k++) b[Math.floor(R() * 64)] = Math.floor(R() * 256);
      const m = readMoment(new DataView(b.buffer));
      if (!m) continue;
      through++;
      const all = [...m.p, ...m.q, ...m.v, ...m.w, ...m.infl, m.above, m.brakeL, m.brakeR, m.shift, m.bar, m.ears, m.inflation, m.run, m.vario, m.rough, m.pitch, m.heading, m.time];
      expect(all.every(Number.isFinite)).toBe(true);
      expect(Math.hypot(...m.v)).toBeLessThan(90.01);
      expect(Math.hypot(...m.q)).toBeCloseTo(1, 6);
    }
    expect(through).toBeGreaterThan(1000);
  });
  it('keeps names short and harmless', () => {
    expect(cleanName('  Ana  ')).toBe('Ana');
    expect(cleanName('Jürg & Zoë')).toBe('Jürg & Zoë');
    expect(cleanName('Ștefănuță Țiriac junior')).toBe('Ștefănuță Țiri');
    expect(cleanName('<img src=x onerror=alert(1)>')).not.toMatch(/[<>="]/);
    expect(cleanName('a\u202Eb\u0000\u200Bc\nd')).toBe('abcd');
    expect(cleanName('Z' + '\u0300'.repeat(50) + 'o')).toBe('Zo');
    expect(cleanName({ toString: () => 'x' })).toBe('');
    expect(cleanName('🪂')).toBe('');
  });
  it('checks everything that comes over the sure channel', () => {
    const about: About = { name: 'Ana', wing: 'swift', livery: 'gold', who: 'abcdef0123456789', rank: 2, zero: 123.5, origin: [46.7, 7.8], doing: 'here', best: { time: 100, gain: 200, far: 3000, top: 2500 } };
    expect(readNews(writeNews({ k: 'about', about }))).toEqual({ k: 'about', about });
    const raw = JSON.parse(writeNews({ k: 'about', about }));
    const bent = (f: (m: typeof raw) => void) => { const m = structuredClone(raw); f(m); return readNews(JSON.stringify(m)); };
    expect(bent((m) => { m.v = 2; })).toBeNull();
    expect(bent((m) => { m.about.wing = '__proto__'; m.about.livery = 'none'; m.about.name = '<b>'; m.about.doing = 'x'; m.about.best = { time: 'a' }; })).toMatchObject({ about: { wing: 'kite', livery: '', name: 'b', doing: 'menu', best: null } });
    expect(bent((m) => { m.about.origin = [1e9, 0]; })).toBeNull();
    expect(bent((m) => { m.about.rank = '1'; })).toBeNull();
    const air = { rev: 1, by: '00112233445566aa', site: 'interlaken', cond: packWeather(cond) };
    expect(readNews(writeNews({ k: 'air', air }))).toEqual({ k: 'air', air });
    expect(readNews(writeNews({ k: 'air', air: { ...air, site: '../x?y' } }))).toBeNull();
    expect(readNews(writeNews({ k: 'air', air: { ...air, cond: 'x' } }))).toBeNull();
    for (const t of ['', 'null', '[]', '{', '{"v":1}', '{"v":1,"k":"about"}', '{"v":1,"k":"thermals","rev":1,"rect":[0,0,1,1],"list":[[1]]}', '7']) expect(readNews(t)).toBeNull();
    expect(newer({ ...air, rev: 2 }, air)).toBe(true);
    expect(newer({ ...air, by: '0000000000000000' }, air)).toBe(true);
    expect(newer(air, air)).toBe(false);
  });
});

const thermal = (x: number, z: number, strength = 4): Thermal => ({ x, z, ground: 900, strength, radius: 150, period: 1000, offset: 10, duty: 0.7, active: 0, cloud: 0, top: 2400, seed: 77 });

describe('one air for all', () => {
  it('takes the thermals of whoever came first, and others where nobody was', () => {
    const a = { rect: [-1000, -1000, 1000, 1000] as [number, number, number, number], list: [thermal(0, 0), thermal(700, 700)] };
    const b = { rect: [0, -1000, 3000, 1000] as [number, number, number, number], list: [thermal(40, 10, 5), thermal(500, -600), thermal(2000, 0)] };
    const all = mergeThermals([a, b]);
    expect(all.map((t) => [t.x, t.z])).toEqual([[0, 0], [700, 700], [2000, 0]]);
    // on both sides the same, whoever works it out
    expect(mergeThermals([a, { rect: b.rect, list: all.filter((t) => t.x > 0) }])).toEqual(all);
  });
  it('arrives as it was sent', () => {
    const list = [thermal(12.3456, -99.9), thermal(2000, 3000, 7.7)], n = readNews(writeNews({ k: 'thermals', rev: 2, rect: [0, 1, 2, 3], list }));
    if (n?.k !== 'thermals') throw new Error('lost');
    expect(n.list).toHaveLength(2);
    expect(n.list[0].x).toBeCloseTo(12.3456, 2);
    expect(n.list[1]).toMatchObject({ x: 2000, z: 3000, strength: 7.7, seed: 77 });
  });
});

// ------------------------------------------------------------------------ smooth gliders

/** A glider that circles, climbs and changes its bank, as it really flies. */
function truth(t: number): Moment {
  const r = 32, w = 0.33 + 0.05 * Math.sin(t * 0.4), a = 0.33 * t - 0.125 * Math.cos(t * 0.4), h = a + Math.PI / 2;
  // position on a circle whose angle is a; heading along it
  const p: [number, number, number] = [r * Math.cos(a), 1500 + 1.2 * t, r * Math.sin(a)], v: [number, number, number] = [-r * w * Math.sin(a), 1.2, r * w * Math.cos(a)];
  const y = -(h + Math.PI / 2) / 2; // about the vertical
  return { ...still, at: t * 1000, phase: 'fly', p, v, q: [0, Math.sin(y), 0, Math.cos(y)], w: [0, -w, 0], above: 300 + 1.2 * t, time: t };
}

/** Sends the flight over a line and looks at what is shown; returns errors against the true place at the moment shown, and jerks. */
function fly(o: { latency: number; jitter: number; loss: number; every: number; fps: number; seconds?: number; hole?: [number, number]; ahead?: number }) {
  const R = rng(11), mail: { t: number; m: Moment }[] = [], end = o.seconds ?? 40, clock = o.ahead ?? 5e6;
  for (let t = 0; t < end; t += o.every) {
    if (R() < o.loss || (o.hole && t > o.hole[0] && t < o.hole[1])) continue;
    const m = truth(t);
    m.at = t * 1000 + clock;
    mail.push({ t: t + o.latency + o.jitter * R(), m: readMoment(new DataView(writeMoment(m).buffer))! });
  }
  mail.sort((a, b) => a.t - b.t);
  let track: Track | null = null, i = 0, last: number[] | null = null, lastV: number[] | null = null, worst = 0, jerk = 0, turn = 0, delay = 0, n = 0, back = 0, lastQ: number[] | null = null;
  const dt = 1 / o.fps;
  for (let t = 0; t < end; t += dt) {
    while (i < mail.length && mail[i].t <= t) { if (track) track.push(mail[i].m, t * 1000); else track = new Track(mail[i].m, t * 1000); i++; }
    if (!track) continue;
    const s = track.at(t * 1000, dt), p = [...s.p];
    if (t > 6) {
      const v = last!.map((x, k) => (p[k] - x) / dt);
      // the nearest moment of the real flight, as the exact delay does not matter
      let e = 1e9;
      for (let d = 0; d < 1.6; d += 0.004) { const q = truth(t - d).p; e = Math.min(e, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2])); }
      worst = Math.max(worst, e);
      if (lastV) { jerk = Math.max(jerk, Math.hypot(...v.map((x, k) => x - lastV![k]))); const dir = v[0] * truth(t - 0.3).v[0] + v[2] * truth(t - 0.3).v[2]; if (dir < 0) back++; }
      lastV = v;
      turn = Math.max(turn, 2 * Math.acos(Math.min(1, Math.abs(s.q.reduce((x, y, k) => x + y * lastQ![k], 0)))) / dt);
      delay = Math.max(delay, track.delay); n++;
    }
    last = p; lastQ = [...s.q];
  }
  if (process.env.SHOW) console.log(JSON.stringify(o), JSON.stringify({ worst, acc: jerk * o.fps, turn, delay, back, n }));
  return { worst, jerk, turn, delay, back, n };
}

describe('gliders of friends', () => {
  it('fly smoothly on a good line, close behind the truth', () => {
    const r = fly({ latency: 0.02, jitter: 0.005, loss: 0, every: 1 / 15, fps: 60 });
    expect(r.worst).toBeLessThan(0.06);
    expect(r.jerk * 60).toBeLessThan(10);
    expect(r.delay).toBeLessThan(110);
    expect(r.turn).toBeLessThan(0.46);
  });
  it('and over 200 ms with a tenth lost and arriving unevenly', () => {
    for (const fps of [24, 60, 120]) {
      const r = fly({ latency: 0.2, jitter: 0.06, loss: 0.1, every: 1 / 15, fps });
      expect(r.worst).toBeLessThan(0.35);
      expect(r.back).toBe(0);
      expect(r.jerk * fps).toBeLessThan(25); // m/s²; the circle itself takes 5
      expect(r.turn).toBeLessThan(0.7);
    }
  });
  it('and from a device that manages five pictures a second', () => {
    const r = fly({ latency: 0.1, jitter: 0.03, loss: 0.03, every: 0.2, fps: 60 });
    expect(r.worst).toBeLessThan(0.5);
    expect(r.back).toBe(0);
  });
  it('glide on through a hole of a second and come back without a jump', () => {
    const r = fly({ latency: 0.05, jitter: 0.01, loss: 0, every: 1 / 15, fps: 60, hole: [20, 21] });
    expect(r.worst).toBeLessThan(5);
    expect(r.jerk * 60).toBeLessThan(130);
    expect(r.delay).toBeLessThan(110);
  });
  it('stand still when nothing more comes, instead of flying on for ever', () => {
    const m = truth(5), late = pose([m], m.at + 20000);
    expect(Math.hypot(...late.p.map((x, k) => x - m.p[k]))).toBeLessThan(11);
    const t = new Track(m, 0);
    for (let i = 0; i < 600; i++) t.at(i * 16, 0.016);
    expect(t.silent(9600)).toBeCloseTo(9.6, 1);
  });
  it('do not fly from the landing back to the launch', () => {
    const a = { ...truth(1), flight: 1 }, b = { ...truth(1.066), flight: 2, p: [5000, 2000, 5000] as [number, number, number] };
    expect(pose([a, b], (a.at + b.at) / 2).p[0]).toBeLessThan(100);
    const t = new Track(a, 1000);
    t.at(1100, 0.016);
    t.push(b, 1066);
    for (let i = 0; i < 20; i++) t.at(1100 + i * 16, 0.016);
    expect(t.at(1500, 0.016).p[0]).toBeGreaterThan(4990);
  });
  it('take things in any order, twice, and after a restart of the clock', () => {
    const t = new Track(truth(1), 1000);
    for (const s of [1.2, 1.1, 1.1, 1.3]) t.push(truth(s), s * 1000 + 50);
    expect(t.newest.at).toBe(1300);
    const p = t.at(1400, 0.016).p;
    expect(p.every(Number.isFinite)).toBe(true);
    const late = new Track({ ...truth(1), at: 4e9 }, 1000);
    late.at(1100, 0.016);
    late.push({ ...truth(1.4), at: 5 }, 1200);
    expect(late.newest.at).toBe(5);
    expect(late.at(1300, 0.016).p.every(Number.isFinite)).toBe(true);
  });
});

// ------------------------------------------------------------------------ the mesh, over lines made of paper

const wait = (n: number) => vi.advanceTimersByTimeAsync(n);

/** A street with one pigeon post: everybody hears everything. */
class Post {
  ends = new Set<PostEnd>();
  heard: string[] = [];
  copies = 3;
}
class PostEnd implements Signal {
  onText: (t: string) => void = () => {};
  onChange = () => {};
  open = 0;
  dead = false;
  constructor(readonly post: Post) { post.ends.add(this); setTimeout(() => { this.open = 1; this.onChange(); }, 50); }
  send(t: string) { this.post.heard.push(t); for (const e of this.post.ends) for (let i = 0; i < this.post.copies; i++) setTimeout(() => e.open && e.onText(t), 40 + 15 * i); }
  wake() {}
  close() { this.open = 0; this.post.ends.delete(this); }
}

class Wire {
  binaryType = '';
  readyState = 'connecting';
  bufferedAmount = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  other: Wire | null = null;
  constructor(readonly pc: Peer) {}
  send(d: unknown) { if (this.readyState !== 'open') throw new Error('closed'); const o = this.other!; setTimeout(() => { if (o.readyState === 'open' && !this.pc.cut && !o.pc.cut) o.onmessage?.({ data: d instanceof Uint8Array ? d.slice().buffer : d }); }, 30); }
}
/** Two of them connect once descriptions have gone both ways, unless something stands between their owners. */
class Peer extends EventTarget {
  static all = new Map<string, Peer>();
  static count = 0;
  static walls = new Set<string>();
  readonly id = `p${Peer.count++}`;
  connectionState = 'new'; iceGatheringState = 'complete';
  localDescription: { sdp: string } | null = null; remoteDescription: { sdp: string } | null = null;
  onicecandidate = null; onconnectionstatechange: (() => void) | null = null;
  readonly wires: Wire[] = [];
  cut = false;
  constructor(readonly owner: string) { super(); Peer.all.set(this.id, this); }
  createDataChannel() { const w = new Wire(this); this.wires.push(w); return w; }
  async createOffer() { return { type: 'offer', sdp: this.id }; }
  async createAnswer() { return { type: 'answer', sdp: this.id }; }
  async setLocalDescription(d: { sdp: string }) { this.localDescription = d; }
  async setRemoteDescription(d: { sdp: string; type: string }) { const o = Peer.all.get(d.sdp); if (!o) throw new Error('bad description'); this.remoteDescription = d; if (d.type === 'answer') setTimeout(() => this.join(o), 60); }
  async addIceCandidate() {}
  private join(o: Peer) {
    if (this.connectionState === 'closed' || o.connectionState === 'closed' || Peer.walls.has([this.owner, o.owner].sort().join())) return;
    for (const p of [this, o]) p.connectionState = 'connected';
    this.wires.forEach((w, i) => { const v = o.wires[i]; w.other = v; v.other = w; w.readyState = v.readyState = 'open'; });
    for (const p of [this, o]) for (const w of p.wires) w.onopen?.();
  }
  close() {
    if (this.connectionState === 'closed') return;
    this.connectionState = 'closed';
    for (const w of this.wires) { w.readyState = 'closed'; const o = w.other; if (o && o.readyState === 'open' && !this.cut) setTimeout(() => { o.readyState = 'closed'; o.onclose?.(); }, 40); }
  }
}

describe('a group', () => {
  let post: Post, key: CryptoKey, busy = 0;
  const rooms: Room[] = [];
  beforeEach(async () => {
    key = (await secrets('0123456789abcdef')).key;
    for (const n of ['encrypt', 'decrypt'] as const) {
      const real = crypto.subtle[n].bind(crypto.subtle);
      vi.spyOn(crypto.subtle, n).mockImplementation(async (...a) => { busy++; try { return await real(...a); } finally { busy--; } });
    }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
    post = new Post(); Peer.walls.clear(); Peer.all.clear();
  });
  afterEach(async () => { for (const r of rooms.splice(0)) r.leave(); await wait(500); vi.useRealTimers(); vi.restoreAllMocks(); });

  function member(name: string, id = newId()) {
    const log: string[] = [], got: { from: string; text?: string; bytes?: number[] }[] = [];
    const on: RoomEvents = { join: (i) => log.push(`+${i}`), leave: (i, said) => log.push(`${said ? '-' : '?'}${i}`), fast: (from, d) => got.push({ from, bytes: [...new Uint8Array(d.buffer, d.byteOffset, d.byteLength)] }), sure: (from, text) => got.push({ from, text }), full: () => log.push('full'), change: () => {} };
    const peers: Peer[] = [], end = new PostEnd(post), room = new Room(id, end, key, on, () => { const p = new Peer(name); peers.push(p); return p as unknown as RTCPeerConnection; });
    rooms.push(room);
    return { room, log, got, id, end, peers, name };
  }
  /** Deciphering takes real time, which the made-up clock does not know about: it waits. */
  const settle = async (seconds = 4) => { for (let i = 0; i < seconds * 10; i++) { await wait(100); do await new Promise((r) => setImmediate(r)); while (busy); } };

  it('finds each other, whoever comes first, once each', async () => {
    const a = member('a'); await settle(2);
    const b = member('b'); await settle(1);
    const c = member('c'); await settle(4);
    for (const m of [a, b, c]) { expect(m.room.here.sort()).toEqual([a, b, c].filter((o) => o !== m).map((o) => o.id).sort()); expect(m.log).toHaveLength(2); }
    a.room.sure('hello'); a.room.fast(new Uint8Array([17, 1, 2])); await settle(0.5);
    expect(b.got).toEqual([{ from: a.id, text: 'hello' }, { from: a.id, bytes: [17, 1, 2] }]);
    expect(c.got).toHaveLength(2);
    b.room.sure('only you', c.id); await settle(0.5);
    expect(a.got).toHaveLength(0); expect(c.got.at(-1)).toEqual({ from: b.id, text: 'only you' });
  });
  it('agrees on the time', async () => {
    const a = member('a'), b = member('b'); await settle(6);
    expect(Math.abs(a.room.ahead(b.id)!)).toBeLessThan(2);
    expect(a.room.rtt(b.id)).toBeCloseTo(60, 0);
  });
  it('knows at once who leaves, and finds who comes back', async () => {
    const a = member('a'), b = member('b'); await settle(4);
    b.room.leave(); await settle(1);
    expect(a.log).toEqual([`+${b.id}`, `-${b.id}`]);
    const again = member('b'); await settle(4);
    expect(a.room.here).toEqual([again.id]);
  });
  it('notices a dead line and mends it', async () => {
    const a = member('a'), b = member('b'); await settle(4);
    for (const p of [...a.peers, ...b.peers]) p.cut = true;
    await settle(6);
    expect(a.log[1]).toBe(`?${b.id}`);
    await settle(8);
    expect(a.room.here).toEqual([b.id]); expect(b.room.here).toEqual([a.id]);
  });
  it('says so when two cannot reach each other', async () => {
    Peer.walls.add('a,b');
    const a = member('a'), b = member('b'); await settle(22);
    expect(a.room.here).toEqual([]);
    expect(a.room.unreachable).toEqual([b.id]); expect(b.room.unreachable).toEqual([a.id]);
  });
  it('passes words on through a friend who reaches both', async () => {
    Peer.walls.add('a,b');
    const a = member('a'), b = member('b'), c = member('c'); await settle(24);
    expect(a.room.here.sort()).toEqual([b.id, c.id].sort());
    expect(a.room.passed(b.id)).toBe(true); expect(a.room.passed(c.id)).toBe(false); expect(a.room.unreachable).toEqual([]);
    a.room.sure('over the wall'); a.room.fast(new Uint8Array([17, 9])); await settle(1);
    expect(b.got).toEqual([{ from: a.id, text: 'over the wall' }, { from: a.id, bytes: [17, 9] }]);
    expect(c.got).toHaveLength(2);
    c.room.leave(); await settle(2);
    expect(a.room.here).toEqual([]);
  });
  it('is never larger than it can be', async () => {
    const all = Array.from({ length: MOST }, (_, i) => member(`m${i}`)); await settle(8);
    for (const m of all) expect(m.room.here).toHaveLength(MOST - 1);
    const late = member('late'); await settle(5);
    expect(late.room.here).toHaveLength(0);
    expect(late.log[0]).toBe('full');
  });
  it('ignores what was not written with its key, floods and giants', async () => {
    const a = member('a'), b = member('b'); await settle(4);
    const other = (await secrets('zzzzzzzzzzzzzzzz')).key;
    a.end.onText(await seal(other, JSON.stringify({ f: newId(), k: 'hi' })));
    for (const w of ['null', '[]', '{"f":"x","k":"hi"}', `{"f":"${newId()}","k":"call","s":5}`, `{"f":"${'0'.repeat(16)}","k":"call","s":"0123456789ab","d":"rubbish"}`]) a.end.onText(await seal(key, w));
    a.end.onText('x'.repeat(100000));
    await settle(2);
    expect(a.room.here).toEqual([b.id]);
    const w = b.peers.at(-1)!.wires;
    for (let i = 0; i < 2000; i++) w[0].send(new Uint8Array([17, i & 255]));
    w[1].send('m' + 'x'.repeat(200000)); w[0].send(new Uint8Array(5000)); w[0].send(new Uint8Array(0));
    await settle(0.3);
    expect(a.got.length).toBeLessThan(500);
    await settle(2);
    expect(a.room.here).toEqual([b.id]);
  });
});

// ------------------------------------------------------------------------ the relays

describe('first contact over relays', () => {
  it('writes notes that every relay accepts', async () => {
    const { topic } = await secrets('0123456789abcdef'), n = await note(topic, 'abc', schnorr.keygen()), un = (h: string) => Uint8Array.from(h.match(/../g)!, (x) => parseInt(x, 16));
    expect(n.kind).toBeGreaterThanOrEqual(20000); expect(n.kind).toBeLessThan(30000);
    expect(n.tags).toEqual([['x', topic]]);
    const id = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([0, n.pubkey, n.created_at, n.kind, n.tags, n.content]))));
    expect(un(n.id)).toEqual(id);
    expect(n.sig).toHaveLength(128);
    expect(await schnorr.verifyAsync(un(n.sig), id, un(n.pubkey))).toBe(true);
  });

  /** A relay as the protocol describes it (NIP-01), and some that behave worse. */
  class FakeSocket {
    static relays = new Map<string, 'good' | 'silent' | 'refuses' | 'away'>();
    static subs: { s: FakeSocket; id: string; f: { kinds: number[]; '#x': string[] } }[] = [];
    static opened: string[] = [];
    readyState = 0;
    onopen: (() => void) | null = null; onclose: (() => void) | null = null; onerror: (() => void) | null = null; onmessage: ((e: { data: string }) => void) | null = null;
    constructor(readonly url: string) {
      FakeSocket.opened.push(url);
      const how = FakeSocket.relays.get(url) ?? 'good';
      setTimeout(() => { if (this.readyState) return; if (how === 'away') { this.readyState = 3; this.onclose?.(); } else { this.readyState = 1; this.onopen?.(); } }, 20);
    }
    say(m: unknown) { setTimeout(() => this.onmessage?.({ data: JSON.stringify(m) }), 10); }
    send(t: string) {
      const m = JSON.parse(t) as [string, never, never], how = FakeSocket.relays.get(this.url) ?? 'good';
      if (how === 'silent') return;
      if (m[0] === 'REQ') {
        this.say(['AUTH', 'would-be-nice']);
        if (how === 'refuses') { this.say(['CLOSED', m[1], 'auth-required: no']); return; }
        FakeSocket.subs.push({ s: this, id: m[1], f: m[2] }); this.say(['EOSE', m[1]]);
      } else if (m[0] === 'EVENT') {
        const n = m[1] as Note;
        this.say(['OK', n.id, true, '']);
        for (const q of FakeSocket.subs) if (q.s.url === this.url && q.s.readyState === 1 && q.f.kinds.includes(n.kind) && q.f['#x'].includes(n.tags[0][1])) q.s.say(['EVENT', q.id, n]);
      }
    }
    close() { this.readyState = 3; }
  }
  const urls = ['wss://a', 'wss://b', 'wss://c', 'wss://d', 'wss://e', 'wss://f', 'wss://g'];

  it('keeps five relays, leaves out those that do not work, and carries words both ways', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.relays = new Map([['wss://a', 'away'], ['wss://c', 'refuses']]);
    const topic = 'ab'.repeat(16), one = new NostrSignal(topic, urls), two = new NostrSignal(topic, urls), other = new NostrSignal('cd'.repeat(16), urls), heard: string[] = [], wrong: string[] = [];
    two.onText = (t) => heard.push(t); other.onText = (t) => wrong.push(t);
    await new Promise((r) => setTimeout(r, 200));
    expect(one.open).toBe(5); expect(two.open).toBe(5); expect(one.dead).toBe(false);
    one.send('cipher');
    await new Promise((r) => setTimeout(r, 200));
    expect(heard).toEqual(Array(5).fill('cipher'));
    expect(wrong).toEqual([]);
    for (const s of [one, two, other]) s.close();
    vi.unstubAllGlobals();
  });
  it('says when no relay answers, and tries again', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.relays = new Map(urls.map((u) => [u, 'away' as const]));
    const s = new NostrSignal('ef'.repeat(16), urls);
    await new Promise((r) => setTimeout(r, 200));
    expect(s.open).toBe(0); expect(s.dead).toBe(true);
    FakeSocket.relays.clear();
    s.wake();
    await new Promise((r) => setTimeout(r, 200));
    expect(s.open).toBe(5); expect(s.dead).toBe(false);
    s.close();
    vi.unstubAllGlobals();
  });
  it('uses a kind that is not stored', () => { for (let i = 0; i < 50; i++) { const k = kindOf(newId() + newId()); expect(k >= 20000 && k < 30000).toBe(true); } });
});
