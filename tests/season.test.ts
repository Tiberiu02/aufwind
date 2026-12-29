import { describe, expect, it } from 'vitest';
import { conditionsOn } from '../src/game/conditions';
import { SITES, siteById } from '../src/game/sites';
import { dateText, daylight, hours, seasonAt } from '../src/world/season';

const alps = { lat: 46.7, snow: [650, 3300] as [number, number] };

describe('seasons', () => {
  it('moves the snow line up in summer and down in winter', () => {
    const line = (d: number) => seasonAt(alps, d).line;
    expect(line(46)).toBeCloseTo(650, -1);
    expect(line(229)).toBeCloseTo(3300, -1);
    expect(line(105)).toBeGreaterThan(1100); expect(line(105)).toBeLessThan(1600); // mid-April
    expect(line(319)).toBeGreaterThan(1700); expect(line(319)).toBeLessThan(2300); // mid-November
    expect(seasonAt(alps, 200).amount).toBe(0); // the photos are from summer
    expect(seasonAt(alps, 32).amount).toBe(1);
    expect(seasonAt({ lat: 21 }, 32).amount).toBe(0);
  });
  it('colours the trees in October and strips them by December', () => {
    expect(seasonAt(alps, 291).gold).toBeGreaterThan(0.9);
    expect(seasonAt(alps, 291).bare).toBe(0);
    expect(seasonAt(alps, 350)).toMatchObject({ gold: 0, bare: 1 });
    expect(seasonAt(alps, 32).bare).toBe(1);
    expect(seasonAt(alps, 150)).toMatchObject({ gold: 0, bare: 0 });
  });
  it('knows how long the days are', () => {
    const [a, b] = daylight(46.7, 172), [c, d] = daylight(46.7, 355);
    expect(b - a).toBeGreaterThan(15.3); expect(b - a).toBeLessThan(16);
    expect(d - c).toBeGreaterThan(8); expect(d - c).toBeLessThan(8.7);
    const [f, t] = hours(46.7, 355);
    expect(f).toBeGreaterThan(7); expect(t).toBeLessThan(17.2);
    expect(dateText(32)).toBe('1 February');
    expect(dateText(365)).toBe('31 December');
  });
  it('gives flyable weather everywhere all year', () => {
    for (const s of SITES) for (let day = 1; day < 366; day += 7) {
      const c = conditionsOn(s, day);
      expect(c.base).toBeGreaterThan(s.launch.altitude + 100);
      expect(c.thermals).toBeGreaterThanOrEqual(0); expect(c.thermals).toBeLessThan(1.5);
      const [a, b] = hours(s.launch.lat, day);
      expect(c.time).toBeGreaterThanOrEqual(a); expect(c.time).toBeLessThanOrEqual(b);
    }
    const v = siteById('verbier');
    expect(conditionsOn(v, 32).thermals).toBeLessThan(v.conditions.thermals * 0.45);
    expect(conditionsOn(v, v.conditions.day)).toMatchObject({ thermals: v.conditions.thermals, base: v.conditions.base });
  });
});
