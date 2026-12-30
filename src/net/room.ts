/**
 * Everybody in a group connected with everybody else, browser to browser. Two channels lead to each friend: a fast one that
 * may lose things, for where the gliders are, and a sure one for all that must arrive. Where two cannot reach each other
 * directly, a friend who reaches both passes their words on.
 */
import { open as unseal, seal } from './code';
import type { Signal } from './signal';

export const MOST = 8;
/** These only tell a browser its own address on the internet. Nothing of the game goes through them. */
const ICE: RTCConfiguration = { iceServers: [{ urls: ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] }] };
/** Seconds: for a connection to come about, of silence until one counts as lost, and until somebody unreachable is forgotten. */
const PATIENCE = 14, SILENCE = 5, FORGET = 75;
/** Largest message on the sure channel, characters, and how many of each kind one friend may send a second. */
const LONGEST = 24000, MANY = 240;

/** First byte of everything on the fast channel. */
export const enum Kind { Ping = 1, Pong = 2, Pass = 3, Passed = 4, State = 17 }

export interface RoomEvents {
  join(id: string): void;
  /** Gone, or lost for now: after some seconds he may join again. */
  leave(id: string, said: boolean): void;
  fast(id: string, data: DataView): void;
  sure(id: string, text: string): void;
  /** The group is as large as it can be. */
  full(): void;
  /** Relays, connections or troubles are others than before. */
  change(): void;
}

interface Word {
  f: string;
  t?: string;
  k: 'hi' | 'call' | 'take' | 'ice' | 'full' | 'gone';
  s?: string;
  d?: unknown;
}

const ms = () => performance.now();
const hex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
export const newId = () => hex(8);
const isId = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{16}$/.test(x);

class Link {
  readonly pc: RTCPeerConnection;
  readonly fast: RTCDataChannel;
  readonly sure: RTCDataChannel;
  readonly since = ms();
  heard = ms();
  open = false;
  /** His description is there, so that addresses can be added; those that came earlier wait. */
  settled = false;
  readonly early: RTCIceCandidateInit[] = [];
  readonly late: RTCIceCandidateInit[] = [];
  sent = false;
  batch: ReturnType<typeof setTimeout> | undefined;
  /** Round trips, ms, and what his clock was ahead of ours. */
  readonly pings: { rtt: number; ahead: number }[] = [];
  /** Messages in this second. */
  count = 0;

  constructor(readonly session: string, make: () => RTCPeerConnection) {
    this.pc = make();
    this.fast = this.pc.createDataChannel('fast', { negotiated: true, id: 1, ordered: false, maxRetransmits: 0 });
    this.sure = this.pc.createDataChannel('sure', { negotiated: true, id: 2 });
    this.fast.binaryType = 'arraybuffer';
  }

  close() {
    this.open = false;
    clearTimeout(this.batch);
    const { pc, fast, sure } = this;
    pc.onicecandidate = pc.onconnectionstatechange = fast.onopen = sure.onopen = fast.onmessage = sure.onmessage = sure.onclose = null;
    pc.close();
  }
}

interface Member {
  id: string;
  link: Link | null;
  /** When he was last heard of, and the next try to reach him, ms. */
  seen: number;
  next: number;
  tries: number;
  /** A direct connection has failed. */
  blocked: boolean;
  /** When he last had something to say over the relays: whoever does so is there. */
  spoke: number;
  /** Whom he reaches himself. */
  links: Set<string>;
  here: boolean;
  via: string | null;
}

export class Room {
  private readonly members = new Map<string, Member>();
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly recent = new Set<string>();
  /** Addresses that were quicker than the call they belong to. */
  private readonly early = new Map<string, RTCIceCandidateInit[]>();
  private nextHi = 0;
  private hellos = 0;
  private second = 0;
  private closed = false;

  constructor(readonly me: string, private readonly signal: Signal, private readonly key: CryptoKey, private readonly on: RoomEvents, private readonly make: () => RTCPeerConnection = () => new RTCPeerConnection(ICE)) {
    signal.onText = (t) => void this.hear(t);
    signal.onChange = () => { if (signal.open && this.hellos < 3) this.nextHi = 0; this.tick(); on.change(); };
    this.timer = setInterval(() => this.tick(), 400);
  }

