/** All sound is synthesised: wind, vario, cloth, footsteps, cowbells, church bells, birds and surf. */
import { clamp, clamp01, damp, lerp, smoothstep } from '../core/math';

export interface SoundScene {
  airspeed: number;
  vario: number;
  flying: boolean;
  running: number;
  rough: number;
  agl: number;
  /** Altitude above the sea and whether there is a sea. */
  altitude: number;
  coastal: boolean;
  /** Roar of a waterfall close by, 0..1. */
  falls: number;
  cows: boolean;
  forest: boolean;
  /** How close a village with a church is, 0..1. */
  village: number;
  collapsed: number;
  brake: number;
}

export class Sound {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private varioBus!: GainNode;
  private windGain!: GainNode;
  private windBand!: BiquadFilterNode;
  private hissGain!: GainNode;
  private whistleGain!: GainNode;
  private whistle!: BiquadFilterNode;
  private flutterGain!: GainNode;
  private flutterLfo!: OscillatorNode;
  private surfGain!: GainNode;
  private fallGain!: GainNode;
  private sinkOsc!: OscillatorNode;
  private sinkGain!: GainNode;
  private noise!: AudioBuffer;
  private nextBeep = 0;
  private nextStep = 0;
  private nextBell = 3;
  private nextBird = 2;
  private nextChurch = 25;
  private flutter = 0;
  private t = 0;
  volume = 0.8;
  varioOn = true;
  muted = false;

