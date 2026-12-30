/** Connections made of paper: what a browser has for talking to others, without a network. For tests only. */
import type { Signal } from '../src/net/signal';

/** A street with one pigeon post: everybody hears everything. */
export class Post {
  ends = new Set<PostEnd>();
  heard: string[] = [];
  copies = 3;
}
export class PostEnd implements Signal {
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
export class Peer extends EventTarget {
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