  /** Everybody who can be talked to. */
  get here() {
    return [...this.members.values()].filter((m) => m.here).map((m) => m.id);
  }
  /** Those who are in the group but cannot be reached, whichever way. */
  get unreachable() {
    return [...this.members.values()].filter((m) => m.blocked && !m.here && m.spoke && ms() - m.spoke < 45000).map((m) => m.id);
  }
  get relays() {
    return this.signal.open;
  }
  get deaf() {
    return this.signal.dead;
  }

  /** Milliseconds a friend's clock is ahead of this one, from the quickest of the last round trips; null until known. */
  ahead(id: string): number | null {
    const m = this.members.get(id), p = m?.link?.pings;
    if (p?.length) return p.reduce((a, b) => (b.rtt < a.rtt ? b : a)).ahead;
    return null;
  }
  rtt(id: string): number | null {
    const p = this.members.get(id)?.link?.pings;
    return p?.length ? Math.min(...p.map((x) => x.rtt)) : null;
  }
  /** Is somebody else passing on what we say to him? */
  passed(id: string) {
    return !!this.members.get(id)?.via;
  }

  // ------------------------------------------------------------------ talking

  /** Where I am. Lost pieces do not matter, and a slow line gets fewer of them instead of old ones. */
  fast(data: Uint8Array<ArrayBuffer>, to?: string) {
    for (const m of this.members.values()) {
      if (!m.here || (to && m.id !== to)) continue;
      const l = m.link?.open ? m.link : null, over = l ?? (m.via ? this.members.get(m.via)?.link : null);
      if (!over?.open || over.fast.bufferedAmount > 6000) continue;
      this.put(over, l ? data : wrap(Kind.Pass, m.id, data));
    }
  }

  sure(text: string, to?: string) {
    for (const m of this.members.values()) {
      if (!m.here || (to && m.id !== to)) continue;
      const l = m.link?.open ? m.link : null, over = l ?? (m.via ? this.members.get(m.via)?.link : null);
      if (over?.open) this.write(over, l ? `m${text}` : `p${m.id}${text}`);
    }
  }

  private put(l: Link, data: Uint8Array<ArrayBuffer>) {
    try { l.fast.send(data); } catch { /* closing */ }
  }
  private write(l: Link, text: string) {
    try { l.sure.send(text); } catch { /* closing */ }
  }

  private say(w: Omit<Word, 'f'>) {
    if (!this.signal.open) return;
    void seal(this.key, JSON.stringify({ f: this.me, ...w })).then((t) => { if (!this.closed || w.k === 'gone') this.signal.send(t); });
  }

  // ------------------------------------------------------------------ first contact

  private async hear(sealed: string) {
    // the same words come over several relays
    const mark = sealed.slice(0, 22);
    if (this.closed || sealed.length > 40000 || this.recent.has(mark)) return;
    this.recent.add(mark);
    if (this.recent.size > 600) for (const x of this.recent) { this.recent.delete(x); if (this.recent.size < 400) break; }
    const plain = await unseal(this.key, sealed);
    if (plain === null || this.closed) return;
    let w: Word;
    try { w = JSON.parse(plain) as Word; } catch { return; }
    if (!w || !isId(w.f) || w.f === this.me || (w.t !== undefined && w.t !== this.me)) return;
    if (w.k === 'full') { if (!this.here.length) this.on.full(); return; }
    if (w.k === 'gone') { const m = this.members.get(w.f); if (m && !m.link?.open) this.forget(m, true); return; }
    const m = this.meet(w.f);
    if (!m) { if (w.k === 'hi') this.say({ k: 'full', t: w.f }); return; }
    m.spoke = ms();
    if (w.k === 'hi') {
      if (m.link && (m.link.open || ms() - m.link.since < PATIENCE * 1000)) return;
      if (this.me < m.id) void this.call(m);
      else if (w.t === undefined || m.next < ms()) { m.next = ms() + 2500; this.say({ k: 'hi', t: m.id }); }
    } else if (w.k === 'call' && typeof w.s === 'string' && typeof w.d === 'string' && m.id < this.me) void this.answer(m, w.s, w.d);
    else if (w.k === 'ice' && m.link?.session !== w.s) {
      if (typeof w.s === 'string' && Array.isArray(w.d) && this.early.size < 20) this.early.set(w.s, [...(this.early.get(w.s) ?? []), ...(w.d as RTCIceCandidateInit[])].slice(0, 20));
    } else if (m.link && m.link.session === w.s) {
      if (w.k === 'take' && typeof w.d === 'string' && !m.link.settled) void this.settle(m, m.link, 'answer', w.d);
      else if (w.k === 'ice' && Array.isArray(w.d)) for (const c of (w.d as RTCIceCandidateInit[]).slice(0, 20)) this.address(m.link, c);
    }
  }

