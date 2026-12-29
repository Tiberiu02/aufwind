import { describe, expect, it } from 'vitest';
import { toIgc } from '../src/game/igc';
import { SITES } from '../src/game/sites';
import { GeoFrame } from '../src/world/geo';

describe('flight recorder file', () => {
  const site = SITES[0], geo = new GeoFrame(site.launch), p = geo.toLocal(site.launch);
  const track = [0, 1, 61].map((t) => ({ t, x: p.x, y: 1930.4 + t, z: p.z, climb: 0 }));
  const lines = toIgc(site, geo, track, 'Kite', 13, new Date(2026, 6, 15)).trimEnd().split('\r\n');

  it('starts with a manufacturer record and the date', () => {
    expect(lines[0]).toMatch(/^AXXX/);
    expect(lines).toContain('HFDTEDATE:150726,01');
  });
  it('writes one valid fix per track point', () => {
    const b = lines.filter((l) => l.startsWith('B'));
    expect(b).toHaveLength(3);
    for (const l of b) expect(l).toMatch(/^B\d{6}\d{7}[NS]\d{8}[EW]A\d{10}$/);
    const lat = Number(b[0].slice(7, 9)) + Number(b[0].slice(9, 14)) / 60000;
    expect(lat).toBeCloseTo(site.launch.lat, 3);
    expect(Number(b[2].slice(25, 30))).toBe(1991);
  });
});

describe('sites', () => {
  it('have unique ids, plausible coordinates and a glide that works', () => {
    expect(new Set(SITES.map((s) => s.id)).size).toBe(SITES.length);
    for (const s of SITES) {
      const g = new GeoFrame(s.launch), l = g.toLocal(s.landing), drop = s.launch.altitude - s.landing.altitude;
      expect(drop, s.id).toBeGreaterThan(50);
      expect(Math.hypot(l.x, l.z) / drop, s.id).toBeLessThan(6);
      expect(s.launch.heading).toBeLessThan(360);
    }
  });
});
