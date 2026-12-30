/** Settings and the logbook, kept in the browser. */
import type { QualityName } from '../render/stage';
import type { CameraMode } from './camera';
import type { ChallengeId, Medal } from './challenges';
import { SITES, siteById, type Site } from './sites';
import type { Climbed } from './summits';

export interface Settings {
  quality: 'auto' | QualityName;
  /** What automatic quality has learned about this device, and when, ms. */
  tuned: QualityName | '';
  tunedAt: number;
  /** Pictures a second: as many as the screen shows, or about 60. */
  rate: 'max' | 'save';
  counter: boolean;
  volume: number;
  vario: boolean;
  units: 'metric' | 'feet';
  /** Relaxed flying: no collapses, brakes stop before the stall. */
  relaxed: boolean;
  camera: CameraMode;
  labels: boolean;
  lift: boolean;
  tilt: boolean;
  wing: string;
  site: string;
  traffic: boolean;
  taught: boolean;
  /** Colours of the wing; empty for the maker's. */
  livery: string;
  smoke: boolean;
  /** The list of challenges in the menu is unfolded. */
  challengesOpen: boolean;
  /** For flying with friends. */
  name: string;
}

const DEFAULTS: Settings = {
  quality: 'auto', tuned: '', tunedAt: 0, rate: 'max', counter: false, volume: 0.8, vario: true, units: 'metric', relaxed: true, camera: 'chase', labels: true, lift: false, tilt: false,
  wing: 'kite', site: 'interlaken', traffic: true, taught: false, livery: '', smoke: false, challengesOpen: true, name: '',
};

export interface Best {
  flights: number;
  airtime: number;
  duration: number;
  gain: number;
  distance: number;
  /** Closest landing to the target, m. */
  spot: number | null;
  /** Best time around the turnpoints, s. */
  race: number | null;
}

/** Best result in a challenge and the medal it brought. */
export interface Won {
  best: number;
  medal: Medal;
}

/** One flight in the logbook. */
export interface Entry {
  /** When it ended, ms. */
  at: number;
  site: string;
  name: string;
  wing: string;
  /** Seconds in the air, metres gained, metres over the ground, furthest from launch, cross-country points. */
  time: number;
  gain: number;
  track: number;
  far: number;
  xc: number;
  top: number;
  /** How it ended. */
  end: string;
  medals: Medal[];
  /** The way on the ground: x, z, x, z in tens of metres from the launch. */
  way: number[];
}
const BOOK = 300;

const read = <T>(key: string, fallback: T): T => {
  try {
    const v = localStorage.getItem(key);
    return v ? { ...fallback, ...(JSON.parse(v) as Partial<T>) } : { ...fallback };
  } catch {
    return { ...fallback };
  }
};
const write = (key: string, v: unknown) => {
  try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* private mode: play on without saving */ }
};

export class Store {
  readonly settings: Settings = read('aufwind.settings', DEFAULTS);
  private readonly log: Record<string, Best> = read<Record<string, Best>>('aufwind.log', {});

  private readonly won: Record<string, Partial<Record<ChallengeId, Won>>> = read('aufwind.medals', {});

  medals(site: string): Partial<Record<ChallengeId, Won>> {
    return this.won[site] ?? {};
  }
  /** Keeps a result if it is the best one so far; returns whether it brought a better medal. */
  win(site: string, id: ChallengeId, value: number, medal: Medal, less: boolean): boolean {
    const w = (this.won[site] ??= {}), old = w[id];
    if (old && (less ? value >= old.best : value <= old.best) && medal <= old.medal) return false;
    w[id] = { best: old ? (less ? Math.min(old.best, value) : Math.max(old.best, value)) : value, medal: Math.max(old?.medal ?? 0, medal) as Medal };
    write('aufwind.medals', this.won);
    return medal > (old?.medal ?? 0);
  }
  /** Number of bronze, silver and gold medals, each challenge counted with its best. */
  get medalCount(): [number, number, number] {
    const n: [number, number, number] = [0, 0, 0];
    for (const [id, s] of Object.entries(this.won)) if (!id.startsWith('at:')) for (const w of Object.values(s)) if (w.medal) n[w.medal - 1]++;
    return n;
  }

  /** Bronze counts one, silver two, gold three; they buy colours for the wing. */
  get points(): number {
    const n = this.medalCount;
    return n[0] + 2 * n[1] + 3 * n[2];
  }

  /** All flights, the latest first. */
  readonly book: Entry[] = (() => { try { const a: unknown = JSON.parse(localStorage.getItem('aufwind.book') ?? '[]'); return Array.isArray(a) ? (a as Entry[]).filter((e) => e && Number.isFinite(e.at) && Array.isArray(e.way)) : []; } catch { return []; } })();
  enter(e: Entry) {
    this.book.unshift(e);
    this.book.length = Math.min(this.book.length, BOOK);
    write('aufwind.book', this.book);
  }

  /** Summits flown over, by name and place. */
  readonly climbed: Record<string, Climbed> = read<Record<string, Climbed>>('aufwind.peaks', {});
  climb(key: string, c: Climbed) {
    this.climbed[key] = c;
    write('aufwind.peaks', this.climbed);
  }

