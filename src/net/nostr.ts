/**
 * First contact over public Nostr relays: small servers that pass signed notes on to whoever asks for them.
 * The notes here are of a kind that relays do not store. They see a random topic, a key made for this visit
 * and cipher text, and are not needed any more once two browsers are connected.
 */
import { schnorr } from '@noble/secp256k1';
import type { Signal } from './signal';

/**
 * In this order, the same for everybody, so that friends meet on the same ones. Run by different people, open to notes of
 * unknown writers and to short-lived kinds; the choice follows the list the Trystero project keeps for the same purpose.
 */
export const RELAYS = [
  'wss://relay.primal.net', 'wss://relay.snort.social', 'wss://nostr-pub.wellorder.net', 'wss://relay.ditto.pub', 'wss://nostr.data.haus', 'wss://relay.nostr.net',
  'wss://yabu.me', 'wss://nostr.sathoarder.com', 'wss://soloco.nl', 'wss://nostr.hifish.org', 'wss://bucket.coracle.social', 'wss://nostr.azzamo.net',
];
/** Relays in use at a time, seconds one may take to answer, and seconds until it gets another chance. */
const WANT = 5, PATIENCE = 6, REST = 25;

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const now = () => Math.floor(Date.now() / 1000);

/** Between 20000 and 29999 are the kinds that relays pass on without keeping them. */
export const kindOf = (topic: string) => 20000 + (parseInt(topic.slice(0, 8), 16) % 10000);

export interface Note {
  id: string;
  pubkey: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig: string;
}

export async function note(topic: string, content: string, k: { secretKey: Uint8Array; publicKey: Uint8Array }): Promise<Note> {
  const e = { pubkey: hex(k.publicKey), created_at: now(), kind: kindOf(topic), tags: [['x', topic]], content };
  const id = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([0, e.pubkey, e.created_at, e.kind, e.tags, e.content]))));
  return { ...e, id: hex(id), sig: hex(await schnorr.signAsync(id, k.secretKey)) };
}

interface Line {
  url: string;
  ws: WebSocket;
  /** It has taken the subscription. */
  up: boolean;
  timer: ReturnType<typeof setTimeout>;
}

export class NostrSignal implements Signal {
  onText: (text: string) => void = () => {};
  onChange = () => {};
  private readonly keys = schnorr.keygen();
  private readonly sub = hex(crypto.getRandomValues(new Uint8Array(8)));
  private readonly lines = new Map<string, Line>();
  /** When a relay may be tried again, ms. */
  private readonly rest = new Map<string, number>();
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly topic: string, private readonly relays: readonly string[] = RELAYS) {
    this.fill();
  }

  get open() {
    let n = 0;
    for (const l of this.lines.values()) if (l.up) n++;
    return n;
  }
  get dead() {
    return !this.open && this.relays.every((u) => (this.rest.get(u) ?? 0) > 0);
  }

  /** Keeps as many relays as wanted, taking the first ones that are not resting. */
  private fill() {
    clearTimeout(this.timer);
    if (this.closed) return;
    const t = performance.now();
    for (const u of this.relays) if (this.lines.size < WANT && !this.lines.has(u) && (this.rest.get(u) ?? 0) <= t) this.connect(u);
    if (this.lines.size < WANT) this.timer = setTimeout(() => this.fill(), 3000);
  }

  private connect(url: string) {
    let ws: WebSocket;
    try { ws = new WebSocket(url); } catch { this.rest.set(url, Infinity); return; }
    const l: Line = { url, ws, up: false, timer: setTimeout(() => this.drop(l), PATIENCE * 1000) };
    this.lines.set(url, l);
    // notes of the last minute only: clocks of phones differ a little
    ws.onopen = () => ws.send(JSON.stringify(['REQ', this.sub, { kinds: [kindOf(this.topic)], '#x': [this.topic], since: now() - 60 }]));
    ws.onclose = ws.onerror = () => this.drop(l);
    ws.onmessage = (e) => this.hear(l, e.data);
  }

  private hear(l: Line, data: unknown) {
    if (typeof data !== 'string' || data.length > 60000) return;
    let m: unknown;
    try { m = JSON.parse(data); } catch { return; }
    if (!Array.isArray(m)) return;
    if (m[0] === 'EVENT') {
      const n = m[2] as Partial<Note> | null;
      // whether it is genuine shows when it is opened: only the group has the key
      if (m[1] === this.sub && n && typeof n === 'object' && typeof n.content === 'string') this.onText(n.content);
    } else if (m[0] === 'EOSE' && !l.up) {
      l.up = true;
      clearTimeout(l.timer);
      this.rest.delete(l.url);
      this.onChange();
    } else if (m[0] === 'CLOSED' || (m[0] === 'OK' && m[2] === false && /^(blocked|restricted|auth-required|pow|rate-limited)/.test(String(m[3])))) this.drop(l);
  }

  private drop(l: Line) {
    if (this.lines.get(l.url) !== l) return;
    clearTimeout(l.timer);
    this.lines.delete(l.url);
    this.rest.set(l.url, performance.now() + REST * 1000);
    l.ws.onopen = l.ws.onclose = l.ws.onerror = l.ws.onmessage = null;
    try { l.ws.close(); } catch { /* was never open */ }
    this.onChange();
    this.fill();
  }

  send(text: string) {
    void note(this.topic, text, this.keys).then((n) => {
      const t = JSON.stringify(['EVENT', n]);
      for (const l of this.lines.values()) if (l.up && l.ws.readyState === 1) l.ws.send(t);
    });
  }

  wake() {
    this.rest.clear();
    for (const l of [...this.lines.values()]) if (l.ws.readyState > 1) this.drop(l);
    this.rest.clear();
    this.fill();
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    for (const l of this.lines.values()) { clearTimeout(l.timer); l.ws.onopen = l.ws.onclose = l.ws.onerror = l.ws.onmessage = null; l.ws.close(); }
    this.lines.clear();
  }
}
