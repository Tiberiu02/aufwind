import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PerspectiveCamera } from 'three';
import { Sound } from '../src/audio/audio';
import { Ears, silence } from '../src/audio/ears';
import { CHURCH, COWBELL, TRYCHEL, applause, bell, cloth, flaps, pink, step } from '../src/audio/samples';
import { Vario, note, pace } from '../src/audio/vario';
import type { Session } from '../src/game/session';
import type { World } from '../src/game/world';
import { Glider } from '../src/sim/glider';
import { WINGS } from '../src/sim/wings';
import { COVER } from '../src/workers/cover';

const RATE = 32000;

describe('the vario', () => {
  /** Beeps heard while the climb follows `f`, at a given frame rate. */
  const play = (f: (t: number) => number, seconds: number, fps = 60) => {
    const v = new Vario(), out: { at: number; len: number }[] = [];
    for (let i = 0; i < seconds * fps; i++) { const t = i / fps, b = v.beep(f(t), t, t + 0.11); if (b) out.push(b); }
    return out;
  };
  it('gets higher and quicker with every bit of climb, by the same interval', () => {
    for (let c = 0.1; c < 9; c += 0.1) { expect(note(c + 0.1)).toBeGreaterThan(note(c)); expect(pace(c + 0.1)).toBeLessThan(pace(c)); }
    expect(note(2) / note(1) / (note(1) / note(0.001))).toBeGreaterThan(0.93);
    expect(note(12)).toBeLessThan(2400);
    for (let s = -9; s < -1.8; s += 0.1) expect(note(s + 0.1)).toBeGreaterThanOrEqual(note(s));
  });
  it('does not chatter when the air just carries', () => {
    // breathes around the threshold ten times in twenty seconds
    let turns = 0, was = false;
    const v = new Vario();
    for (let i = 0; i < 1200; i++) { v.beep(0.095 + 0.05 * Math.sin(i / 60 * Math.PI), i / 60, i / 60 + 0.11); if (v.up !== was) { turns++; was = v.up; } }
    expect(turns).toBe(0);
  });
  it('keeps its rhythm at any frame rate, and beeps never overlap', () => {
    for (const fps of [20, 30, 60, 120]) {
      const b = play(() => 2, 10, fps);
      expect(b.length).toBeGreaterThan(10 / pace(2) - 2);
      for (let i = 2; i < b.length; i++) { expect(b[i].at - b[i - 1].at).toBeCloseTo(pace(2), 2); expect(b[i].at).toBeGreaterThan(b[i - 1].at + b[i - 1].len + 0.03); }
    }
  });
  it('answers a sudden lift at once instead of finishing a long pause', () => {
    const b = play((t) => (t < 2.05 ? 0.2 : 5), 3), after = b.find((x) => x.at > 2.06)!;
    expect(after.at).toBeLessThan(2.05 + pace(5) + 0.05);
  });
  it('warns of heavy sink softly, and less once it has been heard', () => {
    const v = new Vario();
    expect(v.sink(-1.5, 0.1)).toBe(0);
    const first = v.sink(-5, 0.1);
    for (let i = 0; i < 80; i++) v.sink(-5, 0.1);
    expect(first).toBe(1);
    expect(v.sink(-5, 0.1)).toBeLessThan(0.5);
  });
});

describe('sounds made in code', () => {
  const mean = (d: Float32Array) => d.reduce((a, v) => a + v, 0) / d.length, top = (d: Float32Array) => d.reduce((a, v) => Math.max(a, Math.abs(v)), 0), rms = (d: Float32Array) => Math.sqrt(d.reduce((a, v) => a + v * v, 0) / d.length);
  it('loops have no offset, no overload and no seam', () => {
    for (const d of [pink(RATE, 2), cloth(RATE, 2), flaps(RATE, 2)]) {
      expect(Math.abs(mean(d))).toBeLessThan(1e-4);
      expect(top(d)).toBeLessThan(1);
      const usual = d.slice(1).reduce((a, v, i) => Math.max(a, Math.abs(v - d[i])), 0);
      expect(Math.abs(d[0] - d[d.length - 1])).toBeLessThanOrEqual(usual);
    }
    // the power is the same where the ends are blended
    const p = pink(RATE, 6);
    expect(rms(p.slice(0, 6000)) / rms(p)).toBeGreaterThan(0.75);
  });
  it('single sounds begin and end in silence', () => {
    const [l, r] = applause(RATE, 5, 3);
    for (const d of [l, r, bell(RATE, 196, CHURCH), bell(RATE, 560, COWBELL), bell(RATE, 330, TRYCHEL), ...(['grass', 'snow', 'sand', 'rock'] as const).map((s) => step(RATE, s, 1))]) {
      expect(top(d)).toBeGreaterThan(0.1);
      expect(top(d)).toBeLessThan(1);
      expect(Math.abs(d[0])).toBeLessThan(0.02 * top(d));
      expect(top(d.slice(-40))).toBeLessThan(0.02 * top(d));
    }
  });
});

