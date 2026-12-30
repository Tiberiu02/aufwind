/** Signpost menu, site sheet, pause, settings and the flight report. */
import { clamp } from '../core/math';
import { dailyFor, streak, type Daily } from '../game/daily';
import type { Duel } from '../game/duel';
import { fetchLive } from '../game/live';
import { LIVERIES } from '../game/liveries';
import { MEDALS, challengesFor, soaring, type Challenge, type Medal } from '../game/challenges';
import type { Session } from '../game/session';
import { SITES, type Site } from '../game/sites';
import type { Best, Settings, Store, Units } from '../game/store';
import { XC_NAMES, type XcFlight } from '../game/xc';
import type { World } from '../game/world';
import { canFog, conditionsOn, defaultConditions, fogDay } from '../game/conditions';
import { dateText, hours, seasonAt } from '../world/season';
import type { Conditions } from '../sim/weather';
import { WINGS } from '../sim/wings';
import { ELEVATION, FOREST, IMAGERY, VECTOR } from '../world/sources';
import { ICON, alone, calm, clock, compass, duration, h, svg } from './dom';
import { MapView, climbColor } from './map';

/** What the colours of the signs mean. */
const LEVELS = ['Relaxed', 'Moderate', 'Demanding'];
/** Place and country, as far as they are known. */
const where = (s: Site) => [s.place, s.country].filter(Boolean).join(', ');

export const thermalWord = (t: number) => (t < 0.05 ? 'no thermals' : t < 0.45 ? 'weak thermals' : t < 0.85 ? 'good thermals' : t < 1.2 ? 'strong thermals' : 'rough thermals');

export interface MenuHooks {
  select(site: Site): void;
  weather(c: Conditions): void;
  fly(mode: 'free' | 'lesson' | 'race' | 'rings' | 'climb'): void;
  /** Choose a launch on the map of the world. */
  own(): void;
  /** Another wing or other colours were chosen. */
  glider(): void;
  /** Fly with friends, and what is shown about them once there is a group. */
  friends(): void;
  group(): HTMLElement | null;
  settings(): void;
  credits(): void;
  book(): void;
}

// ------------------------------------------------------------------------ menu

export class Menu {
  readonly root: HTMLElement;
  private readonly boards = new Map<string, HTMLElement>();
  private readonly sheet: HTMLElement;
  private readonly post: HTMLElement;
  private readonly count: HTMLElement;
  private readonly log: HTMLElement;
  private readonly today: HTMLElement;
  private readonly mine: HTMLElement;
  /** The flight of the day, while it is chosen. */
  day: Daily | null = null;
  /** A friend's flight to beat, while it is chosen. */
  duel: Duel | null = null;
  private site: Site = SITES[0];
  private cond: Conditions = defaultConditions(SITES[0]);
  private profile: HTMLCanvasElement | null = null;
  private status: HTMLElement | null = null;

  constructor(parent: HTMLElement, private readonly store: Store, private readonly units: Units, private readonly hooks: MenuHooks) {
    const board = (this.board = (s: Site) => {
      const b = h('button', { class: `board ${s.own ? 'own' : `l${s.level}`}`, title: s.own ? undefined : LEVELS[s.level - 1], 'data-id': s.id, onclick: () => { const again = s === this.site && !this.day && !this.duel; this.pick(s); this.root.classList.add('open'); if (again) this.sheet.querySelector<HTMLElement>('.go')!.focus({ preventScroll: true }); } }, // the second time it leads on to the flight
        h('span', { class: 'face' }, h('span', { class: 'nm' }, s.name), h('span', { class: 'pl' }, s.swiss ? s.place || 'Switzerland' : where(s)), h('span', { class: 'al' }, units.altText(s.launch.altitude)), h('span', { class: 'dots' })));
      this.boards.set(s.id, b);
      return b;
    });
    this.mine = h('div', { class: 'mine' }, ...store.spots.map(board));
    this.today = h('button', { class: 'board today', onclick: () => { this.pickDay(); this.root.classList.add('open'); } });
    this.post = h('nav', { class: 'post', 'aria-label': 'Flying sites' },
      h('div', { class: 'plate title' }, h('h1', {}, 'Aufwind'), h('p', {}, 'Paragliding over the real Alps, and beyond'), this.count = h('p', { class: 'count', hidden: true }), this.log = h('button', { class: 'plain', hidden: true, onclick: () => hooks.book() }),
        h('button', { class: 'tool gear', 'aria-label': 'Settings', onclick: () => hooks.settings() }, svg(ICON.gear))),
      this.today,
      h('h2', { class: 'plate' }, 'Switzerland'), ...SITES.filter((s) => s.swiss).map(board),
      h('h2', { class: 'plate' }, 'Further afield'), ...SITES.filter((s) => !s.swiss).map(board),
      h('h2', { class: 'plate' }, 'Anywhere'), h('button', { class: 'board own pick', onclick: () => hooks.own() }, h('span', { class: 'face' }, h('span', { class: 'nm' }, 'Your own launch'), h('span', { class: 'pl' }, 'Pick any mountain on the map'), h('span', { class: 'al' }, ''), h('span', { class: 'dots' }))), this.mine,
      h('div', { class: 'plate legend' }, ...LEVELS.map((t, i) => h('p', {}, h('i', { class: `k l${i + 1}` }), t.toLowerCase()))));
    // On phones the sheet slides up over the list; a tap on the view above it sends it back.
    this.sheet = h('section', { class: 'sheet', 'aria-label': 'Flight', onclick: (e: MouseEvent) => { if (e.target === this.sheet && e.clientY < this.sheet.getBoundingClientRect().top) this.root.classList.remove('open'); } });
    this.root = h('main', { class: 'menu' },
      h('div', { class: 'scroll' }, this.post), this.sheet,
      h('div', { class: 'corner' },
        h('button', { class: 'tool', 'aria-label': 'Settings', title: 'Settings', onclick: () => hooks.settings() }, svg(ICON.gear)),
        h('button', { class: 'text', onclick: () => hooks.credits() }, 'About and credits')));
    parent.append(this.root);
  }

  private readonly board: (s: Site) => HTMLElement;
  /** A launch found on the map gets its own sign. */
  addOwn(s: Site) {
    this.store.addSpot(s);
    this.boards.get(s.id)?.remove();
    this.mine.prepend(this.board(s));
    for (const [id, b] of this.boards) if (id.startsWith('at:') && !this.store.spots.some((q) => q.id === id)) { b.remove(); this.boards.delete(id); }
    this.pick(s);
    this.root.classList.add('open');
  }

  private removeOwn(s: Site) {
    this.store.dropSpot(s.id);
    this.boards.get(s.id)?.remove();
    this.boards.delete(s.id);
    this.pick(SITES[0]);
    this.root.classList.remove('open');
  }

  get conditions() {
    return this.cond;
  }

