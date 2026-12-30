/** All sound is synthesised: wind, vario, cloth, footsteps, bells, birds and water. What there is to hear comes from ears.ts. */
import { TAU, clamp, clamp01, damp, lerp, noise3, smoothstep } from '../core/math';
import type { SoundScene, Source } from './ears';
import { CHURCH, COWBELL, TRYCHEL, applause, bell, cloth, flaps, pink, step } from './samples';
import { Vario, note } from './vario';

/** A value in the graph that glides. The audio thread hears of it only when it really changes. */
class Knob {
  private was = NaN;
  constructor(private readonly p: AudioParam) {}
  to(v: number, now: number, tc = 0.08) {
    if (Math.abs(v - this.was) <= 0.012 * Math.max(Math.abs(v), Math.abs(this.was)) + 1e-6) return;
    this.was = v;
    this.p.setTargetAtTime(v, now, tc);
  }
}

/** Endless noise through a filter to a place between left and right. Once it has faded out it is unplugged and costs nothing. */
class Layer {
  private readonly out: StereoPannerNode;
  private readonly tone: Knob;
  private readonly gain: Knob;
  private readonly pan: Knob;
  private silent = 9;
  private plugged = false;
  constructor(c: BaseAudioContext, from: AudioNode, private readonly to: AudioNode, type: BiquadFilterType, f: number, q: number) {
    const flt = c.createBiquadFilter(), g = c.createGain();
    this.out = c.createStereoPanner();
    flt.type = type; flt.frequency.value = f; flt.Q.value = q;
    g.gain.value = 0;
    // noise does not show it when these move in small steps, and the audio thread is spared a sine per sample
    for (const p of [flt.frequency, flt.Q, flt.detune, flt.gain, this.out.pan]) if ('automationRate' in p) p.automationRate = 'k-rate';
    from.connect(flt).connect(g).connect(this.out);
    this.tone = new Knob(flt.frequency); this.gain = new Knob(g.gain); this.pan = new Knob(this.out.pan);
  }
  set(dt: number, now: number, gain: number, f: number, pan = 0, tc = 0.08) {
    if (gain < 1e-4) gain = 0;
    this.silent = gain ? 0 : this.silent + dt;
    if (gain && !this.plugged) { this.plugged = true; this.out.connect(this.to); }
    else if (this.plugged && this.silent > 9 * tc) { this.plugged = false; this.out.disconnect(); }
    if (!this.plugged) return;
    this.gain.to(gain, now, tc);
    this.tone.to(f, now, tc);
    this.pan.to(clamp(pan, -1, 1), now, Math.max(tc, 0.15));
  }
}

interface Songbird { kind: number; bearing: number; far: number; next: number; left: number }
interface Ringing { at: number; every: number; left: number; pitch: number }

export type SoundEvent = 'touchdown' | 'crash' | 'branches' | 'water' | 'collapse' | 'reopen' | 'goal' | 'medal' | 'summit' | 'trick' | 'missed' | 'call' | { ring: number };

/** At the usual volume setting. */
const LOUD = 1.4;
/** Samples per second of what is computed here; the browser converts. Nothing in it needs more, and it is ready sooner. */
const RATE = 32000;

export class Sound {
  private ctx: AudioContext | null = null;
  private master!: Knob;
  /** Short sounds; replaced when a flight is dropped. */
  private shots!: GainNode;
  private world!: GainNode;
  private varioOut!: Knob;
  private beeper!: AudioParam;
  private buzzer!: Knob;
  private pitch!: Knob;
  private clothRate: Knob | null = null;
  private flapRate: Knob | null = null;
  private layers!: Record<'wind' | 'hiss' | 'lineL' | 'lineR' | 'cloth' | 'flapL' | 'flapR' | 'leaves' | 'surf' | 'wash' | 'falls' | 'road', Layer>;
  private tower: { in: GainNode; dull: Knob; gain: Knob; pan: Knob } | null = null;
  private readonly baked = new Map<string, AudioBuffer>();
  private readonly vario = new Vario();
  private t = 0;
  private wanted = false;
  private off = 0;
  private lag = 0;
  private clock = 0;
  private stuck = 0;
  /** Airspeed without the gusts. */
  private calm = 0;
  private last = 0;
  private ease = 0;
  private steps = 0;
  private foot = 0;
  private readonly cows = new Map<number, number>();
  private readonly birds: Songbird[] = [];
  private bells: Ringing[] = [];
  private nextChurch = 25;
  private wave = { at: 0, long: 8, big: 0.7 };
  volume = 0.8;
  varioOn = true;
  private hushed = false;

