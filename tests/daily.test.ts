import { describe, expect, it } from 'vitest';
import { dailyFor, dayKey, streak } from '../src/game/daily';
import { LIVERIES, painted } from '../src/game/liveries';
import { wingById } from '../src/sim/wings';

const day = (n: number) => new Date(2026, 11, 30 + n, 9);

describe('flight of the day', () => {
  it('is the same for everyone on a date and changes with it', () => {
    const a = dailyFor(new Date(2026, 11, 30, 0, 5)), b = dailyFor(new Date(2026, 11, 30, 23, 55));
    expect(b).toEqual(a);
    const seen = new Set<string>(), tasks = new Set<string>(), wings = new Set<string>();
    for (let n = 0; n < 500; n++) {
      const d = dailyFor(day(n)), next = dailyFor(day(n + 1));
      expect(d.challenge).toBeDefined();
      expect(d.cond.base).toBeGreaterThan(d.site.launch.altitude);
      expect(d.cond.windSpeed).toBeLessThan(36);
      seen.add(d.site.id); tasks.add(d.challenge.id); wings.add(d.wing.id);
      // a new round is shuffled anew, so its first site may repeat the last one of the round before
      if (n % 19 !== 18 && Math.floor(n) >= 0 && d.site.id === next.site.id) tasks.add('repeat');
    }
    expect(seen.size).toBe(19);
    expect(tasks.size).toBeGreaterThan(5);
    expect(wings.size).toBe(5);
  });
  it('counts days in a row, with today still open', () => {
    const keys = (a: number[]) => a.map((n) => dayKey(day(n)));
    expect(streak([], day(0))).toBe(0);
    expect(streak(keys([0]), day(0))).toBe(1);
    expect(streak(keys([-3, -2, -1]), day(0))).toBe(3);
    expect(streak(keys([-3, -2, -1, 0]), day(0))).toBe(4);
    expect(streak(keys([-4, -3]), day(0))).toBe(0);
  });
});

describe('colours', () => {
  it('have to be earned', () => {
    const w = wingById('kite'), l = LIVERIES[2];
    expect(painted(w, l.id, l.points - 1)).toBe(w);
    expect(painted(w, l.id, l.points).colors).toBe(l.colors);
    expect(painted(w, '', 999)).toBe(w);
    // all of them can be won: 19 sites with 6 challenges, 3 points each
    expect(Math.max(...LIVERIES.map((x) => x.points))).toBeLessThan(19 * 6 * 3 * 0.5);
  });
});