  pick(site: Site, tell = true) {
    const changed = site !== this.site || !!this.day || !!this.duel;
    this.site = site;
    this.day = this.duel = null;
    if (changed || !tell) this.cond = defaultConditions(site);
    this.mark();
    this.render();
    if (tell && changed) this.hooks.select(site);
  }

  pickDay(tell = true) {
    const d = dailyFor(new Date());
    if (tell && this.day?.key === d.key) return;
    this.day = d;
    this.duel = null;
    this.site = d.site;
    this.cond = { ...d.cond };
    this.mark();
    this.render();
    if (tell) this.hooks.select(d.site);
  }

  pickDuel(site: Site, d: Duel, tell = true) {
    this.day = null;
    this.duel = d;
    this.site = site;
    this.cond = { ...d.cond };
    this.mark();
    this.render();
    this.root.classList.add('open');
    if (tell) this.hooks.weather({ ...this.cond });
  }

  /** A place in a certain weather, as a group of friends has it. */
  pickAir(site: Site, c: Conditions) {
    const there = site === this.site && !this.day && !this.duel;
    this.day = this.duel = null;
    this.site = site;
    this.cond = { ...c };
    this.mark();
    this.render();
    this.root.classList.add('open');
    if (there) this.hooks.weather({ ...this.cond }); else this.hooks.select(site);
  }

  private mark() {
    const on = (b: HTMLElement, v: boolean) => { b.classList.toggle('on', v); b.setAttribute('aria-current', String(v)); };
    for (const [id, b] of this.boards) on(b, !this.day && id === this.site.id);
    on(this.today, !!this.day);
  }

  /** On phones: the sheet of a site lies over the list. */
  get over() {
    return this.root.classList.contains('open') && !!this.sheet.querySelector<HTMLElement>('.back')?.offsetParent;
  }

  show(v: boolean) {
    this.root.hidden = !v;
    if (!v) return;
    this.render();
    const b = this.day ? this.today : this.boards.get(this.site.id);
    b?.scrollIntoView({ block: 'nearest' });
    b?.focus({ preventScroll: true }); // back from a flight, the keyboard starts here
  }

  /** Draws the sheet again, say after the units changed. */
  refresh() {
    this.render();
  }

  /** Width covered by the panels, so that the view can centre on what is left. */
  covered() {
    if (innerWidth < 760) return { left: 0, right: 0 };
    return { left: this.post.getBoundingClientRect().right, right: innerWidth - this.sheet.getBoundingClientRect().left };
  }

  /** Heights and medals on the signposts, and all medals together. */
  private medals() {
    for (const [id, b] of this.boards) {
      const got = Object.values(this.store.medals(id)).map((w) => w.medal).filter((m) => m > 0).sort((p, q) => q - p);
      b.querySelector('.al')!.textContent = this.units.altText(this.store.site(id).launch.altitude); // the units may have changed
      b.querySelector('.dots')!.replaceChildren(...got.map((m) => h('i', { class: `medal m${m}` })));
    }
    const d = dailyFor(new Date()), got = this.store.day(d.key), row = streak(this.store.flownDays, new Date());
    this.today.replaceChildren(h('span', { class: 'face' }, h('span', { class: 'nm' }, 'Flight of the day'), h('span', { class: 'pl' }, `${d.site.name}, ${d.challenge.name.toLowerCase()}`), h('span', { class: 'al' }, row > 1 ? `${row} days` : ''), h('span', { class: 'dots' }, got?.medal ? h('i', { class: `medal m${got.medal}` }) : null)));
    const n = this.store.medalCount, flown = this.store.book.length;
    this.log.hidden = !flown;
    this.log.textContent = `Logbook, ${flown} ${flown === 1 ? 'flight' : 'flights'}`;
    const tops = Object.keys(this.store.climbed).length;
    this.count.hidden = !(n[0] + n[1] + n[2] + tops);
    this.count.replaceChildren(...[2, 1, 0].filter((k) => n[k]).map((k) => h('span', {}, h('i', { class: `medal m${k + 1}` }), `${n[k]} ${MEDALS[k + 1].toLowerCase()}`)), ...(tops ? [h('span', {}, h('i', { class: 'medal peak' }), `${tops} ${tops === 1 ? 'summit' : 'summits'}`)] : []));
  }

  private changed() {
    this.hooks.weather({ ...this.cond });
    this.summary();
  }

  /** Parts of the sheet that are unfolded. */
  private readonly folds = new Set<string>();
  private sum: HTMLElement | null = null;
  /** Buttons for kinds of weather, and what they stand for. */
  private readonly presets: [HTMLElement, Conditions][] = [];
  private summary() {
    for (const [b, made] of this.presets) { const on = (Object.keys({ ...made, ...this.cond }) as (keyof Conditions)[]).every((k) => made[k] === this.cond[k]); b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    const c = this.cond, u = this.units;
    const s = this.site, w = seasonAt({ lat: s.launch.lat, snow: s.snow }, c.dayOfYear), snow = w.amount > 0.5 && w.line < s.launch.altitude + 900 ? `, snow from ${u.altText(Math.round(w.line / 50) * 50)}` : '';
    if (this.sum) this.sum.textContent = `${dateText(c.dayOfYear)}, ${clock(c.time)}, ${c.windSpeed ? `wind ${compass(c.windDir)} ${u.speed(c.windSpeed / 3.6)} ${u.speedUnit}` : 'no wind'}, ${thermalWord(c.thermals)}, ${c.fog ? `fog up to ${u.altText(c.fog)}` : `cloud base ${u.altText(c.base)}`}${snow}`;
  }

  /** Sheet for the flight of the day: nothing to choose, just go. */
  private renderDay(d: Daily) {
    const { store, units: u } = this, c = d.challenge, got = store.day(d.key), n = streak(store.flownDays, new Date()), s = d.site;
    this.sum = h('p', { class: 'sum' });
    this.summary();
    this.medals();
    this.status = h('p', { class: 'status', role: 'status' });
    const goals = c.id === 'race' ? 'Three others fly at bronze, silver and gold pace.' : `Bronze ${c.less ? 'within' : 'from'} ${resultText(c, c.levels[0], u)}, silver ${resultText(c, c.levels[1], u)}, gold ${resultText(c, c.levels[2], u)}.`;
    this.sheet.replaceChildren(
      h('button', { class: 'tool back', 'aria-label': 'Back to the list', onclick: () => this.root.classList.remove('open') }, svg(ICON.back)),
      h('div', { class: 'body' },
        h('header', {}, h('h2', {}, 'Flight of the day'), h('p', {}, new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))),
        h('p', { class: 'blurb' }, `Everyone gets the same site, weather, glider and task today. ${n > 1 ? `You have flown ${n} days in a row.` : n === 1 && !got ? 'You flew yesterday. Keep it going.' : 'Tomorrow brings another one.'}`),
        h('dl', { class: 'facts day' },
          h('div', {}, h('dt', {}, 'Site'), h('dd', {}, s.name, h('small', {}, `${s.place}, ${s.country}`))),
          h('div', {}, h('dt', {}, 'Task'), h('dd', {}, c.name, h('small', {}, `${u.prose(c.how)}. ${goals}`))),
          h('div', {}, h('dt', {}, 'Weather'), h('dd', {}, d.weather[0].toUpperCase() + d.weather.slice(1), h('small', {}, this.sum))),
          h('div', {}, h('dt', {}, 'Glider'), h('dd', {}, d.wing.name, h('small', {}, d.wing.blurb))),
          got ? h('div', {}, h('dt', {}, 'Your best'), h('dd', {}, h('i', { class: `medal m${got.medal}` }), got.best < 1e8 ? resultText(c, got.best, u) : 'Not finished yet')) : null),
        h('figure', {}, this.profile, h('figcaption', {}, `Launch ${u.altText(s.launch.altitude)}, landing ${s.landing.name} ${u.altText(s.landing.altitude)}`)),
        h('p', { class: 'tip' }, h('b', {}, 'Local knowledge '), u.prose(s.tip))),
      h('footer', {},
        h('button', { class: 'go', onclick: () => this.hooks.fly(c.course ? (c.id as 'rings' | 'race') : 'free') }, 'Fly'),
        h('button', { class: 'plain', onclick: () => this.pick(s) }, 'Choose weather and glider yourself'),
        this.status));
  }