  get muted() {
    return this.hushed;
  }
  /** Mute stops the audio hardware too, which saves battery. */
  set muted(m: boolean) {
    this.hushed = m;
    if (m) this.fade(); else if (this.wanted) this.start();
  }

  /** Must be called from a tap or key press; browsers do not allow sound before that. */
  start() {
    this.wanted = true;
    if (this.hushed) return;
    clearTimeout(this.off);
    this.off = 0;
    if (!this.ctx) this.build();
    else this.wake();
  }

  /** After the page was away: goes on if it had sounded before. */
  again() {
    if (this.ctx) this.start();
  }

  /** Fades out, then stops. */
  suspend() {
    this.wanted = false;
    this.fade();
  }

  private fade() {
    const c = this.ctx;
    if (!c || this.off || c.state !== 'running') return;
    this.master.to(0, c.currentTime, 0.03);
    this.off = window.setTimeout(() => { this.off = 0; void c.suspend().catch(() => {}); }, 220);
  }

  /** iOS also has an 'interrupted' state, after a call for example. */
  private wake() {
    const c = this.ctx!;
    if ((c.state as string) !== 'running' && c.state !== 'closed') void c.resume().catch(() => {});
  }

  private build() {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    let c: AudioContext;
    // a little latency is not heard here, and spares phones crackling while they draw
    try { c = this.ctx = new AC({ latencyHint: 'balanced' }); } catch { return; }
    c.onstatechange = () => { if (this.wanted && !this.hushed && !document.hidden) this.wake(); };
    // ---- master: volume, nothing below what small loudspeakers can do, and a limiter for the rare moments when all comes together
    const master = c.createGain(), low = c.createBiquadFilter(), limit = c.createDynamicsCompressor(), trim = c.createGain();
    master.gain.value = 0;
    low.type = 'highpass'; low.frequency.value = 95; low.Q.value = 0.7;
    limit.threshold.value = -9; limit.knee.value = 6; limit.ratio.value = 20; limit.attack.value = 0.002; limit.release.value = 0.16;
    trim.gain.value = 0.6; // compressors in browsers make up for what they might take away
    master.connect(low).connect(limit).connect(trim).connect(c.destination);
    this.master = new Knob(master.gain);
    this.world = c.createGain();
    this.world.connect(master);
    this.shots = c.createGain();
    this.shots.connect(this.world);

    // ---- one noise for all that rushes: the same loop twice, at two speeds, so that neither side repeats what the other did
    const both = c.createChannelMerger(2), cross = c.createChannelMerger(2), loop = (key: string, make: () => Float32Array, at: number, rate = 1) => {
      const s = c.createBufferSource();
      s.buffer = this.sound(key, make); s.loop = true; s.playbackRate.value = rate;
      s.start(0, at);
      return s;
    };
    const rush = () => pink(RATE, 9);
    const left = loop('noise', rush, 0), right = loop('noise', rush, 4.3, 0.93);
    left.connect(both, 0, 0); right.connect(both, 0, 1);
    // sides exchanged: two bands of one and the same noise would cancel each other where they meet
    left.connect(cross, 0, 1); right.connect(cross, 0, 0);
    // the first tap should not have to wait for what is needed later
    const rub = c.createGain(), beat = c.createGain();
    setTimeout(() => { const s = loop('cloth', () => cloth(RATE), 0); s.connect(rub); this.clothRate = new Knob(s.playbackRate); }, 250);
    setTimeout(() => { const s = loop('flaps', () => flaps(RATE), 0); s.connect(beat); this.flapRate = new Knob(s.playbackRate); }, 500);
    const layer = (from: AudioNode, type: BiquadFilterType, f: number, q: number) => new Layer(c, from, this.world, type, f, q);
    this.layers = {
      wind: layer(both, 'bandpass', 500, 0.5), hiss: layer(cross, 'bandpass', 3200, 0.7), lineL: layer(right, 'bandpass', 1900, 11), lineR: layer(left, 'bandpass', 2050, 11),
      cloth: layer(rub, 'lowpass', 5000, 0.4), flapL: layer(beat, 'lowpass', 3000, 0.4), flapR: layer(beat, 'lowpass', 3000, 0.4),
      leaves: layer(cross, 'bandpass', 2300, 0.6), surf: layer(both, 'lowpass', 500, 0.3), wash: layer(cross, 'bandpass', 2600, 0.5), falls: layer(both, 'lowpass', 1200, 0.2), road: layer(both, 'bandpass', 800, 0.8),
    };

    // ---- the vario has one voice, as the real one has: beeps and the sink tone only open its gates
    const voice = c.createOscillator(), soft = c.createBiquadFilter(), beep = c.createGain(), buzz = c.createGain(), out = c.createGain(), k = [0, 1, 0.34, 0.26, 0.09, 0.07, 0.03];
    voice.setPeriodicWave(c.createPeriodicWave(new Float32Array(k.length), new Float32Array(k)));
    soft.type = 'lowpass'; soft.frequency.value = 4200; soft.Q.value = 0.5;
    beep.gain.value = buzz.gain.value = out.gain.value = 0;
    voice.connect(soft); soft.connect(beep).connect(out); soft.connect(buzz).connect(out); out.connect(master);
    voice.start();
    this.beeper = beep.gain; this.buzzer = new Knob(buzz.gain); this.pitch = new Knob(voice.frequency); this.varioOut = new Knob(out.gain);
  }