  /** Launches the player has found. */
  readonly spots: Site[] = (() => { try { const a: unknown = JSON.parse(localStorage.getItem('aufwind.spots') ?? '[]'); return Array.isArray(a) ? (a as Site[]).filter((s) => s?.launch && s?.landing) : []; } catch { return []; } })();
  addSpot(s: Site) {
    const i = this.spots.findIndex((q) => q.id === s.id);
    if (i >= 0) this.spots.splice(i, 1);
    this.spots.unshift(s);
    this.spots.length = Math.min(this.spots.length, 12);
    write('aufwind.spots', this.spots);
  }
  dropSpot(id: string) {
    const i = this.spots.findIndex((q) => q.id === id);
    if (i >= 0) this.spots.splice(i, 1);
    write('aufwind.spots', this.spots);
  }
  site(id: string): Site {
    return SITES.find((s) => s.id === id) ?? this.spots.find((s) => s.id === id) ?? siteById(id);
  }

  /** Flights of the day, by date. */
  private readonly days: Record<string, Won> = read('aufwind.days', {});
  day(key: string): Won | null {
    return this.days[key] ?? null;
  }
  get flownDays(): string[] {
    return Object.keys(this.days);
  }
  flewDay(key: string, value: number, medal: Medal, less: boolean) {
    const old = this.days[key];
    this.days[key] = old ? { best: less ? Math.min(old.best, value) : Math.max(old.best, value), medal: Math.max(old.medal, medal) as Medal } : { best: value, medal };
    write('aufwind.days', this.days);
  }

  /** The best flight over a course, to fly against. Better: more rings, then less time. */
  ghost(site: string, course: 'race' | 'rings'): { time: number; hits: number; path: string } | null {
    try { return JSON.parse(localStorage.getItem(`aufwind.way.${site}.${course}`) ?? 'null') as never; } catch { return null; }
  }
  keepGhost(site: string, course: 'race' | 'rings', time: number, hits: number, path: string): boolean {
    const old = this.ghost(site, course);
    if (old && (hits < old.hits || (hits === old.hits && time >= old.time))) return false;
    write(`aufwind.way.${site}.${course}`, { time, hits, path });
    return true;
  }

  save() {
    write('aufwind.settings', this.settings);
  }

  best(site: string): Best {
    return this.log[site] ?? { flights: 0, airtime: 0, duration: 0, gain: 0, distance: 0, spot: null, race: null };
  }

  /** Adds a flight; returns which records it broke. */
  record(site: string, f: { duration: number; gain: number; distance: number; spot: number | null; race: number | null }): (keyof Best)[] {
    const b = { ...this.best(site) }, first = b.flights === 0, broke: (keyof Best)[] = [];
    b.flights++;
    b.airtime += f.duration;
    for (const k of ['duration', 'gain', 'distance'] as const) if (f[k] > b[k]) { b[k] = f[k]; if (!first) broke.push(k); }
    if (f.spot !== null && (b.spot === null || f.spot < b.spot)) { if (b.spot !== null) broke.push('spot'); b.spot = f.spot; }
    if (f.race !== null && (b.race === null || f.race < b.race)) { broke.push('race'); b.race = f.race; }
    this.log[site] = b;
    write('aufwind.log', this.log);
    return broke;
  }

  get totals() {
    const v = Object.values(this.log);
    return { flights: v.reduce((s, b) => s + b.flights, 0), airtime: v.reduce((s, b) => s + b.airtime, 0), sites: v.length };
  }
}

export class Units {
  constructor(private readonly s: Settings) {}
  private get ft() {
    return this.s.units === 'feet';
  }
  alt(m: number) {
    return this.ft ? Math.round(m * 3.28084) : Math.round(m);
  }
  get altUnit() {
    return this.ft ? 'ft' : 'm';
  }
  altText(m: number) {
    const v = this.alt(m);
    return `${Math.abs(v) < 10000 ? v : v.toLocaleString('en')} ${this.altUnit}`;
  }
  speed(ms: number) {
    return Math.round(this.ft ? ms * 2.23694 : ms * 3.6);
  }
  get speedUnit() {
    return this.ft ? 'mph' : 'km/h';
  }
  vario(ms: number) {
    const v = this.ft ? ms * 196.85 : ms;
    const t = this.ft ? String(Math.abs(Math.round(v / 10) * 10)) : Math.abs(v).toFixed(1);
    return `${Number(t) === 0 ? '' : v > 0 ? '+' : '−'}${t}`;
  }
  get varioUnit() {
    return this.ft ? 'ft/min' : 'm/s';
  }
  /** A rate of climb or sink without its sign, with the unit. */
  rate(ms: number) {
    return `${this.vario(ms).replace(/^[+−]/, '')} ${this.varioUnit}`;
  }
  /** Short distances, where the decimetres count. */
  near(m: number) {
    return this.ft ? `${Math.round(m * 3.28084)} ft` : `${m < 10 ? +m.toFixed(1) : Math.round(m)} m`;
  }
  /** Written text with its metres and kilometres turned into the player's units. */
  prose(t: string) {
    if (!this.ft) return t;
    return t.replace(/(\d+(?:\.\d+)?) (m|metres|km|kilometres)\b/g, (_, n: string, unit: string) => {
      if (unit[0] === 'k') return `${(Number(n) / 1.60934).toFixed(1)} ${unit === 'km' ? 'mi' : 'miles'}`;
      const v = Number(n) * 3.28084, step = v >= 1000 ? 100 : v >= 100 ? 10 : v >= 20 ? 5 : 1;
      return `${Math.round(v / step) * step} ${unit === 'm' ? 'ft' : 'feet'}`;
    });
  }
  dist(m: number) {
    if (this.ft) return m < 300 ? `${Math.round(m * 3.28084)} ft` : `${(m / 1609.34).toFixed(1)} mi`;
    return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`;
  }
}