  /** Sheet for a friend's challenge. */
  private renderDuel(d: Duel) {
    const s = this.site, u = this.units, w = WINGS.find((x) => x.id === d.wing)!, what = d.course === 'rings' ? `${d.hits} rings in ${duration(d.time)}` : `the race in ${duration(d.time)}`;
    this.sum = h('p', { class: 'sum' });
    this.summary();
    this.medals();
    this.status = h('p', { class: 'status', role: 'status' });
    this.sheet.replaceChildren(
      h('button', { class: 'tool back', 'aria-label': 'Back to the list', onclick: () => this.root.classList.remove('open') }, svg(ICON.back)),
      h('div', { class: 'body' },
        h('header', {}, h('h2', {}, 'Beat this flight'), h('p', {}, `${s.name}${where(s) ? `, ${where(s)}` : ''}`)),
        h('p', { class: 'blurb' }, `A friend flew ${what}. Their glider comes along as a pale ghost, in the same weather and with the same wing.`),
        h('dl', { class: 'facts day' },
          h('div', {}, h('dt', {}, 'To beat'), h('dd', {}, d.course === 'rings' ? `${d.hits} rings, ${duration(d.time)}` : duration(d.time), h('small', {}, d.course === 'rings' ? 'More rings win; with the same number the faster flight.' : 'Around two turnpoints to the landing field.'))),
          h('div', {}, h('dt', {}, 'Weather'), h('dd', {}, h('small', {}, this.sum))),
          h('div', {}, h('dt', {}, 'Glider'), h('dd', {}, w.name, h('small', {}, w.blurb)))),
        h('figure', {}, this.profile, h('figcaption', {}, `Launch ${u.altText(s.launch.altitude)}, landing ${s.landing.name} ${u.altText(s.landing.altitude)}`))),
      h('footer', {},
        h('button', { class: 'go', onclick: () => this.hooks.fly(d.course) }, 'Fly'),
        h('button', { class: 'plain', onclick: () => this.pick(s) }, 'Fly here without it'),
        this.status));
  }

  private drawn = '';
  /** Draws the sheet. The same one drawn again keeps its place, its focus and its profile. */
  private render() {
    const key = this.day ? 'day' : `${this.duel ? 'duel ' : ''}${this.site.id}`, same = key === this.drawn, { sheet } = this;
    const parts = () => [...sheet.querySelectorAll<HTMLElement>('button, summary, input')], at = same ? parts().indexOf(document.activeElement as HTMLElement) : -1, top = same ? sheet.querySelector('.body')!.scrollTop : 0;
    this.drawn = key;
    if (!same) this.profile = null;
    this.profile ??= h('canvas', { class: 'profile', width: 760, height: 190, role: 'img', 'aria-label': `Terrain between ${this.site.launch.name} and ${this.site.landing.name}` });
    if (this.day) this.renderDay(this.day); else if (this.duel) this.renderDuel(this.duel); else this.renderSite();
    const body = sheet.querySelector('.body')!;
    body.scrollTop = top;
    body.classList.toggle('fresh', !same);
    if (at >= 0) parts()[at]?.focus({ preventScroll: true });
  }