  private sound(key: string, make: () => Float32Array) {
    let b = this.baked.get(key);
    if (!b) this.baked.set(key, (b = this.buffer(make())));
    return b;
  }
  private buffer(...sides: Float32Array[]) {
    const b = this.ctx!.createBuffer(sides.length, sides[0].length, RATE);
    sides.forEach((d, i) => b.getChannelData(i).set(d));
    return b;
  }

  /** @param s null while there is nothing to hear */
  update(dt: number, s: SoundScene | null) {
    const c = this.ctx;
    if (!c || c.state !== 'running') return;
    if (this.off || !this.wanted) return;
    // sixty times a second is enough, on fast screens too
    this.lag += dt;
    if (this.lag < 0.0135) return;
    dt = this.lag;
    this.lag = 0;
    const now = c.currentTime;
    // Some phones claim to play while their clock stands still, after headphones were pulled out for example.
    this.stuck = now === this.clock ? this.stuck + dt : 0;
    this.clock = now;
    if (this.stuck > 1.5) { this.stuck = -3; void c.suspend().then(() => c.resume()).catch(() => {}); return; }
    // the ear judges loudness by ratios
    this.master.to(s ? (this.volume / 0.8) ** 1.8 * LOUD * s.presence : 0, now, s?.presence ? 0.3 / s.presence : 0.15);
    if (!s) return;
    this.t += dt;
    this.air(dt, now, s);
    this.instrument(dt, now, s);
    this.feet(s);
    this.place(dt, now, s);
  }

