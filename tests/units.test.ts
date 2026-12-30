import { describe, expect, it } from 'vitest';
import { Units, type Settings } from '../src/game/store';
import { clock } from '../src/ui/dom';
import { SITES } from '../src/game/sites';

const m = new Units({ units: 'metric' } as Settings), f = new Units({ units: 'feet' } as Settings);

describe('units', () => {
  it('writes rates without their sign', () => {
    expect(m.rate(-1.14)).toBe('1.1 m/s');
    expect(f.rate(1.14)).toBe('220 ft/min');
  });
  it('gives decimetres only close to the target', () => {
    expect([m.near(3.42), m.near(2), m.near(23.4), f.near(8)]).toEqual(['3.4 m', '2 m', '23 m', '26 ft']);
  });
  it('separates the thousands of long numbers only', () => {
    expect([m.altText(1930), f.altText(4158)]).toEqual(['1930 m', '13,642 ft']);
  });
  it('turns the numbers in a text into the units of the player', () => {
    const t = 'Leave the ridge with at least 1200 m on the altimeter, 5.2 km away, 12 m above the ground, 1700 metres of height.';
    expect(m.prose(t)).toBe(t);
    expect(f.prose(t)).toBe('Leave the ridge with at least 3900 ft on the altimeter, 3.2 mi away, 40 ft above the ground, 5600 feet of height.');
    for (const s of SITES) expect(f.prose(s.blurb + s.tip)).not.toMatch(/\d (m|metres|km)\b/);
  });
  it('rounds the time of day to the minute, also over the hour', () => {
    expect([clock(12.9999), clock(9.25), clock(8)]).toEqual(['13:00', '9:15', '8:00']);
  });
});