  private renderSite() {
    const { site: s, units: u, store } = this, set = store.settings, c = this.cond, b = store.best(s.id);
    this.sum = h('p', { class: 'sum' });
    const slider = (label: string, min: number, max: number, step: number, get: () => number, put: (v: number) => void, text: (v: number) => string, all = false) => {
      const out = h('output', {}, text(get()));
      const i = h('input', { type: 'range', min: String(min), max: String(max), step: String(step), 'aria-label': label });
      i.value = String(get());
      i.addEventListener('input', () => { put(Number(i.value)); out.textContent = text(Number(i.value)); this.summary(); });
      i.addEventListener('change', () => { this.changed(); if (all) this.render(); });
      return h('label', { class: 'slider' }, h('span', {}, label), out, i);
    };
    this.presets.length = 0;
    const chip = (b: HTMLElement, made: Conditions | null) => { if (made) this.presets.push([b, made]); return b; };
    const preset = (name: string, f: (d: Conditions) => void) => { const made = defaultConditions(s); f(made); return chip(h('button', { class: 'chip', onclick: () => { this.note = null; this.cond = { ...made }; this.changed(); this.render(); } }, name), made); };
    // what has been unfolded by hand comes into view, unless most of it is there already
    const unfold = (d: HTMLElement) => { const b = d.closest('.body')!, y = d.getBoundingClientRect().top - b.getBoundingClientRect().top; d.classList.add('fresh'); if (y > b.clientHeight * 0.45) b.scrollBy({ top: y - 12, behavior: calm() ? 'auto' : 'smooth' }); };
    const fold = (id: string) => ({ class: 'fold', open: this.folds.has(id), ontoggle: (e: Event) => { const d = e.target as HTMLDetailsElement; if (!d.open) this.folds.delete(id); else if (!this.folds.has(id)) { this.folds.add(id); unfold(d); } } });
    const weather = h('details', fold('weather'), h('summary', {}, h('span', { class: 'lb' }, 'Weather'), this.sum),
      h('div', { class: 'chips' },
        chip(h('button', { class: 'chip live', onclick: (e: Event) => void this.live(s, e.currentTarget as HTMLButtonElement) }, 'Right now'), this.note?.site === s ? this.note.cond : null),
        preset('Typical day', () => {}),
        preset('Calm morning', (d) => { d.time = 8.5; d.thermals = Math.min(0.2, d.thermals); d.windSpeed = Math.min(d.windSpeed, s.coastal ? 14 : 5); }),
        preset('Strong thermals', (d) => { d.thermals = 1.2; d.time = 14; d.base += 250; }),
        preset('Windy', (d) => { d.windSpeed = Math.max(22, d.windSpeed + 9); d.thermals *= 0.6; }),
        ...(s.snow && s.snow[0] < s.launch.altitude ? [preset('Autumn', (d) => Object.assign(d, conditionsOn(s, 291))), preset('Winter', (d) => Object.assign(d, conditionsOn(s, 32)))] : []),
        ...(canFog(s) ? [preset('Sea of fog', (d) => Object.assign(d, fogDay(s)))] : []),
        preset('Evening light', (d) => { d.time = 19; d.thermals = 0.15; d.windSpeed = Math.min(d.windSpeed, s.coastal ? 18 : 6); })),
      this.note && this.note.site === s ? h('p', { class: 'note', role: 'status' }, this.note.text) : null,
      slider('Time of year', 1, 365, 2, () => c.dayOfYear, (v) => { Object.assign(c, conditionsOn(s, v), { windDir: c.windDir, windSpeed: c.windSpeed }); }, dateText, true),
      slider('Time of day', ...hours(s.launch.lat, c.dayOfYear), 0.25, () => c.time, (v) => (c.time = v), clock),
      slider('Wind speed', 0, 40, 1, () => c.windSpeed, (v) => (c.windSpeed = v), (v) => `${u.speed(v / 3.6)} ${u.speedUnit}`),
      slider('Wind from', 0, 350, 10, () => c.windDir, (v) => (c.windDir = v), (v) => compass(v)),
      slider('Thermals', 0, 1.5, 0.05, () => c.thermals, (v) => (c.thermals = v), (v) => (v < 0.05 ? 'none' : thermalWord(v).split(' ')[0])),
      slider('Cloud base', Math.ceil((s.launch.altitude + 150) / 50) * 50, 4800, 50, () => c.base, (v) => (c.base = v), (v) => u.altText(v)),
      canFog(s) ? slider('Sea of fog', Math.ceil((s.landing.altitude + 50) / 25) * 25, Math.floor((s.launch.altitude - 150) / 25) * 25, 25, () => c.fog ?? 0, (v) => { const none = v <= Math.ceil((s.landing.altitude + 50) / 25) * 25; c.fog = none ? undefined : v; c.clouds = none; }, (v) => (v <= Math.ceil((s.landing.altitude + 50) / 25) * 25 ? 'none' : `up to ${u.altText(v)}`)) : null);
    const wingSum = h('p', { class: 'sum' });
    const wingText = () => { const w = WINGS.find((x) => x.id === set.wing)!; wingSum.textContent = `${w.name}, ${w.cls.replace(' · ', ', ')}`; };
    wingText();
    const wings = h('details', fold('glider'), h('summary', {}, h('span', { class: 'lb' }, 'Glider'), wingSum),
      h('div', { class: 'wings', role: 'radiogroup' }, ...WINGS.map((w) => {
        const r = h('input', { type: 'radio', name: 'wing', value: w.id });
        r.checked = w.id === set.wing;
        r.addEventListener('change', () => { set.wing = w.id; store.save(); wingText(); this.hooks.glider(); });
        return h('label', { class: 'wing' }, r, h('i', { style: { background: `linear-gradient(90deg, ${w.colors.top} 0 55%, ${w.colors.accent} 55% 88%, ${w.colors.accent2} 88%)` } }),
          h('b', {}, w.name, h('em', {}, w.cls.replace(' · ', ', '))), h('span', {}, `${u.speed(w.trimSpeed / 3.6)} to ${u.speed(w.topSpeed / 3.6)} ${u.speedUnit}, glide ${w.trimGlide.toFixed(1)}`), h('small', {}, w.blurb));
      })), this.colours());
    const real = h('input', { type: 'checkbox', role: 'switch' });
    real.checked = !set.relaxed;
    real.addEventListener('change', () => { set.relaxed = !real.checked; store.save(); });
    const records: string[] = [];
    if (b.flights) {
      records.push(`${b.flights} ${b.flights === 1 ? 'flight' : 'flights'}`, `longest ${duration(b.duration)}`, `best climb ${u.altText(b.gain)}`);
      if (b.spot !== null) records.push(`closest landing ${u.near(b.spot)}`);
      if (b.race !== null) records.push(`best race ${duration(b.race)}`);
    }
    const won = store.medals(s.id);
    const tasks = h('ul', { class: 'tasks' }, ...challengesFor(s).map((t) => {
      const w = won[t.id], next = (w?.medal ?? 0) as Medal, level = t.levels[Math.min(2, next)];
      const goal = next === 3 ? 'Gold won' : t.id === 'race' ? 'Three others fly at bronze, silver and gold pace' : `${MEDALS[next + 1]} ${t.less ? 'within' : 'from'} ${resultText(t, level, u)}`;
      const inner = [h('i', { class: `medal m${next}`, title: next ? MEDALS[next] : 'No medal yet' }), h('b', {}, t.name), h('span', { class: 'best' }, w && (w.medal || !t.less) ? resultText(t, w.best, u) : ''), h('small', {}, `${u.prose(t.how)}. ${goal}.`)];
      return h('li', {}, t.course ? h('button', { onclick: () => this.hooks.fly(t.id as 'rings' | 'race') }, ...inner, h('em', {}, 'Start')) : t.id === 'climb' && !soaring(s) ? h('button', { onclick: () => this.hooks.fly('climb') }, ...inner, h('em', {}, 'Lesson')) : h('div', {}, ...inner));
    }));
    this.summary();
    this.medals();
    const got = Object.values(won).filter((w) => w.medal).length;
    this.status = h('p', { class: 'status', role: 'status' });
    this.sheet.replaceChildren(
      h('button', { class: 'tool back', 'aria-label': 'Back to the list', onclick: () => this.root.classList.remove('open') }, svg(ICON.back)),
      h('div', { class: 'body' },
        h('header', {}, h('h2', {}, s.name), h('p', {}, where(s) || 'Your own launch')),
        this.hooks.group(),
        h('p', { class: 'blurb' }, u.prose(s.blurb)),
        h('figure', {}, this.profile, h('figcaption', {}, `Launch ${u.altText(s.launch.altitude)}, landing ${s.landing.name} ${u.altText(s.landing.altitude)}`)),
        h('p', { class: 'tip' }, h('b', {}, 'Local knowledge '), u.prose(s.tip)),
        h('details', { class: 'fold', open: set.challengesOpen, ontoggle: (e: Event) => { const d = e.target as HTMLDetailsElement; if (d.open === set.challengesOpen) return; set.challengesOpen = d.open; store.save(); if (d.open) unfold(d); } }, h('summary', {}, h('span', { class: 'lb' }, 'Medals'), h('p', { class: 'sum' }, got ? `${got} of ${challengesFor(s).length} challenges done here` : 'Rings, race, landings, climbs, distance, low passes, tricks')), tasks),
        weather, wings,
        h('label', { class: 'fold switch' }, h('span', { class: 'lb' }, 'Real air'), h('span', { class: 'sum' }, 'Collapses, stalls and full turbulence'), real),
        records.length ? h('p', { class: 'log' }, h('b', {}, 'Your logbook here '), records.join(', ')) : null,
        s.own ? h('div', { class: 'foot log' }, h('b', {}, 'Your launch'), h('button', { class: 'plain', onclick: (e: Event) => void share(`Fly with me from ${s.name}: ${location.origin}${location.pathname}?at=${s.launch.lat.toFixed(5)},${s.launch.lon.toFixed(5)}`, e.currentTarget as HTMLButtonElement) }, 'Send it to a friend'), h('button', { class: 'plain', onclick: () => this.removeOwn(s) }, 'Remove it')) : null,
      ),
      h('footer', {},
        h('button', { class: 'go', onclick: () => this.hooks.fly('free') }, 'Fly'),
        // who has never landed is offered the lesson; rings and race are in the list of medals
        h('button', { class: `plain ${set.taught ? '' : 'first'}`, onclick: () => this.hooks.fly('lesson') }, set.taught ? 'Lesson' : 'First flight lesson'),
        set.taught ? h('button', { class: 'plain', onclick: () => this.hooks.fly('rings') }, 'Rings') : null,
        set.taught ? h('button', { class: 'plain', onclick: () => this.hooks.fly('race') }, 'Race') : null,
        this.hooks.group() ? null : h('button', { class: 'plain', onclick: () => this.hooks.friends() }, 'With friends'),
        this.status));
  }

