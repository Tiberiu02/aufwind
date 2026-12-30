import { describe, expect, it } from 'vitest';
import { Summits, type Climbed } from '../src/game/summits';

const geo = { toLatLon: (x: number, z: number) => ({ lat: 46 - z / 111000, lon: 8 + x / 77000 }) };
const setup = () => {
  const climbed: Record<string, Climbed> = {}, book = { climbed, climb: (k: string, c: Climbed) => { climbed[k] = c; } };
  const labels = [
    { kind: 'peak', name: 'Horn', x: 0, z: 0, ele: 2000 }, { kind: 'peak', name: 'Horn', x: 300, z: 0, ele: 2000 }, // the same one from another map tile
    { kind: 'place', name: 'Dorf', x: 500, z: 0, ele: 0 }, { kind: 'peak', name: 'Stock', x: 4000, z: 0, ele: 2400 },
  ];
  return { book, labels, make: () => new Summits(labels, () => 1500, geo, book) };
};

describe('summits', () => {
  it('collects a mountain once and only from above and near', () => {
    const { make, book } = setup(), s = make();
    expect(s.update(1, [0, 1990, 0], true)).toBeNull(); // below the top
    expect(s.update(1, [900, 2100, 0], true)).toBeNull(); // too far beside
    expect(s.update(1, [0, 3200, 0], true)).toBeNull(); // far above
    expect(s.update(1, [100, 2100, 50], false)).toBeNull(); // standing
    const hit = s.update(1, [100, 2100, 50], true);
    expect(hit?.summit.name).toBe('Horn');
    expect(hit?.fresh).toBe(true);
    expect(s.update(1, [100, 2100, 50], true)).toBeNull();
    expect(Object.values(book.climbed).map((c) => c.name)).toEqual(['Horn']);
    expect(s.all.map((x) => x.name)).toEqual(['Horn', 'Stock']);
  });
  it('knows on the next flight what is already collected', () => {
    const { make, book } = setup();
    make().update(1, [0, 2100, 0], true);
    const again = make();
    const hit = again.update(1, [0, 2100, 0], true);
    expect(hit?.fresh).toBe(false);
    expect(again.owns('Horn', 10, 10)).toBe(true);
    expect(again.owns('Stock', 4000, 0)).toBe(false);
    expect(Object.keys(book.climbed)).toHaveLength(1);
  });
});