  /** The air at the ears, in the lines and in the cloth. */
  private air(dt: number, now: number, s: SoundScene) {
    const L = this.layers, t = this.t, own = s.near;
    // from one flight to the next, or to another moment of the film, the air changes over without a jolt
    if (Math.abs(s.airspeed - this.last) > 4) { this.ease = 1; this.calm = s.airspeed; }
    this.last = s.airspeed;
    this.ease = damp(this.ease, 0, 1.4, dt);
    this.calm = damp(this.calm, s.airspeed, 0.7, dt);
    const tc = 0.07 + 0.4 * this.ease;
    // turbulence at the head, and gusts a little larger than life
    const sway = (0.5 + 3.4 * Math.min(1.4, s.rough)) * (noise3(t * 2.3, 0.5, 3.5) + 0.5 * noise3(t * 6.1, 7.5, 1.5)) * clamp01(s.airspeed / 8);
    const v = Math.max(0, s.airspeed + 0.8 * clamp(s.airspeed - this.calm, -4, 5) + sway), x = v / 11;
    // twice the speed is about fifteen decibels; past trim it grows more slowly, as ears and loudspeakers do
    const law = (slow: number, fast: number) => x ** (x < 1 ? slow : fast);
    const pan = lerp(s.at, 0.6 * s.side + 0.14 * noise3(t * 0.6, 2.5, 8.5), own);
    L.wind.set(dt, now, 0.2 * law(2.4, 1.65) * own, 140 + 37 * v, pan, tc);
    L.hiss.set(dt, now, 0.06 * law(3.6, 2.3) * own, 2000 + 110 * v, pan * 1.2, tc);
    // lines a millimetre thick sing at two hundred times the airspeed
    const sing = 0.2 * smoothstep(8, 21, v) * law(2, 1.1) * own;
    L.lineL.set(dt, now, sing, 176 * v * (1 + 0.05 * noise3(t * 1.1, 4.5, 6.5) + 0.03 * s.side), lerp(s.at, -0.65, own), 0.1);
    L.lineR.set(dt, now, sing, 193 * v * (1 + 0.05 * noise3(t * 1.1, 9.5, 2.5) - 0.03 * s.side), lerp(s.at, 0.65, own), 0.1);
    // cloth: the wing coming up or down, lines and sail when it is slow, hands and harness
    const slow = s.flying ? 0.1 * smoothstep(11.5, 6.5, v) : 0, stir = Math.max(slow, 0.27 * s.rise, 0.14 * s.handling);
    L.cloth.set(dt, now, stir * own * (1 + 0.5 * noise3(t * 1.9, 5.5, 5.5)), 2200 + 5200 * clamp01(s.rise * 1.4), s.at, 0.06);
    this.clothRate?.to(0.85 + 0.3 * clamp01(s.rise), now);
    const beat = clamp01(v / 9) * own;
    L.flapL.set(dt, now, 1.2 * s.looseL * beat, 900 + 260 * v, lerp(s.at, -0.55, own), 0.05);
    L.flapR.set(dt, now, 1.2 * s.looseR * beat, 900 + 260 * v, lerp(s.at, 0.55, own), 0.05);
    this.flapRate?.to(clamp(0.45 + 0.055 * v, 0.6, 1.7), now, 0.15);
  }

  private instrument(dt: number, now: number, s: SoundScene) {
    const climb = this.varioOn ? s.vario : null;
    this.varioOut.to(climb === null ? 0 : 0.35 + 0.65 * s.near, now, 0.03);
    if (climb === null) return;
    this.pitch.to(note(climb), now, 0.035);
    this.buzzer.to(0.065 * this.vario.sink(climb, dt), now, 0.12);
    const b = this.vario.beep(climb, now, now + 0.15), p = this.beeper;
    if (!b) return;
    const g = 0.095 * b.loud, end = b.at + b.len;
    p.setValueAtTime(0, b.at);
    p.linearRampToValueAtTime(g, b.at + 0.014);
    p.setValueAtTime(g, end - 0.012);
    p.linearRampToValueAtTime(0, end + 0.018);
  }

  private feet(s: SoundScene) {
    if (s.steps === this.steps) return;
    this.steps = s.steps;
    if (s.flying || s.running < 0.5) return;
    this.foot = (this.foot + 1 + Math.floor(Math.random() * 3)) % 5;
    // running is louder than walking; a wing that carries makes the feet light
    const g = 0.95 * (0.3 + 0.7 * clamp01(s.running / 6)) * (1 - 0.7 * s.lift) * s.near;
    this.play(this.sound(`${s.surface}${this.foot}`, () => step(RATE, s.surface, this.foot)), g, s.at + (s.steps & 1 ? 0.14 : -0.14), 0.92 + 0.16 * Math.random());
  }

