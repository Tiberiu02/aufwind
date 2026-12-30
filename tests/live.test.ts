import { describe, expect, it } from 'vitest';
import { liveUrl, readLive } from '../src/game/live';
import { siteById } from '../src/game/sites';

const reply = (over = {}, wind = 23, from = 247) => ({
  current: { temperature_2m: 14, dew_point_2m: 4, cloud_cover: 35, cloud_cover_low: 20, shortwave_radiation: 640, ...over },
  hourly: { time: ['2026-07-01T11:00'] as never, wind_speed_800hPa: [wind], wind_direction_800hPa: [from] },
});

describe('weather right now', () => {
  const site = siteById('interlaken');
  it('asks for the wind at the height of the launch', () => {
    const u = new URL(liveUrl(site));
    expect(u.searchParams.get('hourly')).toBe('wind_speed_800hPa,wind_direction_800hPa'); // 1930 m
    expect(u.searchParams.get('elevation')).toBe('1930');
    expect(new URL(liveUrl(siteById('pilat'))).searchParams.get('hourly')).toContain('1000hPa');
  });
  it('turns it into weather to fly in', () => {
    const w = readLive(site, reply(), new Date('2026-07-01T11:00:00Z'));
    expect(w.dark).toBe(false);
    expect(w.cond).toMatchObject({ windSpeed: 23, windDir: 250, base: 3200, dayOfYear: 182, time: 11.5, clouds: true });
    expect(w.cond.thermals).toBeGreaterThan(0.7); expect(w.cond.thermals).toBeLessThan(0.95);
  });
  it('copes with storms, nights and winter', () => {
    const w = readLive(site, reply({ shortwave_radiation: 0, cloud_cover: 0, dew_point_2m: 14 }, 92), new Date('2026-12-30T23:30:00Z'));
    expect(w.wind).toBe(92);
    expect(w.cond.windSpeed).toBe(40);
    expect(w.dark).toBe(true);
    expect(w.cond.time).toBeGreaterThan(7); expect(w.cond.time).toBeLessThan(17);
    expect(w.cond.base).toBe(2100);
    expect(w.cond.thermals).toBe(0);
    expect(() => readLive(site, { ...reply(), hourly: { wind_speed_800hPa: [null] } }, new Date())).toThrow();
  });
});