  private meet(id: string): Member | null {
    let m = this.members.get(id);
    if (!m) {
      if (this.members.size >= MOST - 1) return null;
      this.members.set(id, (m = { id, link: null, seen: 0, next: 0, tries: 0, blocked: false, spoke: 0, links: new Set(), here: false, via: null }));
    }
    m.seen = ms();
    return m;
  }

  private begin(m: Member, session: string): Link {
    m.link?.close();
    const l = (m.link = new Link(session, this.make));
    l.early.push(...(this.early.get(session) ?? []));
    this.early.clear();
    l.pc.onicecandidate = (e) => {
      // the first ones travel with the description, later ones by themselves
      if (!e.candidate || !l.sent) return;
      l.late.push(e.candidate.toJSON());
      l.batch ??= setTimeout(() => { l.batch = undefined; this.say({ k: 'ice', t: m.id, s: session, d: l.late.splice(0) }); }, 250);
    };
    l.pc.onconnectionstatechange = () => { if (l === m.link && (l.pc.connectionState === 'failed' || l.pc.connectionState === 'closed')) { if (l.open) this.lose(m); else this.fail(m); } };
    const ready = () => {
      if (l !== m.link || l.open || l.fast.readyState !== 'open' || l.sure.readyState !== 'open') return;
      l.open = true;
      l.heard = m.seen = ms();
      m.tries = 0;
      m.blocked = false;
      this.write(l, `l${this.direct().join(' ')}`);
      this.ping(l);
      this.routes();
      this.tell();
      this.on.change();
    };
    l.fast.onopen = l.sure.onopen = ready;
    l.sure.onclose = () => { if (l === m.link && l.open) this.lose(m); };
    l.fast.onmessage = (e) => this.gotFast(m, l, e.data);
    l.sure.onmessage = (e) => this.gotSure(m, l, e.data);
    return l;
  }

  private async call(m: Member) {
    if (m.link && !m.link.open && ms() - m.link.since < PATIENCE * 1000) return;
    const l = this.begin(m, hex(6));
    try {
      await l.pc.setLocalDescription(await l.pc.createOffer());
      await gathered(l.pc);
      if (l !== m.link) return;
      l.sent = true;
      this.say({ k: 'call', t: m.id, s: l.session, d: l.pc.localDescription!.sdp });
    } catch { if (l === m.link) this.fail(m); }
  }

  private async answer(m: Member, session: string, sdp: string) {
    if (m.link?.session === session || !/^[0-9a-f]{12}$/.test(session)) return;
    const l = this.begin(m, session);
    this.routes(); // an older connection has just been given up for this one
    try {
      await this.settle(m, l, 'offer', sdp);
      await l.pc.setLocalDescription(await l.pc.createAnswer());
      await gathered(l.pc);
      if (l !== m.link) return;
      l.sent = true;
      this.say({ k: 'take', t: m.id, s: session, d: l.pc.localDescription!.sdp });
    } catch { if (l === m.link) this.fail(m); }
  }

  private async settle(m: Member, l: Link, type: 'offer' | 'answer', sdp: string) {
    l.settled = true;
    try { await l.pc.setRemoteDescription({ type, sdp }); } catch (e) { if (type === 'offer') throw e; if (l === m.link) this.fail(m); return; }
    for (const c of l.early.splice(0)) this.address(l, c, true);
  }

