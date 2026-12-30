import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Input as InputClass } from '../src/game/input';

/** Just enough of a page: one window that hears everything, and things to put a finger on. */
const page = new EventTarget() as EventTarget & Record<string, unknown>;
const thing = (cls: string) => Object.assign(new EventTarget(), { closest: (q: string) => (q.includes(cls) ? {} : null), setPointerCapture() {} });
const view = thing('.view'), map = thing('.minimap'), menu = thing('.menu');
const buzz = vi.fn();
Object.assign(globalThis, { matchMedia: () => ({ matches: true }), innerWidth: 390, innerHeight: 664, screen: {}, document: new EventTarget(), HTMLInputElement: class {} });
for (const k of ['addEventListener', 'removeEventListener', 'dispatchEvent'] as const) (globalThis as Record<string, unknown>)[k] = page[k as 'addEventListener'].bind(page);
Object.defineProperty(globalThis, 'navigator', { value: { vibrate: buzz }, configurable: true });

const { Input } = await import('../src/game/input');
let input: InputClass, now = 1000;
vi.spyOn(performance, 'now').mockImplementation(() => now);
const finger = (type: string, id: number, x: number, y: number, target: unknown = view) => {
  const e = new Event(`pointer${type}`);
  Object.defineProperties(e, { target: { value: target }, pointerId: { value: id }, clientX: { value: x }, clientY: { value: y }, pointerType: { value: 'touch' } });
  // as if it had bubbled up to the window
  for (const l of heard[`pointer${type}`] ?? []) l(e as PointerEvent);
};
const heard: Record<string, ((e: PointerEvent) => void)[]> = {};
const run = (sec: number) => { let o = input.out; for (let t = 0; t < sec; t += 1 / 60) { now += 1000 / 60; o = input.update(1 / 60); } return o; };

beforeEach(() => {
  for (const k of Object.keys(heard)) delete heard[k];
  (globalThis as Record<string, unknown>).addEventListener = (t: string, l: (e: PointerEvent) => void) => { (heard[t] ??= []).push(l); };
  input = new Input(view as unknown as HTMLElement);
  input.enabled = true;
  Object.assign(globalThis, { innerWidth: 390, innerHeight: 664 });
  buzz.mockClear();
});

describe('thumbs', () => {
  it('pull left, right and both', () => {
    finger('down', 1, 60, 300); finger('move', 1, 60, 400);
    expect(run(0.1).brakeL).toBeGreaterThan(0.3);
    expect(input.out.brakeR).toBe(0);
    expect(input.out.shift).toBeLessThan(-0.3);
    finger('down', 2, 330, 300); finger('move', 2, 330, 402);
    const o = run(0.1);
    expect(Math.abs(o.brakeL - o.brakeR)).toBeLessThan(0.02);
    expect(Math.abs(o.shift)).toBeLessThan(0.05);
    finger('up', 1, 60, 400); finger('cancel', 2, 330, 402);
    expect(Math.max(run(0.1).brakeL, input.out.brakeR)).toBeLessThan(0.05);
  });

  it('are not disturbed by the ball of the hand', () => {
    const look = vi.fn(); input.onLook = look;
    finger('down', 1, 330, 300); finger('move', 1, 330, 400); finger('down', 2, 380, 640); finger('move', 2, 370, 600);
    expect(run(0.1).brakeR).toBeGreaterThan(0.3);
    expect(look).not.toHaveBeenCalled();
  });

  it('may start on the small map, where a tap stays a tap', () => {
    finger('down', 1, 340, 150, map); finger('move', 1, 341, 156, map);
    expect(input.touches.size).toBe(0);
    finger('move', 1, 341, 250, map);
    expect(run(0.1).brakeR).toBeGreaterThan(0.3);
    finger('up', 1, 341, 250, map);
    expect(input.touches.size).toBe(0);
    finger('down', 2, 340, 150, menu); finger('move', 2, 340, 250, menu);
    expect(input.touches.size).toBe(0);
  });

  it('that are down before the flight begins count from where they are', () => {
    input.enabled = false;
    finger('down', 1, 60, 300);
    input.enabled = true;
    finger('move', 1, 60, 310); finger('move', 1, 60, 410);
    expect(run(0.1).brakeL).toBeGreaterThan(0.3);
  });

  it('that slip off the lower edge hold the flare a moment longer', () => {
    finger('down', 1, 60, 400); finger('down', 2, 330, 400);
    for (const id of [1, 2]) { finger('move', id, id === 1 ? 60 : 330, 660); finger('up', id, id === 1 ? 60 : 330, 660); }
    expect(run(0.5).brakeL).toBeGreaterThan(0.95);
    expect(buzz).toHaveBeenCalledTimes(2);
    expect(run(2).brakeL).toBeLessThan(0.05);
  });

  it('that the system took away do not hold on for ever', () => {
    finger('down', 1, 60, 300); finger('move', 1, 60, 400);
    finger('down', 2, 80, 300);
    const e = new Event('touchstart'); Object.assign(e, { touches: [2] });
    document.dispatchEvent(e);
    finger('move', 2, 80, 305); finger('move', 2, 80, 306);
    expect(run(0.1).brakeL).toBeLessThan(0.05);
    expect([...input.touches.keys()]).toEqual([2]);
  });

  it('let go when the phone is turned', () => {
    finger('down', 1, 60, 300); finger('move', 1, 60, 400);
    Object.assign(globalThis, { innerWidth: 844, innerHeight: 390 });
    for (const l of heard.resize) l(new Event('resize') as PointerEvent);
    expect(input.touches.size).toBe(0);
  });

  it('look around while there is nothing to steer yet', () => {
    const look = vi.fn(); input.onLook = look; input.free = true;
    finger('down', 1, 60, 300); finger('move', 1, 90, 300);
    expect(look).toHaveBeenCalledWith(30, 0);
    expect(run(0.1).brakeL).toBe(0);
  });
});