  /** Colours for the wing, bought with medals. */
  private colours() {
    const { store } = this, set = store.settings, have = store.points, own = WINGS.find((w) => w.id === set.wing)!.colors;
    const note = h('p', { class: 'note' }), next = LIVERIES.find((l) => l.points > have);
    note.textContent = next ? `Medals bring more: bronze counts 1, silver 2, gold 3. You have ${have}, ${next.name} takes ${next.points}.` : 'You have won them all.';
    const one = (id: string, name: string, css: string, points: number) => {
      const r = h('input', { type: 'radio', name: 'livery', value: id });
      r.checked = (LIVERIES.some((l) => l.id === set.livery && l.points <= have) ? set.livery : '') === id;
      r.disabled = points > have;
      r.addEventListener('change', () => { set.livery = id; store.save(); this.hooks.glider(); });
      return h('label', { class: 'livery', title: points > have ? `${name}: takes ${points} points` : name }, r, h('i', { style: { background: css } }), h('span', {}, points > have ? String(points) : name));
    };
    return h('div', { class: 'liveries' }, h('p', { class: 'lb' }, 'Colours'), h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Colours' }, one('', "Maker's", `linear-gradient(90deg, ${own.top} 0 55%, ${own.accent} 55% 88%, ${own.accent2} 88%)`, 0), ...LIVERIES.map((l) => one(l.id, l.name, l.css, l.points))), note);
  }

  private note: { site: Site; text: string; cond: Conditions | null } | null = null;
  /** The weather there at this moment. */
  private async live(s: Site, b: HTMLButtonElement) {
    const u = this.units;
    if (b.ariaBusy) return;
    b.style.minWidth = `${b.offsetWidth}px`;
    b.ariaBusy = 'true';
    b.textContent = 'Asking…';
    try {
      const w = await fetchLive(s), t = u.altUnit === 'ft' ? `${Math.round(w.temperature * 1.8 + 32)} °F` : `${Math.round(w.temperature)} °C`;
      if (this.site !== s || this.day) return;
      this.cond = w.cond;
      this.note = { site: s, cond: { ...w.cond }, text: `At ${s.launch.name.split(',')[0]} now: ${t}, wind ${compass(w.cond.windDir)} ${u.speed(w.wind / 3.6)} ${u.speedUnit}, ${Math.round(w.cloud)}% cloud.${w.wind > 40 ? ' Nobody would fly there; the game stops at a wind of ' + u.speed(40 / 3.6) + ` ${u.speedUnit}.` : ''}${w.dark ? ' It is night there, so you fly at the edge of the day.' : ''} Weather data by Open-Meteo.com.` };
      this.changed();
    } catch {
      if (this.site !== s) return;
      this.note = { site: s, cond: null, text: 'The weather service does not answer. Try again later, or set the weather below.' };
    }
    this.render();
  }

  setStatus(t: string) {
    if (this.status && this.status.textContent !== t) this.status.textContent = t;
  }

  /** Cross-section of the terrain from launch to landing, with the glide the wing can make. */
  drawProfile(world: World) {
    const cv = this.profile;
    if (!cv || world.site !== this.site) return;
    const g = cv.getContext('2d')!, W = cv.width, H = cv.height, a = world.launch, b = world.landing;
    const L = Math.hypot(b.x - a.x, b.z - a.z), n = 150, e0 = -0.09, e1 = 1.09, hs: number[] = [];
    for (let i = 0; i <= n; i++) { const t = e0 + ((e1 - e0) * i) / n; hs.push(world.heightAt(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t)); }
    const y0 = world.heightAt(a.x, a.z), lo = Math.min(...hs), hi = Math.max(...hs, y0 + 40), pad = 30;
    const X = (t: number) => ((t - e0) / (e1 - e0)) * W, Y = (y: number) => pad + 14 + (1 - (y - lo) / Math.max(60, hi - lo)) * (H - pad - 34);
    g.clearRect(0, 0, W, H);
    g.beginPath();
    hs.forEach((y, i) => { const t = e0 + ((e1 - e0) * i) / n; if (i) g.lineTo(X(t), Y(y)); else g.moveTo(X(t), Y(y)); });
    g.lineTo(W, H); g.lineTo(0, H); g.closePath();
    g.fillStyle = '#c9cfc4'; g.fill();
    g.beginPath();
    hs.forEach((y, i) => { const t = e0 + ((e1 - e0) * i) / n; if (i) g.lineTo(X(t), Y(y)); else g.moveTo(X(t), Y(y)); });
    g.strokeStyle = '#000'; g.lineWidth = 2.5; g.stroke();
    // straight glide with the chosen wing
    const w = this.day?.wing ?? WINGS.find((q) => q.id === (this.duel?.wing ?? this.store.settings.wing))!, yl = y0 - L / w.trimGlide, stop = yl < lo ? (y0 - lo) / (y0 - yl) : 1;
    g.beginPath(); g.moveTo(X(0), Y(y0 + 2)); g.lineTo(X(stop), Y(Math.max(lo, yl)));
    g.setLineDash([11, 8]); g.strokeStyle = '#d52b1e'; g.lineWidth = 3; g.stroke(); g.setLineDash([]);
    g.font = '400 25px "Istok Web", sans-serif'; g.fillStyle = '#000';
    g.textAlign = 'left'; g.fillText(this.site.launch.name.split(',')[0], Math.max(6, X(0) - 20), Y(y0) - 16);
    g.textAlign = 'right';
    g.fillText(`${this.units.dist(L)} away, ${this.units.altText(this.site.launch.altitude - this.site.landing.altitude)} lower`, W - 10, 28);
    for (const [t, y] of [[0, y0], [1, world.heightAt(b.x, b.z)]] as const) { g.beginPath(); g.arc(X(t), Y(y), 6, 0, 7); g.fillStyle = '#f5c400'; g.fill(); g.lineWidth = 2; g.strokeStyle = '#000'; g.stroke(); }
  }
}

// ------------------------------------------------------------------------ dialogs

export function dialog(parent: HTMLElement, cls: string, ...children: (Node | null)[]) {
  const box = h('div', { class: `box ${cls}`, role: 'dialog', 'aria-modal': 'true', tabindex: '-1' }, ...children), go = box.querySelector<HTMLElement>('button.go');
  box.setAttribute('aria-label', box.querySelector('h2')?.textContent ?? '');
  const veil = h('div', { class: 'veil' }, box);
  // Closed by the click, not by the press before it: that click would go to whatever lies below.
  let beside = false;
  veil.addEventListener('pointerdown', (e) => { beside = e.target === veil; });
  parent.append(veil);
  const release = alone(veil);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    release();
    veil.classList.add('gone'); // fades away
    setTimeout(() => veil.remove(), calm() ? 0 : 140);
  };
  if (/settings|credits|logbook|party/.test(cls)) veil.addEventListener('click', (e) => { if (beside && e.target === veil) close(); });
  veil.addEventListener('close', close); // asked for from outside
  // The report comes while keys are still held down, so its button waits for a fresh Enter.
  if (cls === 'report') { box.focus({ preventScroll: true }); box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.repeat && e.target === box) go?.click(); }); }
  else (go ?? box).focus({ preventScroll: true });
  return { close, box, veil };
}