describe('what is heard at a place', () => {
  const cam = new PerspectiveCamera(), look = (heading: number, y = 1002) => { cam.position.set(0, y, 0); cam.rotation.set(0, -heading, 0, 'YXZ'); cam.updateMatrixWorld(); };
  /** Woods and a waterfall in the east, a cow in the north. */
  const world = {
    site: { id: 'x', flora: 'alpine', launch: { lat: 46.7, lon: 7.8 } }, terrain: { heightAt: () => 1000 }, heightAt: () => 1000, scenery: { kindAt: () => COVER.grass },
    forest: { each: (_x: number, _z: number, R: number, f: (x: number, y: number, z: number) => void) => { for (let x = 10; x < R; x += 7) for (let z = -R; z < R; z += 7) f(x, 1000, z); } },
    falls: { roar: () => 0.5, loudest: { x: 300, z: 0 } }, roads: { noise() {} }, village: () => 0, steeple: null, props: { grazing: () => [{ x: 0, z: -60, id: 3 }] },
    season: { line: 9999, amount: 0, gold: 0, bare: 0 }, sun: [0, 1, 0], cond: { windSpeed: 5 },
  } as unknown as World;
  const session = () => { const g = new Glider(WINGS[1]); g.reset(0, 1002, -15, 0); return { g, phase: 'fly', heading: 0, runSpeed: 0, canopyPitch: 0, inflation: 1, wind: [0, 0, 0], rough: 0, vario: 1 } as unknown as Session; };
  const hear = (heading: number, y?: number, dt = 1 / 60) => { look(heading, y); const e = new Ears(), s = session(); let o = e.hear(dt, world, s, cam, { presence: 1, vario: true, head: false, steps: 0 }); for (let i = 0; i < 60; i++) o = e.hear(dt, world, s, cam, { presence: 1, vario: true, head: false, steps: 0 }); return o; };
  it('comes from where it is, whichever way one looks', () => {
    const north = hear(0), south = hear(Math.PI), east = hear(Math.PI / 2);
    expect(north.wood.pan).toBeGreaterThan(0.4); expect(north.falls.pan).toBeGreaterThan(0.8); expect(Math.abs(north.cows[0].pan)).toBeLessThan(0.05);
    expect(south.wood.pan).toBeLessThan(-0.4); expect(south.falls.pan).toBeLessThan(-0.8);
    expect(Math.abs(east.wood.pan)).toBeLessThan(0.1); expect(east.cows[0].pan).toBeLessThan(-0.7);
  });
  it('fades with height', () => {
    const low = hear(0), high = hear(0, 1300);
    expect(high.wood.level).toBeLessThan(0.25 * low.wood.level);
    expect(high.cows[0].level).toBeLessThan(0.3 * low.cows[0].level);
  });
});

describe('the audio hardware', () => {
  /** Just enough of a browser: every node takes every call, and the clock runs when told. */
  class Fake {
    state = 'running'; currentTime = 0; destination = {}; made = 0; asked: string[] = []; onstatechange: (() => void) | null = null;
    param() { return { value: 0, setTargetAtTime() {}, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }; }
    constructor() {
      const node = () => { this.made++; return new Proxy({ connect: (t: unknown) => t, disconnect() {}, start() {}, stop() {}, setPeriodicWave() {} } as Record<string, unknown>, { get: (o, k: string) => (o[k] ??= this.param()), has: () => true }); };
      for (const k of ['Gain', 'BiquadFilter', 'Oscillator', 'BufferSource', 'StereoPanner', 'Delay', 'DynamicsCompressor', 'ChannelMerger']) (this as Record<string, unknown>)['create' + k] = node;
    }
    createPeriodicWave() { return {}; }
    createBuffer(_n: number, l: number) { return { getChannelData: () => new Float32Array(l) }; }
    go(s: string) { this.asked.push(s); if (this.state !== s) { this.state = s; this.onstatechange?.(); } return Promise.resolve(); }
    suspend() { return this.go('suspended'); }
    resume() { return this.go('running'); }
  }
  let c: Fake, s: Sound;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', { AudioContext: function () { return (c = new Fake()); }, setTimeout: (f: () => void, t: number) => setTimeout(f, t) });
    vi.stubGlobal('document', { hidden: false });
    s = new Sound(); s.start(); vi.advanceTimersByTime(1000);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('fades before it stops, and a quick return cancels the stop', () => {
    s.suspend();
    vi.advanceTimersByTime(100); expect(c.state).toBe('running');
    s.start(); vi.advanceTimersByTime(1000); expect(c.state).toBe('running');
    s.suspend(); vi.advanceTimersByTime(400); expect(c.state).toBe('suspended');
    s.start(); expect(c.state).toBe('running');
  });
  it('mute rests the hardware through taps and pauses until it is lifted', () => {
    s.muted = true; vi.advanceTimersByTime(400); expect(c.state).toBe('suspended');
    s.start(); expect(c.state).toBe('suspended');
    s.suspend(); s.muted = false; expect(c.state).toBe('suspended'); // still paused
    s.start(); expect(c.state).toBe('running');
  });
  it('comes back after a call and after the page was away, but not into a pause', () => {
    c.go('interrupted'); expect(c.state).toBe('running');
    s.suspend(); vi.advanceTimersByTime(400); c.go('interrupted'); expect(c.state).toBe('interrupted');
    s.again(); expect(c.state).toBe('running');
    const never = new Sound(), was = c; never.again(); expect(c).toBe(was); // no sound before the first tap
  });
  it('restarts a clock that stands still', () => {
    c.asked = [];
    for (let i = 0; i < 60; i++) { c.currentTime += 1 / 60; s.update(1 / 60, silence()); }
    expect(c.asked).toEqual([]);
    for (let i = 0; i < 120; i++) s.update(1 / 60, silence());
    expect(c.asked).toContain('suspended');
  });
  it('makes no nodes while nothing happens, whatever the wind does', () => {
    const fly = { ...silence(), flying: true, vario: 2, rough: 1 }, was = c.made;
    for (let i = 0; i < 6000; i++) { c.currentTime += 1 / 60; fly.airspeed = 11 + 8 * Math.sin(i / 90); fly.vario = 5 * Math.sin(i / 200); s.update(1 / 60, fly); }
    expect(c.made).toBe(was);
  });
});