  /** The country around. */
  private place(dt: number, now: number, s: SoundScene) {
    const L = this.layers, t = this.t;
    L.leaves.set(dt, now, 0.15 * s.wood.level * clamp01((s.breeze + 0.6) / 7) * (1 + 0.5 * noise3(t * 0.45, 1.5, 4.5) + 0.25 * noise3(t * 1.7, 6.5, 4.5)), 1900 + 130 * s.breeze, s.wood.pan * 0.6, 0.3);
    L.falls.set(dt, now, 0.36 * s.falls.level ** 1.7, 500 + 1900 * s.falls.level, s.falls.pan * 0.8, 0.4);
    L.road.set(dt, now, 0.36 * s.road.level, 620 + 500 * s.road.level, s.road.pan, 0.25);
    // ---- surf: every wave rises, breaks and runs out, and no two are alike
    const w = this.wave;
    if (t > w.at + w.long) { w.at = t; w.long = 6 + 5 * Math.random(); w.big = 0.55 + 0.45 * Math.random(); }
    const u = (t - w.at) / w.long, swell = w.big * smoothstep(0, 0.34, u) * (1 - smoothstep(0.36, 0.95, u)), foam = w.big * smoothstep(0.24, 0.4, u) * (1 - smoothstep(0.42, 1, u)), sea = s.shore.level;
    L.surf.set(dt, now, 0.42 * sea * (0.35 + 0.65 * swell), 300 + 700 * swell * (0.4 + 0.6 * sea), s.shore.pan * 0.6, 0.35);
    L.wash.set(dt, now, 0.16 * sea * sea * (0.12 + 0.88 * foam), 3000 - 900 * foam, s.shore.pan * 0.7 + 0.2 * noise3(t * 0.3, 3.5, 3.5), 0.35);
    this.herd(s);
    this.church(now, s.village);
    this.sing(s);
  }

  /** Cows graze: a few strokes while they tear the grass, then a pause to chew. Each has a bell of its own. */
  private herd(s: SoundScene) {
    for (const q of s.cows) {
      const next = this.cows.get(q.id) ?? this.t + Math.random() * 5;
      if (this.t < next) { this.cows.set(q.id, next); continue; }
      const more = Math.random() < 0.56;
      this.cows.set(q.id, this.t + (more ? 0.28 + 0.5 * Math.random() : 2 + 8 * Math.random()));
      const sheet = q.id % 3 > 0, f = sheet ? 1 + ((q.id * 0.37) % 1) * 0.9 : 1 + ((q.id * 0.61) % 1) * 0.8;
      this.play(this.sound(sheet ? 'trychel' : 'cowbell', () => (sheet ? bell(RATE, 330, TRYCHEL) : bell(RATE, 560, COWBELL))), 0.3 * q.level * (0.35 + 0.65 * Math.random()), q.pan, f * (0.995 + 0.01 * Math.random()), 900 + 7000 * q.level);
    }
    if (this.cows.size > 40) this.cows.clear();
  }

  /** Two or three bells of the nearest village, each at its own pace, and their echo from the mountains. */
  private church(now: number, v: Source) {
    if (!this.bells.length && v.level > 0.12 && this.t > this.nextChurch) {
      const pitch = 2 ** (Math.floor(Math.random() * 5) / 12);
      this.nextChurch = this.t + 220 + Math.random() * 240;
      this.bells = [1, 1.335, 1.682].slice(0, v.level > 0.4 ? 3 : 2).map((k, i) => ({ at: now + 0.2 + i * 3.1, every: 1.62 - i * 0.21, left: 13, pitch: k * pitch }));
    }
    if (!this.bells.length) return;
    const c = this.ctx!;
    if (!this.tower) {
      const dull = c.createBiquadFilter(), g = c.createGain(), echo = c.createDelay(2), back = c.createGain(), pan = c.createStereoPanner(), put = c.createGain();
      dull.type = 'lowpass'; dull.frequency.value = 1500; dull.Q.value = 0.3; g.gain.value = 0; echo.delayTime.value = 1.15; back.gain.value = 0.17;
      put.connect(dull).connect(g).connect(pan).connect(this.world); g.connect(echo).connect(back).connect(this.world);
      this.tower = { in: put, dull: new Knob(dull.frequency), gain: new Knob(g.gain), pan: new Knob(pan.pan) };
    }
    const T = this.tower;
    T.gain.to(0.11 * v.level, now, 0.4); T.dull.to(450 + 2500 * v.level, now, 0.4); T.pan.to(v.pan * 0.7, now, 0.4);
    for (const b of this.bells) while (b.left && b.at < now + 0.2) {
      // the first strokes are weak: the bell has to get into its swing
      this.play(this.sound('church', () => bell(RATE, 196, CHURCH)), Math.min(1, 0.4 + (13 - b.left) * 0.15) * (0.9 + 0.1 * Math.random()), 0, b.pitch, 0, Math.max(now, b.at), T.in);
      b.at += b.every + (Math.random() - 0.5) * 0.05; b.left--;
    }
    this.bells = this.bells.filter((b) => b.left);
  }