export function settingsPanel(parent: HTMLElement, store: Store, tiltSupported: boolean, apply: (k: keyof Settings) => void | Promise<void>, credits: () => void) {
  const s = store.settings;
  const save = (k: keyof Settings) => { store.save(); void apply(k); };
  const toggle = (k: 'vario' | 'labels' | 'lift' | 'tilt' | 'traffic' | 'counter', label: string, note: string) => {
    const i = h('input', { type: 'checkbox', role: 'switch' }), line = h('small', { role: 'status' }, note);
    i.checked = s[k];
    i.addEventListener('change', () => {
      const on = (s[k] = i.checked);
      store.save();
      void Promise.resolve(apply(k)).then(() => { i.checked = s[k]; line.textContent = on && !s[k] ? 'The browser did not allow it. Look for motion access in its settings for this page' : note; });
    });
    return h('label', { class: 'row' }, h('span', {}, label, line), i);
  };
  const select = <K extends 'quality' | 'units' | 'rate'>(k: K, label: string, opts: [Settings[K], string][]) => {
    const e = h('select', {}, ...opts.map(([v, t]) => h('option', { value: String(v) }, t)));
    e.value = String(s[k]);
    e.addEventListener('change', () => { s[k] = e.value as Settings[K]; save(k); });
    return h('label', { class: 'row' }, h('span', {}, label), e);
  };
  const vol = h('input', { type: 'range', min: '0', max: '1', step: '0.05', 'aria-label': 'Volume' });
  vol.value = String(s.volume);
  vol.addEventListener('input', () => { s.volume = Number(vol.value); save('volume'); });
  const d = dialog(parent, 'settings',
    h('h2', {}, 'Settings'),
    select('quality', 'Picture quality', [['auto', 'Automatic'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['ultra', 'Ultra']]),
    select('rate', 'Frame rate', [['max', 'As fast as the screen'], ['save', 'About 60, saves power']]),
    select('units', 'Units', [['metric', 'Metres, km/h'], ['feet', 'Feet, mph']]),
    h('label', { class: 'row' }, h('span', {}, 'Volume'), vol),
    toggle('vario', 'Vario beeps', 'Hear the lift without looking'),
    toggle('labels', 'Names in the view', 'Peaks and villages'),
    toggle('lift', 'Show rising air', 'Draws the thermals, on the map too'),
    toggle('traffic', 'Other pilots', 'They circle where they find lift'),
    toggle('counter', 'Show the frame rate', 'Pictures a second, and their size in pixels'),
    tiltSupported ? toggle('tilt', 'Steer by tilting', 'Lean the phone to shift your weight') : null,
    h('footer', { class: 'foot' }, h('button', { class: 'go', onclick: () => d.close() }, 'Done'), h('button', { class: 'plain', onclick: credits }, 'About and credits')));
  return d;
}

export function pausePanel(parent: HTMLElement, touch: boolean, fast: boolean, smoke: boolean, friends: string, hooks: { friends(): void; smoke(): void; resume(): void; restart(): void; photo(): void; fast(): void; settings(): void; leave(): void }) {
  const key = (k: string, t: string) => [h('dt', {}, k), h('dd', {}, t)];
  const keys = touch
    ? h('dl', { class: 'keys' }, ...[['Left or right side, pull down', 'Brake that side to turn'], ['Both sides down', 'Slow down, and flare to land'], ['Slide a thumb sideways', 'Shift your weight'], ['Middle of the screen, drag', 'Look around'], ['Speed bar', 'Faster, half or full'], ['Big ears', 'Come down faster, steer by leaning']].flatMap(([a, b]) => key(a, b)))
    : h('dl', { class: 'keys' }, ...[['A D or ← →', 'Turn'], ['Shift with a turn', 'Turn hard'], ['S or ↓', 'Both brakes: slow down, flare'], ['W or ↑', 'Speed bar'], ['Q E', 'Left or right brake alone'], ['B', 'Big ears: come down faster'], ['Space', 'Run'], ['C', 'Camera'], ['Drag, wheel', 'Look around, zoom'], ['M', 'Map'], ['F', 'Photo'], ['X', 'Smoke'], ['T', 'Time four times faster'], ['L', 'Names of peaks and places'], ['N', 'Sound'], ['R', 'Back to launch'], ...(friends === 'Friends' ? [['J', 'Call your friends']] : [])].flatMap(([a, b]) => key(a, b)));
  const d = dialog(parent, 'pause', h('h2', {}, 'Paused'),
    h('div', { class: 'acts' },
      h('button', { class: 'go', onclick: () => { d.close(); hooks.resume(); } }, 'Keep flying'),
      h('button', { class: 'plain', onclick: () => { d.close(); hooks.restart(); } }, 'Back to launch'),
      h('button', { class: 'plain', onclick: () => hooks.friends() }, friends),
      h('button', { class: 'plain', onclick: () => { d.close(); hooks.fast(); hooks.resume(); } }, fast ? 'Back to normal time' : 'Let time run four times faster'),
      h('button', { class: 'plain', onclick: () => { d.close(); hooks.photo(); } }, 'Take a photo'),
      h('button', { class: 'plain', onclick: () => { d.close(); hooks.smoke(); hooks.resume(); } }, smoke ? 'Smoke off' : 'Smoke on'),
      h('button', { class: 'plain', onclick: () => hooks.settings() }, 'Settings'),
      h('button', { class: 'plain', onclick: () => { d.close(); hooks.leave(); } }, 'Choose another site')),
    keys);
  return d;
}

export function creditsPanel(parent: HTMLElement) {
  const a = (t: string, u: string) => h('a', { href: u, target: '_blank', rel: 'noopener' }, t);
  const d = dialog(parent, 'credits',
    h('h2', {}, 'About Aufwind'),
    h('p', {}, 'Aufwind is German for rising air. Terrain, photos, houses, forests and cableways are real and load while you fly. Wind is computed over the actual terrain, and every glider flies by its own aerodynamics.'),
    h('p', {}, 'It is a game. It cannot teach you to fly: for that, find a certified school.'),
    h('h3', {}, 'Data'),
    h('ul', {}, ...Object.values(IMAGERY).map((i) => h('li', {}, a(i.credit, i.link))), h('li', {}, a(ELEVATION.credit, ELEVATION.link)), h('li', {}, a(VECTOR.credit, VECTOR.link)), h('li', {}, a(FOREST.credit, FOREST.link)), h('li', {}, a('Swiss National Map © swisstopo', 'https://www.swisstopo.admin.ch')), h('li', {}, a('Weather right now and place search: Open-Meteo.com', 'https://open-meteo.com'))),
    h('h3', {}, 'Flying with friends'),
    h('p', {}, 'Your browsers talk to each other directly. To find each other they leave short encrypted notes with public Nostr relays, and ask servers of Cloudflare and Google for their own internet address. Only then, and only if you ask for it. There is no account, and the game keeps nothing about you.'),
    h('h3', {}, 'Code'),
    h('p', {}, 'Open source under the MIT licence: ', a('github.com/Tiberiu02/aufwind', 'https://github.com/Tiberiu02/aufwind'), '. Built with three.js. Typefaces: Istok Web and B612.'),
    h('footer', { class: 'foot' }, h('button', { class: 'go', onclick: () => d.close() }, 'Close')));
  return d;
}

/** A result in the unit of its challenge. */
export function resultText(c: Challenge, v: number, u: Units) {
  return c.unit === 'time' ? duration(v) : c.unit === 'rings' ? `${v} ${v === 1 ? 'ring' : 'rings'}` : c.unit === 'height' ? u.altText(v) : c.unit === 'points' ? `${Math.round(v)} points` : c.unit === 'xc' ? `${Number.isInteger(v) ? v : v.toFixed(1)} points` : c.less ? u.near(v) : u.dist(v);
}

// ------------------------------------------------------------------------ flight report

export interface Report {
  session: Session;
  world: World;
  broke: (keyof Best)[];
  race: number | null;
  rings: [number, number] | null;
  won: { challenge: Challenge; medal: Medal; value: number }[];
  /** Metres flown low, and points for tricks. */
  low: number;
  tricks: number;
  xc: XcFlight | null;
  day: { text: string; line: string; streak: number } | null;
  /** The outcome against a friend's flight, and a text with a link to fly against this one. */
  duel: { line: string; text: string | null } | null;
  /** Mountains flown over. */
  summits: { name: string; ele: number; fresh: boolean }[];
  /** How the friends did who fly along. */
  friends: HTMLElement | null;
}

export function reportPanel(parent: HTMLElement, r: Report, units: Units, hooks: { again(): void; watch: (() => void) | null; menu(): void; save(): void; relaunch: (() => void) | null }) {
  const { session: s, world } = r, st = s.stats, u = units;
  let title: string, text: string;
  const spot = st.toTarget, kmh = `${u.speed(st.touchGs)} ${u.speedUnit}`, vs = u.rate(st.touchVs);
  if (s.phase === 'landed') {
    title = st.touchVs < 1.3 ? 'Feather-light landing' : st.touchVs < 2.6 ? 'Good landing' : 'Firm landing';
    text = `You touched down at ${kmh}, sinking ${vs}. `;
    text += spot < 5 ? 'Right on the spot.' : spot < 40 ? `Only ${u.near(spot)} from the middle of the target.` : spot < 400 ? `${u.dist(spot)} from the target.` : `An outlanding ${u.dist(spot)} from the field. Time to call for a lift.`;
    if (st.touchVs >= 2.6) text += ' Pull both brakes fully just before your feet touch to arrive softer.';
  } else if (s.phase === 'water') { title = 'Into the water'; text = 'A paraglider and a pilot do not float well. Leave the lake while you still have a glide of eight to one to the shore.'; }
  else if (s.phase === 'tree') { title = 'Tree landing'; text = 'You are fine, but it will take a rope to get you down. Keep more height when you cross forest.'; }
  else if (s.phase === 'line') { title = 'You hit a cableway'; text = 'Cables are hard to see and very hard to hit twice. Look for the towers and cross them high.'; }
  else { title = 'That hurt'; text = st.touchVs > 4 ? `You hit the ground sinking ${vs}. Near the ground fly straight, and pull both brakes fully when ${s.assist ? 'you are about as high as a room' : 'your feet are as high as a table: any higher, and the wing stalls and drops you'}.` : `You hit something at ${kmh}. Land into the wind, away from walls and buildings.`; }

  const row = (l: string, v: string, rec = false) => h('div', { class: rec ? 'rec' : '' }, h('dt', {}, l), h('dd', {}, v, rec ? h('em', {}, 'personal best') : null));
  const baro = h('canvas', { width: 860, height: 520, role: 'img', 'aria-label': 'Altitude over time' });
  const map = h('canvas', { width: 860, height: 520, role: 'img', 'aria-label': 'Map of the flight' });
  drawBaro(baro, s, u, world);
  const mv = new MapView(world.site, world.geo), far = r.xc && r.xc.distance > 2000 ? r.xc : null;
  const xs = [...s.track.map((p) => p.x), s.target.x, s.launchPos.x], zs = [...s.track.map((p) => p.z), s.target.z, s.launchPos.z];
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  const mpp = Math.max((x1 - x0) / 700, (z1 - z0) / 400, 0.8);
  const paint = () => mv.draw(map.getContext('2d')!, 860, 520, (x0 + x1) / 2, (z0 + z1) / 2, mpp, { x: s.g.pos[0], z: s.g.pos[2], course: s.heading, track: s.track, target: s.target, launch: s.launchPos, line: far?.route }, 2.2);
  paint();
  let n = 0;
  const tm = setInterval(() => { paint(); if (++n > 14) clearInterval(tm); }, 400);

  const d = dialog(parent, 'report',
    h('header', {}, h('h2', {}, title), h('p', {}, text)),
    r.won.length ? h('ul', { class: 'wins' }, ...r.won.map((w) => h('li', {}, h('i', { class: `medal m${w.medal}` }), h('b', {}, w.challenge.name), h('span', {}, `${MEDALS[w.medal]}, ${resultText(w.challenge, w.value, u)}`), w.medal === 1 || w.medal === 2 ? h('small', {}, `${MEDALS[w.medal + 1].toLowerCase()} ${w.challenge.less ? 'within' : 'from'} ${resultText(w.challenge, w.challenge.levels[w.medal], u)}`) : null))) : null,
    r.day || r.duel || r.summits.length ? h('div', { class: 'lines' },
      r.day ? h('p', { class: 'today-line' }, h('b', {}, 'Flight of the day '), r.day.line, r.day.streak > 1 ? ` ${r.day.streak} days in a row.` : '', ' ', h('button', { class: 'plain', onclick: (e: Event) => void share(r.day!.text, e.currentTarget as HTMLButtonElement) }, 'Share')) : null,
      r.duel ? h('p', { class: 'today-line duel' }, r.duel.line ? h('b', {}, `${r.duel.line} `) : null, r.duel.text ? h('button', { class: 'plain', onclick: (e: Event) => void share(r.duel!.text!, e.currentTarget as HTMLButtonElement) }, r.duel.line ? 'Send yours back' : 'Challenge a friend with this flight') : null) : null,
      r.summits.length ? h('p', { class: 'today-line' }, h('i', { class: 'medal peak' }), h('b', {}, r.summits.length > 1 ? 'Summits ' : 'Summit '), r.summits.map((x) => `${x.name} ${u.altText(x.ele)}${x.fresh ? ' (new)' : ''}`).join(', ')) : null) : null,
    r.friends,
    h('dl', { class: 'facts' },
      row('Airtime', duration(st.duration), r.broke.includes('duration')),
      row('Highest point', u.altText(st.maxAlt)),
      row('Height gained', u.altText(st.gain), r.broke.includes('gain')),
      row('Furthest from launch', u.dist(st.distance), r.broke.includes('distance')),
      far ? row(`${XC_NAMES[far.kind][0].toUpperCase()}${XC_NAMES[far.kind].slice(1)}, ${u.dist(far.distance)}`, `${far.points.toFixed(1)} points`) : null,
      row('Best climb', u.rate(Math.max(0, st.maxClimb))),
      row('Top speed', `${u.speed(st.maxSpeed)} ${u.speedUnit}`),
      s.phase === 'landed' ? row('To the target', spot < 100 ? u.near(spot) : u.dist(spot), r.broke.includes('spot')) : null,
      r.race !== null ? row('Race to goal', duration(r.race), r.broke.includes('race')) : null,
      r.rings ? row('Rings', `${r.rings[0]} of ${r.rings[1]}`) : null,
      r.low > 50 ? row('Flown low', u.dist(r.low)) : null,
      r.tricks ? row('Tricks', `${r.tricks} points`) : null,
      st.collapses ? row('Collapses', String(st.collapses)) : null),
    h('div', { class: 'plots' }, map, baro),
    h('footer', {},
      h('button', { class: 'go', onclick: () => { d.close(); hooks.again(); } }, 'Fly again'),
      hooks.watch ? h('button', { class: 'plain', onclick: () => { d.close(); hooks.watch!(); } }, 'Watch the flight') : null,
      hooks.relaunch ? h('button', { class: 'plain', onclick: () => { d.close(); hooks.relaunch!(); } }, 'Take off from here') : null,
      h('button', { class: 'plain', onclick: () => { d.close(); hooks.menu(); } }, 'Choose another site'),
      s.track.length > 5 ? h('button', { class: 'plain', onclick: () => hooks.save() }, 'Save track (IGC)') : null));
  return d;
}

/** Hands a text to the phone's share sheet, or to the clipboard; returns whether it has been copied, or null if it has been sent. */
export async function share(text: string, b?: HTMLButtonElement): Promise<boolean | null> {
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { await navigator.share({ text }); return null; }
    const copied = await navigator.clipboard.writeText(text).then(() => true, () => false);
    if (b) {
      const was = b.dataset.was ??= b.textContent ?? '';
      b.textContent = copied ? 'Copied, now paste it to a friend' : 'The browser did not allow copying';
      setTimeout(() => (b.textContent = was), 2600);
    }
    return copied;
  } catch { return null; /* closed without sharing */ }
}

