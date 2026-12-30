/** The pilot's logbook: every flight with its track, and what they add up to. */
import { SITES } from '../game/sites';
import type { Entry, Store, Units } from '../game/store';
import { duration, h } from './dom';
import { dialog } from './panels';

const ENDS: Record<string, string> = { landed: '', water: 'into the water', tree: 'in a tree', line: 'hit a cable', crashed: 'crashed' };

const total = (s: number) => (s < 3600 ? `${Math.round(s / 60)} min` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`);

/** The shape of the flight, north up. */
function shape(way: number[], size: number): HTMLElement {
  const box = h('i', { class: 'way' }), n = way.length / 2;
  if (n < 2) return box;
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9;
  for (let i = 0; i < n; i++) { x0 = Math.min(x0, way[i * 2]); x1 = Math.max(x1, way[i * 2]); z0 = Math.min(z0, way[i * 2 + 1]); z1 = Math.max(z1, way[i * 2 + 1]); }
  const k = (size - 8) / Math.max(x1 - x0, z1 - z0, 20), X = (v: number) => (size / 2 + (v - (x0 + x1) / 2) * k).toFixed(1), Z = (v: number) => (size / 2 + (v - (z0 + z1) / 2) * k).toFixed(1);
  let d = '';
  for (let i = 0; i < n; i++) d += `${i ? 'L' : 'M'}${X(way[i * 2])} ${Z(way[i * 2 + 1])}`;
  box.innerHTML = `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${X(way[0])}" cy="${Z(way[1])}" r="3.2" fill="#f5c400" stroke="currentColor" stroke-width="1.4"/></svg>`;
  return box;
}

export function logbook(parent: HTMLElement, store: Store, u: Units) {
  const b = store.book, sum = (f: (e: Entry) => number) => b.reduce((s, e) => s + f(e), 0), most = (f: (e: Entry) => number) => b.reduce((s, e) => Math.max(s, f(e)), 0);
  const flown = new Set(b.map((e) => e.site)), all = SITES.filter((s) => flown.has(s.id)).length, xc = most((e) => e.xc);
  const fact = (l: string, v: string) => h('div', {}, h('dt', {}, l), h('dd', {}, v));
  const tops = Object.values(store.climbed).sort((p, q) => q.ele - p.ele);
  const list = h('ol', { class: 'flights' });
  let shown = 0;
  const more = h('button', { class: 'plain', onclick: () => page() }, 'Show earlier flights');
  const page = () => {
    for (const e of b.slice(shown, shown + 25)) {
      const t = new Date(e.at);
      list.append(h('li', {}, shape(e.way, 44),
        h('p', {}, h('b', {}, e.name), h('small', {}, `${t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, ${t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}, ${e.wing}${ENDS[e.end] ? `, ${ENDS[e.end]}` : ''}`)),
        h('span', { class: 'medals' }, ...[...e.medals].sort((p, q) => q - p).map((m) => h('i', { class: `medal m${m}` }))),
        h('span', { class: 'n' }, h('b', {}, duration(e.time)), h('small', {}, 'airtime')),
        h('span', { class: 'n' }, h('b', {}, `+${u.altText(e.gain)}`), h('small', {}, 'gained')),
        h('span', { class: 'n far' }, h('b', {}, e.xc >= 2 ? `${e.xc.toFixed(1)}` : u.dist(e.far)), h('small', {}, e.xc >= 2 ? 'cross-country' : 'from launch'))));
    }
    shown += 25;
    more.hidden = shown >= b.length;
  };
  page();
  const d = dialog(parent, 'logbook',
    h('h2', {}, 'Logbook'),
    h('dl', { class: 'facts' },
      fact('Flights', String(b.length)), fact('Airtime', total(sum((e) => e.time))), fact('Flown over the ground', u.dist(sum((e) => e.track))),
      fact('Sites flown', `${all} of ${SITES.length}`), fact('Highest', u.altText(most((e) => e.top))), fact('Most height gained', u.altText(most((e) => e.gain))),
      fact('Furthest from launch', u.dist(most((e) => e.far))), xc >= 2 ? fact('Best cross-country', `${xc.toFixed(1)} points`) : null),
    tops.length ? h('details', { class: 'tops' }, h('summary', {}, `${tops.length} ${tops.length > 1 ? 'summits' : 'summit'} collected, the highest is ${tops[0].name}, ${u.altText(tops[0].ele)}`), h('ul', {}, ...tops.map((t) => h('li', {}, h('b', {}, t.name), h('span', {}, u.altText(t.ele)), h('small', {}, new Date(t.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }))))))
      : h('p', { class: 'hint' }, 'Fly over a named mountain, close to its top, and it is added to your summits here.'),
    list, more,
    h('footer', { class: 'foot' }, h('button', { class: 'go', onclick: () => d.close() }, 'Close')));
}