  /** Two or three birds, each in its own tree, that sing the same thing a few times and then fly on. */
  private sing(s: SoundScene) {
    const awake = s.wood.level * s.birds;
    if (awake < 0.04) return;
    while (this.birds.length < 3) this.birds.push({ kind: 0, bearing: 0, far: 0, next: this.t + Math.random() * 9, left: 0 });
    for (const b of this.birds) {
      if (this.t < b.next) continue;
      if (b.left-- <= 0) { const k = Math.floor(Math.random() * (s.europe ? 4 : 2)); b.kind = this.birds.some((o) => o.kind === k) ? 0 : k; b.bearing = Math.random() * TAU; b.far = 0.25 + 0.75 * Math.random(); b.left = 3 + Math.floor(Math.random() * 6); }
      b.next = this.t + 3 + Math.random() * 9 + 8 * (1 - awake);
      this.phrase(b.kind, 0.08 * awake ** 1.3 * b.far, 0.85 * Math.sin(b.bearing - s.heading));
    }
  }

  private phrase(kind: number, g: number, pan: number) {
    const c = this.ctx!, o = c.createOscillator(), e = c.createGain(), p = c.createStereoPanner(), R = Math.random, notes: [number, number, number, number, number][] = []; // start, length, from, to, loudness
    let t = 0;
    if (kind === 0) for (let i = 0, f = 3000 + 1400 * R(), n = 3 + Math.floor(R() * 5); i < n; i++) { notes.push([t, 0.07, f * (1 + 0.15 * R()), f * (0.8 + 0.4 * R()), 0.6 + 0.4 * R()]); t += 0.1 + 0.03 * R(); } // twitter
    else if (kind === 1) for (let i = 0, n = 4 + Math.floor(R() * 3); i < n; i++) { const f = 1750 * 2 ** (Math.floor(R() * 7) / 9), l = 0.12 + 0.14 * R(); notes.push([t, l, f, f * (0.9 + 0.22 * R()), 1]); t += l + 0.03 + 0.1 * R(); } // blackbird
    else if (kind === 2) for (let i = 0, n = 5 + Math.floor(R() * 3); i < n; i++) { notes.push([t, 0.1, 5300, 5150, 0.55], [t + 0.14, 0.13, 3950, 3900, 0.8]); t += 0.33; } // great tit
    else { for (let i = 0; i < 13; i++) { const f = 4600 - 150 * i; notes.push([t, 0.07, f * 1.12, f * 0.86, 0.45 + 0.04 * i]); t += 0.13 - 0.004 * i; } notes.push([t, 0.16, 2500, 3700, 0.9]); } // chaffinch
    p.pan.value = pan;
    e.gain.value = 0;
    const t0 = c.currentTime + 0.03;
    for (const [at, len, a, b, l] of notes) {
      const q = t0 + at;
      o.frequency.setValueAtTime(a, q); o.frequency.exponentialRampToValueAtTime(b, q + len);
      e.gain.setValueAtTime(0, q); e.gain.linearRampToValueAtTime(g * l, q + len * 0.3); e.gain.linearRampToValueAtTime(0, q + len);
    }
    o.connect(e).connect(p).connect(this.shots);
    o.start(t0); o.stop(t0 + t + 0.7);
    o.onended = () => p.disconnect();
  }

