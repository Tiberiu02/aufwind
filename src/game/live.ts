/** The weather at a site as it is at this moment, from Open-Meteo. Only the coordinates of the site are sent. */
import { clamp } from '../core/math';
import type { Conditions } from '../sim/weather';
import { hours } from '../world/season';
import { conditionsOn } from './conditions';
import type { Site } from './sites';

/** Pressure levels the service knows, hPa. */
const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700, 600];
const pressure = (h: number) => 1013.25 * (1 - 2.25577e-5 * h) ** 5.25588;
const nearest = (p: number) => LEVELS.reduce((a, b) => (Math.abs(b - p) < Math.abs(a - p) ? b : a));

export interface Live {
  cond: Conditions;
  temperature: number;
  /** Real wind at the height of the launch, km/h; the game stops at 40. */
  wind: number;
  cloud: number;
  dark: boolean;
}

interface Reply {
  current: { temperature_2m: number; dew_point_2m: number; cloud_cover: number; cloud_cover_low: number; shortwave_radiation: number };
  hourly: Record<string, (number | null)[]>;
}

export function liveUrl(site: Site) {
  const { lat, lon, altitude } = site.launch, L = nearest(pressure(altitude + 50));
  return `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}&elevation=${Math.round(altitude)}&timezone=GMT&forecast_hours=1`
    + `&current=temperature_2m,dew_point_2m,cloud_cover,cloud_cover_low,shortwave_radiation&hourly=wind_speed_${L}hPa,wind_direction_${L}hPa`;
}

export function readLive(site: Site, r: Reply, now: Date): Live {
  const pick = (k: string) => { const e = Object.entries(r.hourly).find(([n]) => n.startsWith(k)); const v = e?.[1][0]; if (typeof v !== 'number') throw new Error('no wind'); return v; };
  const c = r.current, wind = pick('wind_speed'), from = pick('wind_direction');
  const start = Date.UTC(now.getUTCFullYear(), 0, 1), day = Math.min(365, Math.floor((now.getTime() - start) / 86400000) + 1);
  const solar = (((now.getUTCHours() + now.getUTCMinutes() / 60 + site.launch.lon / 15) % 24) + 24) % 24, [first, last] = hours(site.launch.lat, day), dark = solar < first - 0.25 || solar > last;
  const cond = conditionsOn(site, day);
  cond.time = Math.round(clamp(dark ? (solar < 12 ? first + 0.5 : last - 0.75) : solar, first, last) * 4) / 4;
  cond.windSpeed = Math.round(clamp(wind, 0, 40));
  cond.windDir = (Math.round(from / 10) * 10) % 360;
  // cumulus begin where air from the ground has cooled to its dew point: 125 m up for every degree in between
  cond.base = Math.round(clamp(site.launch.altitude + 125 * Math.max(0, c.temperature_2m - c.dew_point_2m), site.launch.altitude + 150, 4800) / 50) * 50;
  const sun = clamp(c.shortwave_radiation / 720, 0, 1.2) * (1 - 0.4 * (c.cloud_cover_low / 100));
  cond.thermals = Math.round(clamp(site.coastal ? Math.min(sun, site.conditions.thermals * 1.3) : sun, 0, 1.2) * 20) / 20;
  cond.clouds = c.cloud_cover > 8;
  return { cond, temperature: c.temperature_2m, wind, cloud: c.cloud_cover, dark };
}

export async function fetchLive(site: Site, now = new Date()): Promise<Live> {
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), 7000);
  try {
    const r = await fetch(liveUrl(site), { signal: stop.signal });
    if (!r.ok) throw new Error(String(r.status));
    return readLive(site, (await r.json()) as Reply, now);
  } finally { clearTimeout(t); }
}
