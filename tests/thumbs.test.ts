import { describe, expect, it } from 'vitest';
import { fullTravel, leanOf, moveTo, pullOf, putDown, readHands, type Thumb } from '../src/game/thumbs';

const H = 664, hands = () => ({ left: 0, right: 0, shift: 0 });

describe('brake handles under the thumbs', () => {
  it('needs the whole travel for a full pull and answers in between', () => {
    const t = putDown([], 1, 0, 80, 250, H);
    expect(t.travel).toBe(fullTravel(H));
    moveTo(t, 80, 250 + t.travel / 2);
    expect(pullOf(t)).toBeCloseTo(0.5);
    moveTo(t, 80, 250 + t.travel * 2);
    expect(pullOf(t)).toBe(1);
  });

  it('turns back at once after going too far, down or up', () => {
    const t = putDown([], 1, 0, 80, 250, H);
    moveTo(t, 80, 250 + t.travel + 90);
    moveTo(t, 80, 250 + t.travel + 90 - t.travel * 0.2);
    expect(pullOf(t)).toBeCloseTo(0.8);
    moveTo(t, 80, 60);
    moveTo(t, 80, 60 + t.travel * 0.5);
    expect(pullOf(t)).toBeGreaterThan(0.35);
  });

  it('can be pulled all the way from low on the screen', () => {
    for (const h of [331, 390, 553, 664, 932]) for (const y of [0.5, 0.65, 0.78]) {
      const t = putDown([], 1, 1, 300, h * y, h);
      moveTo(t, 300, h - 14);
      expect(pullOf(t)).toBeGreaterThan(0.95);
    }
  });

  it('gives both thumbs the same travel without moving the first hand', () => {
    const a = putDown([], 1, 0, 80, 250, H);
    moveTo(a, 80, 250 + a.travel * 0.4);
    const b = putDown([a], 2, 1, 310, 560, H);
    expect(b.travel).toBe(a.travel);
    expect(pullOf(a)).toBeCloseTo(0.4);
  });

  it('flies straight when both are pulled almost equally, and still turns when they are not', () => {
    const go = (l: number, r: number) => {
      const s: Thumb[] = [];
      s.push(putDown(s, 1, 0, 80, 250, H)); s.push(putDown(s, 2, 1, 310, 250, H));
      moveTo(s[0], 80, 250 + l * s[0].travel); moveTo(s[1], 310, 250 + r * s[1].travel);
      return readHands(s, hands());
    };
    const near = go(0.8, 0.88);
    expect(Math.abs(near.right - near.left)).toBeLessThan(0.035);
    expect(near.left).toBeGreaterThan(0.75);
    const turn = go(0.3, 0.7);
    expect(turn.right - turn.left).toBeGreaterThan(0.35);
    const one = go(0, 0.15);
    expect(one.right).toBeGreaterThan(0.08); // a single hand is not dampened
  });

  it('does not take the arc of the thumb for a shift of the weight', () => {
    const t = putDown([], 1, 1, 310, 250, H);
    moveTo(t, 335, 390);
    expect(leanOf(t)).toBe(0);
    moveTo(t, 385, 260);
    expect(leanOf(t)).toBeGreaterThan(0.3);
  });
});
