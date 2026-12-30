/** The weather a site usually has, and how that changes over the year. */
import { clamp } from '../core/math';
import type { Conditions } from '../sim/weather';
import { hours } from '../world/season';
import type { Site } from './sites';

export function defaultConditions(site: Site): Conditions {
  const c = site.conditions;
  return { windDir: c.windDir, windSpeed: c.windSpeed, thermals: c.thermals, base: c.base, time: c.time, dayOfYear: c.day, turbulence: 1, clouds: true };
}

/** What the weather is usually like there at another time of the year: less sun, weaker thermals, lower clouds. */
export function conditionsOn(site: Site, day: number): Conditions {
  const c = defaultConditions(site), sun = (d: number) => 0.5 + 0.5 * Math.cos((2 * Math.PI * (d - (site.launch.lat < 0 ? 355 : 180))) / 365.25);
  c.dayOfYear = day;
  if (Math.abs(site.launch.lat) > 30) {
    const k = clamp((0.2 + 0.8 * sun(day)) / (0.2 + 0.8 * sun(site.conditions.day)), 0.15, 1.25);
    if (!site.coastal) c.thermals = Math.round(c.thermals * k * 20) / 20;
    c.base = Math.max(Math.ceil((site.launch.altitude + 350) / 50) * 50, Math.round((c.base - 900 * Math.max(0, sun(site.conditions.day) - sun(day))) / 50) * 50);
  }
  const [a, b] = hours(site.launch.lat, day);
  c.time = clamp(Math.round(4 * Math.min(c.time, 12.5 + 4 * sun(day))) / 4, a, b);
  return c;
}

/** A sea of fog fills the valleys, as on quiet days between October and February: sun above, grey below. */
export function fogDay(site: Site, day = 325): Conditions {
  const c = conditionsOn(site, day), top = clamp(1050, site.landing.altitude + 170, site.launch.altitude - 330);
  return { ...c, fog: Math.round(top / 25) * 25, thermals: 0.1, windSpeed: Math.min(5, c.windSpeed), clouds: false };
}

/** Is there room for a sea of fog between landing and launch? */
export const canFog = (site: Site) => !!site.snow && !site.coastal && site.snow[0] < 1000 && site.launch.altitude - site.landing.altitude > 600;