  /** Must be called from a tap or key press; browsers do not allow sound before that. */
  start() {
    if (this.ctx) {
      if (this.ctx.state !== 'running') void this.ctx.resume(); // iOS also has an 'interrupted' state
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const c = (this.ctx = new AC({ latencyHint: 'interactive' }));
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.connect(c.destination);
    this.master = c.createGain();
    this.master.gain.value = 0;
    this.master.connect(comp);
    this.varioBus = c.createGain();
    this.varioBus.gain.value = 0.16;
    this.varioBus.connect(this.master);

    const n = c.sampleRate * 3;
    this.noise = c.createBuffer(1, n, c.sampleRate);
    const d = this.noise.getChannelData(0);
    let b = 0;
    for (let i = 0; i < n; i++) {
      const w = Math.random() * 2 - 1;
      b = 0.985 * b + 0.12 * w; // a little pink
      d[i] = clamp(b * 1.3 + w * 0.22, -1, 1);
    }
    for (let i = 0; i < 2000; i++) d[i] = lerp(d[n - 2000 + i], d[i], i / 2000); // seamless loop

    const loop = (rate = 1) => {
      const s = c.createBufferSource();
      s.buffer = this.noise;
      s.loop = true;
      s.playbackRate.value = rate;
      s.start(0, Math.random() * 2);
      return s;
    };
    const chain = (rate: number, type: BiquadFilterType, f: number, q: number): [BiquadFilterNode, GainNode] => {
      const flt = c.createBiquadFilter(), g = c.createGain();
      flt.type = type; flt.frequency.value = f; flt.Q.value = q;
      g.gain.value = 0;
      loop(rate).connect(flt).connect(g).connect(this.master);
      return [flt, g];
    };
    [this.windBand, this.windGain] = chain(1, 'bandpass', 420, 0.6);
    [, this.hissGain] = chain(1.3, 'highpass', 2600, 0.4);
    [this.whistle, this.whistleGain] = chain(0.9, 'bandpass', 1900, 22);
    [, this.surfGain] = chain(0.7, 'lowpass', 520, 0.3);
    [, this.fallGain] = chain(1.15, 'lowpass', 1500, 0.2);
    const flutterF = c.createBiquadFilter();
    flutterF.type = 'bandpass'; flutterF.frequency.value = 620; flutterF.Q.value = 0.7;
    const am = c.createGain(); am.gain.value = 0.5;
    this.flutterLfo = c.createOscillator(); this.flutterLfo.type = 'triangle'; this.flutterLfo.frequency.value = 13;
    const amt = c.createGain(); amt.gain.value = 0.5;
    this.flutterLfo.connect(amt).connect(am.gain); this.flutterLfo.start();
    this.flutterGain = c.createGain(); this.flutterGain.gain.value = 0;
    loop(1.1).connect(flutterF).connect(am).connect(this.flutterGain).connect(this.master);

    this.sinkOsc = c.createOscillator(); this.sinkOsc.type = 'triangle'; this.sinkOsc.frequency.value = 260;
    this.sinkGain = c.createGain(); this.sinkGain.gain.value = 0;
    this.sinkOsc.connect(this.sinkGain).connect(this.varioBus); this.sinkOsc.start();
  }

  suspend() {
    void this.ctx?.suspend();
  }

  update(dt: number, s: SoundScene) {
    const c = this.ctx;
    if (!c || c.state !== 'running') return;
    this.t += dt;
    const now = c.currentTime;
    const set = (p: AudioParam, v: number, tc = 0.08) => p.setTargetAtTime(v, now, tc);
    set(this.master.gain, this.muted ? 0 : this.volume * 1.7, 0.1);

    const v = s.airspeed, gust = 1 + s.rough * 0.22 * (Math.sin(this.t * 2.3) + Math.sin(this.t * 5.1 + 1));
    const w = Math.pow(clamp(v / 11, 0, 3), 1.9) * gust;
    set(this.windGain.gain, clamp(0.11 * w + (s.flying ? 0 : 0.02), 0, 0.75));
    set(this.windBand.frequency, 260 + 32 * v * gust);
    set(this.hissGain.gain, clamp(0.012 * Math.pow(v / 11, 2.8), 0, 0.3));
    set(this.whistleGain.gain, clamp(0.09 * smoothstep(12.5, 24, v), 0, 0.12));
    set(this.whistle.frequency, 1200 + 62 * v);
    this.flutter = damp(this.flutter, s.flying ? clamp01(s.collapsed * 3 + Math.max(0, s.brake - 0.75) * 0.5) : 0, 6, dt);
    set(this.flutterGain.gain, this.flutter * 0.5);
    set(this.flutterLfo.frequency, 11 + 5 * Math.sin(this.t * 3));

    // ---- vario: beeps quicken and rise with the climb, a growl warns of heavy sink
    if (this.varioOn && s.flying) {
      const climb = s.vario;
      if (climb > 0.1) {
        const period = lerp(0.62, 0.15, clamp01(climb / 5)), on = period * 0.5;
        if (this.nextBeep < now) this.nextBeep = now + 0.02;
        while (this.nextBeep < now + 0.12) {
          const f = 480 + 170 * Math.min(6, climb);
          const o = c.createOscillator(), g = c.createGain();
          o.type = 'square';
          o.frequency.setValueAtTime(f, this.nextBeep);
          o.frequency.linearRampToValueAtTime(f * 1.03, this.nextBeep + on);
          g.gain.setValueAtTime(0, this.nextBeep);
          g.gain.linearRampToValueAtTime(0.42, this.nextBeep + 0.008);
          g.gain.setValueAtTime(0.42, this.nextBeep + on - 0.015);
          g.gain.linearRampToValueAtTime(0, this.nextBeep + on);
          const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600;
          o.connect(lp).connect(g).connect(this.varioBus);
          o.start(this.nextBeep); o.stop(this.nextBeep + on + 0.02);
          this.nextBeep += period;
        }
      }
      const sink = smoothstep(2.6, 3.2, -climb);
      set(this.sinkGain.gain, sink * 0.45, 0.05);
      set(this.sinkOsc.frequency, clamp(330 - 28 * -climb, 120, 330));
    } else set(this.sinkGain.gain, 0, 0.05);

    // ---- feet
    if (s.running > 0.6 && !s.flying && this.t > this.nextStep) {
      this.nextStep = this.t + clamp(1.9 / s.running, 0.24, 0.7);
      this.burst(0.09, 260, 0.35, 'lowpass');
      this.burst(0.05, 2400, 0.05, 'bandpass');
    }

    // ---- place
    const close = 1 - smoothstep(60, 520, s.agl);
    if (s.cows && close > 0.02 && this.t > this.nextBell) {
      this.nextBell = this.t + 0.25 + Math.random() * 2.2;
      const k = 1 + Math.floor(Math.random() * 3);
      const f = 420 + Math.random() * 520, pan = Math.random() * 1.6 - 0.8, g = close * (0.018 + Math.random() * 0.03);
      for (let i = 0; i < k; i++) this.bell(f, g * (1 - i * 0.25), pan, i * (0.17 + Math.random() * 0.1));
    }
    if (s.village > 0.12 && this.t > this.nextChurch) {
      this.nextChurch = this.t + 200 + Math.random() * 200;
      this.church(s.village);
    }
    const wood = s.forest ? 1 - smoothstep(20, 160, s.agl) : 0;
    if (wood > 0.05 && this.t > this.nextBird) {
      this.nextBird = this.t + 0.8 + Math.random() * 4;
      this.bird(wood * 0.03);
    }
    const sea = s.coastal ? (1 - smoothstep(20, 380, s.altitude)) * (0.55 + 0.45 * Math.sin(this.t * 0.85) * Math.sin(this.t * 0.31 + 1)) : 0;
    set(this.surfGain.gain, sea * 0.34, 0.4);
    set(this.fallGain.gain, s.falls * s.falls * 0.42, 0.5);
  }

  private burst(len: number, f: number, g: number, type: BiquadFilterType, at = 0) {
    const c = this.ctx!;
    const s = c.createBufferSource(), flt = c.createBiquadFilter(), a = c.createGain(), t = c.currentTime + at;
    s.buffer = this.noise;
    flt.type = type; flt.frequency.value = f;
    a.gain.setValueAtTime(g, t);
    a.gain.exponentialRampToValueAtTime(0.001, t + len);
    s.connect(flt).connect(a).connect(this.master);
    s.start(t, Math.random() * 2, len + 0.02);
  }

  /** A few people clap, each at their own pace, and tire. */
  applause(people: number) {
    if (!this.ctx || this.ctx.state !== 'running' || this.muted) return;
    for (let p = 0; p < Math.min(6, people + 1); p++) {
      const pace = 0.19 + 0.07 * Math.random(), f = 1000 + 700 * Math.random(), n = 14 + Math.floor(Math.random() * 9);
      let t = 0.25 + Math.random() * 0.5;
      for (let i = 0; i < n; i++, t += pace * (0.92 + 0.16 * Math.random())) this.burst(0.05, f * (0.93 + 0.14 * Math.random()), 0.3 * Math.min(1, (n - i) / 6), 'bandpass', t);
    }
  }

  private bell(f: number, g: number, pan: number, at: number) {
    const c = this.ctx!, t = c.currentTime + at, p = c.createStereoPanner(), a = c.createGain();
    p.pan.value = pan;
    a.gain.value = 1;
    a.connect(p).connect(this.master);
    [[1, 1, 0.9], [1.48, 0.6, 0.6], [2.13, 0.45, 0.42], [2.71, 0.3, 0.3], [3.94, 0.2, 0.16]].forEach(([r, v, d]) => {
      const o = c.createOscillator(), e = c.createGain();
      o.frequency.value = f * r * (1 + (Math.random() - 0.5) * 0.004);
      e.gain.setValueAtTime(0, t);
      e.gain.linearRampToValueAtTime(g * v, t + 0.003);
      e.gain.exponentialRampToValueAtTime(0.0002, t + d);
      o.connect(e).connect(a);
      o.start(t); o.stop(t + d + 0.05);
    });
  }

  /** Two or three bells down in the valley, each at its own pace, and their echo from the mountains. */
  private church(near: number) {
    const c = this.ctx!, out = c.createGain(), dull = c.createBiquadFilter(), echo = c.createDelay(2), back = c.createGain(), pan = c.createStereoPanner(), t0 = c.currentTime + 0.1;
    dull.type = 'lowpass'; dull.frequency.value = 500 + 2300 * near;
    echo.delayTime.value = 1.15; back.gain.value = 0.16; pan.pan.value = Math.random() * 1.2 - 0.6;
    out.connect(dull); dull.connect(pan); dull.connect(echo).connect(back).connect(pan); pan.connect(this.master);
    const low = 196 * 2 ** (Math.floor(Math.random() * 5) / 12), bells = [low, low * 1.335, low * 1.682].slice(0, near > 0.4 ? 3 : 2);
    let end = t0;
    bells.forEach((f, b) => {
      let t = t0 + b * 3.1;
      for (let i = 0; i < 13; i++, t += 1.62 - b * 0.21 + (Math.random() - 0.5) * 0.05) {
        // hum, prime, minor third, fifth, octave and what lies above: the voices of a cast bell
        for (const [r, v, d] of [[0.5, 0.45, 5.5], [1, 0.7, 3.4], [1.19, 0.6, 2.4], [1.5, 0.25, 1.5], [2, 0.8, 1.5], [2.67, 0.3, 0.8], [4.1, 0.18, 0.4]]) {
          const o = c.createOscillator(), e = c.createGain();
          o.frequency.value = f * r;
          e.gain.setValueAtTime(0, t);
          e.gain.linearRampToValueAtTime(0.045 * near * v * Math.min(1, 0.4 + i * 0.15), t + 0.006);
          e.gain.exponentialRampToValueAtTime(0.00005, t + d);
          o.connect(e).connect(out);
          o.start(t); o.stop(t + d + 0.05);
        }
        end = Math.max(end, t + 6);
      }
    });
    setTimeout(() => pan.disconnect(), (end - c.currentTime + 2) * 1000);
  }

  private bird(g: number) {
    const c = this.ctx!, p = c.createStereoPanner();
    p.pan.value = Math.random() * 1.8 - 0.9;
    p.connect(this.master);
    const f = 2400 + Math.random() * 2200, n = 2 + Math.floor(Math.random() * 5);
    for (let i = 0; i < n; i++) {
      const o = c.createOscillator(), e = c.createGain(), t = c.currentTime + i * (0.09 + Math.random() * 0.03);
      o.frequency.setValueAtTime(f * (1 + 0.2 * Math.random()), t);
      o.frequency.exponentialRampToValueAtTime(f * (0.75 + 0.5 * Math.random()), t + 0.06);
      e.gain.setValueAtTime(0, t);
      e.gain.linearRampToValueAtTime(g, t + 0.01);
      e.gain.exponentialRampToValueAtTime(0.0002, t + 0.075);
      o.connect(e).connect(p);
      o.start(t); o.stop(t + 0.09);
    }
  }

  event(e: 'inflate' | 'touchdown' | 'crash' | 'collapse' | 'reopen' | 'goal' | 'water' | 'medal' | 'summit' | 'trick' | 'missed' | { ring: number }) {
    const c = this.ctx;
    if (!c || c.state !== 'running' || this.muted) return;
    if (typeof e === 'object') { const k = Math.min(14, e.ring), f = 523 * 2 ** ([0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 24, 26, 28, 31][k] / 12); this.tone(f, 0.12, 0.12, 0); this.tone(f * 1.5, 0.18, 0.06, 0.05); }
    else if (e === 'medal') [392, 523, 659, 784, 1047].forEach((f, i) => { this.tone(f, 0.3, 0.1, i * 0.09); this.tone(f / 2, 0.3, 0.05, i * 0.09); });
    else if (e === 'summit') [[392, 0], [587, 0.13], [784, 0.26], [784, 0.42], [988, 0.55]].forEach(([f, t]) => { this.tone(f, 0.26, 0.09, t); this.tone(f * 1.005, 0.3, 0.05, t); });
    else if (e === 'trick') { this.tone(880, 0.07, 0.07, 0); this.tone(1175, 0.12, 0.07, 0.06); }
    else if (e === 'missed') { this.tone(294, 0.12, 0.08, 0); this.tone(220, 0.2, 0.08, 0.1); }
    else if (e === 'inflate') { this.burst(1.5, 420, 0.22, 'bandpass'); this.burst(0.5, 900, 0.14, 'bandpass', 0.9); }
    else if (e === 'touchdown') { this.burst(0.16, 180, 0.6, 'lowpass'); this.burst(0.12, 1500, 0.1, 'bandpass'); }
    else if (e === 'crash') { this.burst(0.5, 140, 1, 'lowpass'); this.burst(0.7, 900, 0.3, 'bandpass', 0.05); }
    else if (e === 'collapse') { this.burst(0.35, 700, 0.5, 'bandpass'); this.burst(0.6, 1600, 0.16, 'bandpass', 0.08); }
    else if (e === 'reopen') this.burst(0.14, 380, 0.55, 'lowpass');
    else if (e === 'water') { this.burst(0.9, 700, 0.6, 'lowpass'); this.burst(0.7, 2600, 0.16, 'bandpass', 0.05); }
    else if (e === 'goal') [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.16, 0.11, i * 0.11));
  }

  private tone(f: number, len: number, g: number, at: number) {
    const c = this.ctx!, o = c.createOscillator(), e = c.createGain(), t = c.currentTime + at;
    o.type = 'triangle'; o.frequency.value = f;
    e.gain.setValueAtTime(0, t);
    e.gain.linearRampToValueAtTime(g, t + 0.01);
    e.gain.exponentialRampToValueAtTime(0.0003, t + len * 2.2);
    o.connect(e).connect(this.master);
    o.start(t); o.stop(t + len * 2.3);
  }
}