function drawBaro(cv: HTMLCanvasElement, s: Session, u: Units, world: World) {
  const g = cv.getContext('2d')!, W = cv.width, H = cv.height, t = s.track;
  if (t.length < 3) { cv.hidden = true; return; }
  const gy = t.map((p) => world.heightAt(p.x, p.z));
  const lo = Math.min(...gy) - 20, hi = Math.max(...t.map((p) => p.y)) + 30, T0 = t[0].t, T1 = t[t.length - 1].t;
  const X = (v: number) => 74 + ((v - T0) / (T1 - T0 || 1)) * (W - 90), Y = (v: number) => 12 + (1 - (v - lo) / (hi - lo)) * (H - 52);
  g.beginPath(); g.moveTo(X(T0), H - 38);
  t.forEach((p, i) => g.lineTo(X(p.t), Y(gy[i])));
  g.lineTo(X(T1), H - 38); g.closePath(); g.fillStyle = '#c9cfc4'; g.fill();
  g.lineWidth = 4.6; g.lineCap = 'round';
  const st = Math.max(1, Math.floor(t.length / 700));
  for (let i = st; i < t.length; i += st) { g.strokeStyle = climbColor(t[i].climb); g.beginPath(); g.moveTo(X(t[i - st].t), Y(t[i - st].y)); g.lineTo(X(t[i].t), Y(t[i].y)); g.stroke(); }
  g.fillStyle = '#000'; g.font = '400 22px "B612", sans-serif';
  g.textAlign = 'right'; g.textBaseline = 'middle';
  const step = niceStep((hi - lo) / 3);
  for (let v = Math.ceil(lo / step) * step; v < hi; v += step) { g.fillText(String(u.alt(v)), 66, Y(v)); g.globalAlpha = 0.18; g.fillRect(74, Y(v), W - 90, 1); g.globalAlpha = 1; }
  g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  for (let k = 0; k <= 4; k++) g.fillText(duration(((T1 - T0) * k) / 4), clamp(X(T0 + ((T1 - T0) * k) / 4), 96, W - 40), H - 9);
}

const niceStep = (v: number) => { const p = 10 ** Math.floor(Math.log10(Math.max(1, v))), m = v / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; };