  private address(l: Link, c: RTCIceCandidateInit, now = false) {
    if (!c || typeof c.candidate !== 'string' || c.candidate.length > 600) return;
    if (!now && (!l.settled || !l.pc.remoteDescription)) l.early.push(c);
    else l.pc.addIceCandidate({ candidate: c.candidate, sdpMid: c.sdpMid ?? '0', sdpMLineIndex: c.sdpMLineIndex ?? 0 }).catch(() => { /* one of many */ });
  }

  // ------------------------------------------------------------------ losing and finding again

  private fail(m: Member) {
    m.link?.close();
    m.link = null;
    m.tries++;
    m.blocked = true;
    m.next = ms() + Math.min(30, 2 ** m.tries) * 1000;
    this.routes();
    this.on.change();
  }

  private lose(m: Member) {
    m.link?.close();
    m.link = null;
    m.links.clear();
    m.spoke = 0;
    m.next = ms() + 300;
    m.seen = ms();
    this.routes();
    this.tell();
    this.on.change();
  }

  private forget(m: Member, said: boolean) {
    m.link?.close();
    m.link = null;
    this.members.delete(m.id);
    if (m.here) { m.here = false; this.on.leave(m.id, said); }
    this.routes();
    this.on.change();
  }

  private direct() {
    return [...this.members.values()].filter((m) => m.link?.open).map((m) => m.id);
  }

  /** Everybody learns whom I reach, for those who cannot reach each other. */
  private tell() {
    const t = `l${this.direct().join(' ')}`;
    for (const m of this.members.values()) if (m.link?.open) this.write(m.link, t);
  }

  /** Who can be talked to now, directly or through a friend? */
  private routes() {
    for (const m of [...this.members.values()]) {
      const direct = !!m.link?.open;
      m.via = null;
      if (!direct && m.blocked) for (const o of this.members.values()) if (o !== m && o.link?.open && o.links.has(m.id)) { m.via = o.id; break; }
      const here = direct || !!m.via;
      if (here === m.here) continue;
      m.here = here;
      if (here) this.on.join(m.id); else this.on.leave(m.id, false);
    }
  }

  private ticked = ms();
  private tick() {
    if (this.closed) return;
    const t = ms();
    // after sleep nobody has been heard for long: a moment to find out who is still there
    if (t - this.ticked > 2500) for (const m of this.members.values()) if (m.link) m.link.heard = Math.max(m.link.heard, t - SILENCE * 1000 + 1500);
    this.ticked = t;
    if (t - this.second > 1000) {
      this.second = t;
      for (const m of this.members.values()) if (m.link) { m.link.count = 0; if (m.link.open) this.ping(m.link); }
    }
    for (const m of [...this.members.values()]) {
      const l = m.link;
      if (l?.open) { m.seen = l.heard; if (t - l.heard > SILENCE * 1000) this.lose(m); }
      else if (l) { if (t - l.since > PATIENCE * 1000) this.fail(m); }
      else if (t - m.seen > FORGET * 1000 && !m.via) this.forget(m, false);
      else if (t > m.next && this.signal.open) {
        m.next = t + Math.min(30, 3 * 2 ** m.tries) * 1000;
        if (this.me < m.id) void this.call(m); else { m.tries = Math.min(4, m.tries + 1); this.say({ k: 'hi', t: m.id }); }
      }
    }
    if (t > this.nextHi && this.signal.open) {
      this.nextHi = t + ([1200, 3000, 6000, 10000][this.hellos++] ?? 25000);
      this.say({ k: 'hi' });
    }
  }

  private ping(l: Link) {
    const b = new DataView(new ArrayBuffer(9));
    b.setUint8(0, Kind.Ping); b.setFloat64(1, ms());
    this.put(l, new Uint8Array(b.buffer));
  }

  // ------------------------------------------------------------------ what friends say

