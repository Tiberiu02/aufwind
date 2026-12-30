import { describe, expect, it } from 'vitest';
import { Lesson } from '../src/game/lesson';
import type { Session } from '../src/game/session';

const flying = (flightTime: number, more = {}) => ({ phase: 'fly', over: false, assist: true, flightTime, agl: 300, vario: -1, headwind: 2, runSpeed: 0, wind: [0, 0, 0], target: { x: 5000, z: 0 }, stats: { duration: flightTime }, g: { pos: [0, 1500, 0], heading: 0, airspeed: 10, brakeL: 0, brakeR: 0 }, ...more }) as unknown as Session;
const lesson = (fresh: boolean, next?: string) => new Lesson(false, fresh, false, () => false, (v) => `${v}`, next);

describe('what a pilot is told without the lesson', () => {
  it('explains the keys and then the arrow, once, to those who have never landed', () => {
    const l = lesson(true), at = (t: number) => l.update(0.02, flying(t));
    expect(at(1)).toBe('');
    expect(at(5)).toContain('A and D turn');
    expect(at(11)).toBe('');
    expect(at(16)).toContain('points to the landing field');
    expect(at(30)).toBe('');
    expect(lesson(true, 'next ring').update(0.02, flying(16))).toContain('points to the next ring');
  });
  it('leaves the others in peace', () => {
    for (const t of [2, 8, 16]) expect(lesson(false).update(0.02, flying(t))).toBe('');
  });
  it('puts the landing before everything else', () => {
    expect(lesson(true).update(0.02, flying(16, { agl: 4, target: { x: 100, z: 0 } }))).toMatch(/^Now!/);
  });
});