  private play(b: AudioBuffer, g: number, pan = 0, rate = 1, dull = 0, at = 0, to: AudioNode = this.shots) {
    if (g < 1e-4) return;
    const c = this.ctx!, s = c.createBufferSource(), a = c.createGain();
    s.buffer = b; s.playbackRate.value = rate;
    a.gain.value = g;
    let q: AudioNode = s;
    if (dull) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = dull; f.Q.value = 0.3; q = q.connect(f); }
    q = q.connect(a);
    if (pan) { const p = c.createStereoPanner(); p.pan.value = clamp(pan, -1, 1); q = q.connect(p); }
    q.connect(to);
    s.start(at);
    s.onended = () => q.disconnect();
  }

  /** A gust of noise that swells, sinks in pitch from `f` to `f2`, and is gone after `len`. */
  private burst(len: number, f: number, f2: number, g: number, type: BiquadFilterType = 'lowpass', at = 0, pan = 0, rise = 0.004) {
    const c = this.ctx!, s = c.createBufferSource(), flt = c.createBiquadFilter(), a = c.createGain(), p = c.createStereoPanner(), t = c.currentTime + at;
    s.buffer = this.baked.get('noise')!;
    flt.type = type; flt.Q.value = 0.6;
    flt.frequency.setValueAtTime(f, t); flt.frequency.exponentialRampToValueAtTime(f2, t + len);
    a.gain.setValueAtTime(0, t); a.gain.linearRampToValueAtTime(g, t + rise); a.gain.setTargetAtTime(0, t + rise, (len - rise) / 5);
    p.pan.value = clamp(pan, -1, 1);
    s.connect(flt).connect(a).connect(p).connect(this.shots);
    s.start(t, Math.random() * 9, len * 1.5);
    s.onended = () => p.disconnect();
  }

  /** The onlookers clap. */
  applause(people: number) {
    if (!this.audible) return;
    this.play(this.buffer(...applause(RATE, Math.min(7, people + 1), Math.floor(Math.random() * 1e6))), 0.9);
  }

  /** Is anything heard at all? */
  get audible() {
    return !!this.ctx && this.ctx.state === 'running' && this.wanted && !this.hushed && !this.off;
  }

  /** What still rings from the last flight fades. */
  cut() {
    const c = this.ctx;
    this.bells = [];
    if (!c) return;
    const old = this.shots;
    old.gain.setTargetAtTime(0, c.currentTime, 0.08);
    this.shots = c.createGain();
    this.shots.connect(this.world);
    window.setTimeout(() => old.disconnect(), 900);
  }

  /**
   * @param hard how hard, 1 is usual: for a landing the speed into the ground in m/s
   * @param pan from which side, -1 to 1
   */
  event(e: SoundEvent, hard = 1, pan = 0) {
    if (!this.audible) return;
    if (typeof e === 'object') { const k = Math.min(14, e.ring), f = 523 * 2 ** ([0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 24, 26, 28, 31][k] / 12); this.tone(f, 0.12, 0.12, 0); this.tone(f * 1.5, 0.18, 0.06, 0.05); }
    else if (e === 'medal') [392, 523, 659, 784, 1047].forEach((f, i) => { this.tone(f, 0.3, 0.1, i * 0.09); this.tone(f / 2, 0.3, 0.05, i * 0.09); });
    else if (e === 'summit') [[392, 0], [587, 0.13], [784, 0.26], [784, 0.42], [988, 0.55]].forEach(([f, t]) => { this.tone(f, 0.26, 0.09, t); this.tone(f * 1.005, 0.3, 0.05, t); });
    else if (e === 'trick') { this.tone(880, 0.07, 0.07, 0); this.tone(1175, 0.12, 0.07, 0.06); }
    else if (e === 'missed') { this.tone(294, 0.12, 0.08, 0); this.tone(220, 0.2, 0.08, 0.1); }
    else if (e === 'goal') [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.16, 0.11, i * 0.11));
    else if (e === 'call') this.shout(hard, pan);
    // ---- body and cloth
    else if (e === 'touchdown') { const g = clamp(0.35 + 0.3 * hard, 0.35, 1.7); this.burst(0.2, 420, 130, 1.5 * g); this.burst(0.16, 2600, 900, 0.3 * g, 'bandpass', 0.01, pan, 0.012); if (hard > 2.2) this.burst(0.45, 1500, 500, 0.3 * (g - 0.7), 'bandpass', 0.07, 0, 0.05); }
    else if (e === 'crash') { this.burst(0.42, 520, 110, 2.6); this.burst(0.3, 2400, 600, 1, 'bandpass', 0.02); this.burst(1.1, 1500, 420, 0.4, 'bandpass', 0.22, 0, 0.12); }
    else if (e === 'branches') { this.burst(0.3, 700, 160, 1.4); for (let i = 0; i < 11; i++) this.burst(0.05 + 0.1 * Math.random(), 1500 + 3000 * Math.random(), 700, 0.7 * (1 - i / 14), 'bandpass', 0.02 + i * 0.07 * (0.5 + Math.random()), Math.random() - 0.5); }
    else if (e === 'water') { this.burst(0.35, 900, 160, 1.7); this.burst(1.3, 3200, 700, 0.6, 'bandpass', 0.04, 0, 0.05); this.burst(1.6, 900, 300, 0.5, 'bandpass', 0.35, 0, 0.3); }
    else if (e === 'collapse') { this.burst(0.3, 1900, 260, 1.5 * hard, 'lowpass', 0, pan); this.burst(0.22, 3800, 1300, 0.5 * hard, 'bandpass', 0.05, pan); }
    else if (e === 'reopen') { this.burst(0.17, 300, 900, 1.3 * hard, 'lowpass', 0, pan, 0.03); this.burst(0.09, 2600, 1500, 0.3 * hard, 'bandpass', 0.035, pan); }
  }

  /** A pilot's shout, ju-hui: a voice that leaps up an octave, from a dark vowel to a bright one, and comes back from the mountains. */
  private shout(g: number, pan: number) {
    const c = this.ctx!, t = c.currentTime, o = c.createOscillator(), sway = c.createOscillator(), wide = c.createGain(), out = c.createGain(), side = c.createStereoPanner(), echo = c.createDelay(1), far = c.createBiquadFilter(), back = c.createGain();
    o.type = 'sawtooth';
    o.frequency.setValueAtTime(300, t); o.frequency.linearRampToValueAtTime(345, t + 0.13); o.frequency.exponentialRampToValueAtTime(690, t + 0.2); o.frequency.setValueAtTime(690, t + 0.36); o.frequency.exponentialRampToValueAtTime(540, t + 0.7);
    sway.frequency.value = 5.7; wide.gain.value = 9; // no voice stands still
    sway.connect(wide).connect(o.frequency);
    side.pan.value = pan * 0.8;
    out.gain.setValueAtTime(0, t); out.gain.linearRampToValueAtTime(0.28 * g, t + 0.05); out.gain.setValueAtTime(0.28 * g, t + 0.12); out.gain.linearRampToValueAtTime(g, t + 0.23); out.gain.setTargetAtTime(0, t + 0.42, 0.075);
    // three resonances of the mouth, moving from u to i
    for (const [a, b, q, k] of [[340, 700, 4, 0.23], [820, 2150, 7, 0.46], [2400, 3000, 8, 0.25]]) {
      const f = c.createBiquadFilter(), v = c.createGain();
      f.type = 'bandpass'; f.Q.value = q; v.gain.value = k;
      f.frequency.setValueAtTime(a, t); f.frequency.setValueAtTime(a, t + 0.12); f.frequency.exponentialRampToValueAtTime(b, t + 0.23);
      o.connect(f).connect(v).connect(out);
    }
    echo.delayTime.value = 0.93; far.type = 'lowpass'; far.frequency.value = 1300; back.gain.value = 0.22;
    out.connect(side).connect(this.shots);
    out.connect(echo).connect(far).connect(back).connect(this.shots);
    o.start(t); o.stop(t + 1.9); sway.start(t); sway.stop(t + 1.9);
    o.onended = () => { side.disconnect(); back.disconnect(); };
  }

  private tone(f: number, len: number, g: number, at: number) {
    const c = this.ctx!, o = c.createOscillator(), e = c.createGain(), t = c.currentTime + at;
    o.type = 'triangle'; o.frequency.value = f;
    e.gain.setValueAtTime(0, t);
    e.gain.linearRampToValueAtTime(g, t + 0.01);
    e.gain.exponentialRampToValueAtTime(0.0003, t + len * 2.2);
    o.connect(e).connect(this.shots);
    o.start(t); o.stop(t + len * 2.3);
    o.onended = () => e.disconnect();
  }
}