  private gotFast(m: Member, l: Link, d: unknown) {
    if (l !== m.link || !(d instanceof ArrayBuffer) || d.byteLength < 1 || d.byteLength > 200 || ++l.count > MANY) return;
    l.heard = ms();
    const v = new DataView(d), k = v.getUint8(0);
    if (k === Kind.Ping && d.byteLength === 9) {
      const b = new DataView(new ArrayBuffer(17));
      b.setUint8(0, Kind.Pong); b.setFloat64(1, v.getFloat64(1)); b.setFloat64(9, ms());
      this.put(l, new Uint8Array(b.buffer));
    } else if (k === Kind.Pong && d.byteLength === 17) {
      const rtt = ms() - v.getFloat64(1), at = v.getFloat64(9);
      if (!(rtt >= 0 && rtt < 5000) || !Number.isFinite(at)) return;
      l.pings.push({ rtt, ahead: at + rtt / 2 - ms() });
      if (l.pings.length > 12) l.pings.shift();
    } else if (k === Kind.Pass && d.byteLength > 9) {
      const to = this.members.get(idAt(v));
      if (to?.link?.open && to.link.fast.bufferedAmount < 6000) this.put(to.link, wrap(Kind.Passed, m.id, new Uint8Array(d, 9)));
    } else if (k === Kind.Passed && d.byteLength > 9) {
      const from = idAt(v);
      if (this.members.get(from)?.via) this.on.fast(from, new DataView(d, 9));
    } else this.on.fast(m.id, v);
  }

  private gotSure(m: Member, l: Link, d: unknown) {
    if (l !== m.link || typeof d !== 'string' || d.length > LONGEST || ++l.count > MANY) return;
    l.heard = ms();
    const k = d[0];
    if (k === 'm') this.on.sure(m.id, d.slice(1));
    else if (k === 'b') this.forget(m, true);
    else if (k === 'l') {
      m.links = new Set(d.slice(1).split(' ').filter((x) => isId(x) && x !== this.me).slice(0, MOST));
      for (const id of m.links) if (!this.members.has(id)) this.meet(id); // heard of him here first
      for (const id of m.links) { const o = this.members.get(id); if (o) o.seen = ms(); }
      this.routes();
    } else if (k === 'p' || k === 'q') {
      const id = d.slice(1, 17), o = isId(id) ? this.members.get(id) : undefined;
      if (k === 'p') { if (o?.link?.open) this.write(o.link, `q${m.id}${d.slice(17)}`); } else if (o?.via) this.on.sure(id, d.slice(17));
    }
  }

  // ------------------------------------------------------------------ end

  /** After sleep or on another network: whoever does not answer at once is called again. */
  wake() {
    this.signal.wake();
    this.nextHi = 0;
    this.hellos = 0;
    for (const m of this.members.values()) { m.next = 0; m.tries = 0; }
    this.tick();
  }

  leave() {
    if (this.closed) return;
    this.say({ k: 'gone' });
    this.closed = true;
    clearInterval(this.timer);
    for (const m of this.members.values()) if (m.link?.open) this.write(m.link, 'b');
    const links = [...this.members.values()].flatMap((m) => (m.link ? [m.link] : []));
    this.members.clear();
    setTimeout(() => { for (const l of links) l.close(); this.signal.close(); }, 250);
  }
}

/** Most addresses are known within a moment; the rest is sent after them. */
function gathered(pc: RTCPeerConnection): Promise<void> {
  if (pc.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((done) => {
    const end = () => { clearTimeout(t); pc.removeEventListener('icegatheringstatechange', look); done(); };
    const look = () => { if (pc.iceGatheringState === 'complete') end(); };
    const t = setTimeout(end, 900);
    pc.addEventListener('icegatheringstatechange', look);
  });
}

function wrap(kind: Kind, id: string, data: Uint8Array): Uint8Array<ArrayBuffer> {
  const b = new Uint8Array(9 + data.length);
  b[0] = kind;
  for (let i = 0; i < 8; i++) b[1 + i] = parseInt(id.slice(i * 2, i * 2 + 2), 16);
  b.set(data, 9);
  return b;
}
const idAt = (v: DataView) => { let s = ''; for (let i = 0; i < 8; i++) s += v.getUint8(1 + i).toString(16).padStart(2, '0'); return s; };
