/** One flight a day, the same for everyone: a site, a wing, a kind of weather and a challenge, drawn from the date. */
import { clamp, hashString, rng } from '../core/math';
import { WINGS, type WingSpec } from '../sim/wings';
import type { Conditions } from '../sim/weather';
import { challengesFor, soaring, type Challenge, type ChallengeId } from './challenges';
import { SITES, type Site } from './sites';
import { canFog, conditionsOn, fogDay } from './conditions';

export interface Daily {
  /** Local date, 2026-12-30. */
  key: string;
  site: Site;
  wing: WingSpec;
  challenge: Challenge;
  cond: Conditions;
  /** What is special about the weather. */
  weather: string;
}

export const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function dailyFor(d: Date): Daily {
  const key = dayKey(d), R = rng(hashString(`aufwind ${key}`)), pick = <T>(a: readonly T[]) => a[Math.floor(R() * a.length)];
  for (let i = 0; i < 5; i++) R();
  // Never the same site two days running: walk through a shuffled list that changes with every round.
  const day = Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000), round = Math.floor(day / SITES.length), S = rng(hashString(`round ${round}`)), order = SITES.map((s) => ({ s, k: S() })).sort((a, b) => a.k - b.k);
  const site = order[day % SITES.length].s, c = site.conditions, soar = soaring(site), height = site.launch.altitude - site.landing.altitude;
  const kinds: ChallengeId[] = soar ? ['rings', 'low', 'climb', 'spot', 'race'] : ['rings', 'rings', 'race', 'spot', 'climb', height > 800 ? 'tricks' : 'race'];
  const id = pick(kinds), wing = pick(WINGS.filter((w) => !(soar && (w.id === 'falcon' || w.id === 'pelican'))));
  let cond: Conditions = { windDir: c.windDir, windSpeed: c.windSpeed, thermals: c.thermals, base: c.base, time: c.time, dayOfYear: c.day, turbulence: 1, clouds: true };
  const kindOfDay = id === 'climb' && !soar ? pick(['typical', 'strong'] as const) : pick(['typical', 'evening', 'morning', 'strong', 'windy', ...(site.snow && site.snow[0] < site.launch.altitude - 300 ? (['winter', 'autumn'] as const) : []), ...(canFog(site) && id !== 'spot' ? (['fog'] as const) : [])] as const);
  let weather = 'a typical day';
  if (kindOfDay === 'evening') { cond.time = 19; if (!soar) { cond.thermals = Math.min(cond.thermals, 0.25); cond.windSpeed = Math.min(cond.windSpeed, 7); } weather = 'evening light'; }
  else if (kindOfDay === 'morning') { cond.time = 8; if (!soar) { cond.thermals = Math.min(cond.thermals, 0.15); cond.windSpeed = Math.min(cond.windSpeed, 5); } weather = 'early morning'; }
  else if (kindOfDay === 'strong') { cond.thermals = clamp(cond.thermals + 0.35, 0, 1.3); cond.base += 250; weather = soar ? 'warm afternoon' : 'strong thermals'; }
  else if (kindOfDay === 'winter') { cond = conditionsOn(site, 32); weather = 'winter'; }
  else if (kindOfDay === 'autumn') { cond = conditionsOn(site, 291); weather = 'golden autumn'; }
  else if (kindOfDay === 'fog') { cond = fogDay(site); weather = 'sea of fog'; }
  else if (kindOfDay === 'windy') { cond.windSpeed += soar ? 4 : 7; weather = 'a windy day'; }
  return { key, site, wing, challenge: challengesFor(site).find((x) => x.id === id)!, cond, weather };
}

/** Days in a row up to today, or up to yesterday while today's flight is still to come. */
export function streak(days: readonly string[], today: Date): number {
  const have = new Set(days), d = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12);
  if (!have.has(dayKey(d))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (have.has(dayKey(d))) { n++; d.setDate(d.getDate() - 1); }
  return n;
}
