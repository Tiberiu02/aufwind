/** Flying together, as the player sees it: the invitation, and who is there. */
import type { Friend, Friends } from '../game/friends';
import type { Settings, Units } from '../game/store';
import { wingById } from '../sim/wings';
import { LONGEST_NAME } from '../net/wire';
import { duration, h } from './dom';
import { dialog, share } from './panels';

const swatch = (c: { top: string; accent: string; accent2: string }) => h('i', { style: { background: `linear-gradient(90deg, ${c.top} 0 55%, ${c.accent} 55% 88%, ${c.accent2} 88%)` } });

function nameField(name: string, done: (n: string) => void) {
  const i = h('input', { type: 'text', maxlength: String(LONGEST_NAME), placeholder: 'Pilot', autocomplete: 'nickname', autocapitalize: 'words', spellcheck: 'false', enterkeyhint: 'done', 'aria-label': 'Your name' });
  i.value = name;
  i.addEventListener('change', () => done(i.value));
  // the keys are for the name, not for the glider
  for (const n of ['keydown', 'keyup'] as const) i.addEventListener(n, (e) => { if (e.key !== 'Escape') e.stopPropagation(); if (e.key === 'Enter') i.blur(); });
  return { row: h('label', { class: 'row name' }, h('span', {}, 'Your name', h('small', {}, 'Stands above your glider')), i), get: () => i.value, input: i };
}

const FINE = 'Your browsers connect with each other directly, so your friends’ devices learn your internet address. Public relays pass on the first contact, encrypted; no account, and nothing is kept.';

/** Before one is in a group: the name, and off you go. */
export function askPanel(parent: HTMLElement, o: { place: string; invited: boolean; name: string; go(name: string): void; alone(): void }) {
  const f = nameField(o.name, () => {});
  const d = dialog(parent, 'party', h('h2', {}, 'Fly with friends'),
    h('p', {}, o.invited ? `You are invited to fly together at ${o.place}: in the same air, and each sees the others.` : `Up to eight of you fly at ${o.place}, in the same air, and see each other. Send your friends the link; whoever opens it is with you.`),
    f.row, h('div', { class: 'foot' }, h('button', { class: 'go', onclick: () => { o.go(f.get()); d.close(); } }, o.invited ? 'Join' : 'Send the link'), h('button', { class: 'plain', onclick: () => { d.close(); o.alone(); } }, o.invited ? 'Fly alone' : 'Not now')), h('p', { class: 'fine' }, FINE));
  if (!o.name) f.input.focus({ preventScroll: true });
  return d;
}

export class Party {
  /** Lies in the sheet of the site. */
  readonly strip = h('section', { class: 'together', 'aria-label': 'Flying together' });
  private panel: ReturnType<typeof dialog> | null = null;
  private rows: HTMLElement[] = [];
  private shown = '';

  constructor(private readonly ui: HTMLElement, private readonly friends: Friends, private readonly units: Units, private readonly settings: Settings) {}

  /** During the flight. */
  open() {
    const f = this.friends, field = nameField(f.name, (n) => { f.name = n; this.refresh(); }), list = this.list();
    const end = () => { d.close(); this.panel = null; }, d = (this.panel = dialog(this.ui, 'party', h('h2', {}, 'Flying together'), list, field.row,
      h('div', { class: 'foot' }, h('button', { class: 'go', onclick: end }, 'Done'), this.send(), this.exit(end)), h('p', { class: 'fine' }, FINE)));
    this.refresh(true);
  }

  close() {
    this.panel?.close();
    this.strip.replaceChildren();
    this.strip.remove();
  }

  private copied: { ok: boolean; until: number } | null = null;
  /** Hands out the link, and says so where there is no share sheet. */
  async invite() {
    const ok = await share(this.friends.invitation);
    if (ok !== null) this.copied = { ok, until: performance.now() + 9000 };
    this.refresh();
  }
  private send() {
    return h('button', { class: 'plain', onclick: () => void this.invite() }, 'Send the link');
  }
  private exit(then: () => void = () => {}) {
    return h('button', { class: 'plain', onclick: () => { then(); this.friends.quit(); } }, 'Leave the group');
  }

  private list() {
    const e = h('div', { class: 'who' });
    this.rows.push(e);
    return e;
  }

  /** What a friend is doing. */
  private state(f: Friend): string {
    const u = this.units, m = f.now;
    if (f.gone) return 'connection lost';
    if (!f.about) return 'arriving';
    if (f.about.doing === 'away') return 'flies somewhere else';
    if (f.about.doing === 'menu') return 'chooses a glider';
    if (!m) return 'at the same place';
    if (m.paused) return 'pauses';
    if (m.phase === 'fly') return `in the air for ${duration(m.time)}, ${u.altText(Math.round(m.p[1] / 10) * 10)}`;
    return m.phase === 'landed' ? 'has landed' : m.phase === 'ready' || m.phase === 'inflate' || m.phase === 'run' ? 'on the launch' : m.phase === 'runout' ? 'lands' : 'has come down';
  }

  /** What there is to know about the connections. */
  private note(): string {
    if (this.copied && performance.now() < this.copied.until) return this.copied.ok ? 'The link is copied. Paste it into a message to your friends.' : 'The link could not be copied. The address of this page is the link: send that.';
    const f = this.friends, r = f.room, n = f.list.size, lost = r?.unreachable.length ?? 0;
    if (f.full) return 'This group is full: eight is the most.';
    if (lost) return `${lost > 1 ? `${lost} friends are` : 'One friend is'} here, but no direct connection comes about. Some mobile and office networks do not allow it: try the same Wi-Fi, or another network on one side.`;
    if (r?.deaf) return n ? 'The relays for the first contact do not answer. You stay together, but nobody else can join just now.' : 'The relays for the first contact do not answer. Some networks block them. Trying again.';
    if (f.stranger) return 'Somebody here has another version of the game. Load the page again on both sides.';
    if (n) return '';
    if (!r?.relays) return 'Looking for the way to your friends.';
    return f.guest ? 'Nobody answers yet. You are connected as soon as the game is open on your friend’s side.' : 'Nobody else is here yet. Keep the game open, so that your friends find you.';
  }

  refresh(now = false) {
    const f = this.friends, { settings: s } = this, all = [...f.list.values()].filter((x) => x.about), here = f.isHere;
    const own = f.specOwn, lines = [{ c: own.colors, name: f.name || 'Pilot', text: 'you' }, ...all.map((x) => ({ c: x.about ? f.colorOf(x.about) : wingById(s.wing).colors, name: x.about!.name, text: this.state(x) }))];
    const note = this.note(), key = JSON.stringify([lines, note, here, f.placeName, f.otherWeather]);
    if (key === this.shown && !now) return;
    this.shown = key;
    const fill = (): Node[] => [h('ul', {}, ...lines.map((l) => h('li', {}, swatch(l.c), h('b', {}, l.name), h('span', {}, l.text)))), ...(note ? [h('p', { class: 'note', role: 'status' }, note)] : [])];
    this.rows = this.rows.filter((r) => r.isConnected);
    for (const r of this.rows) r.replaceChildren(...fill());
    const foot = here ? h('div', { class: 'foot' }, this.send(), this.exit())
      : h('div', { class: 'foot' }, h('button', { class: 'plain first', onclick: () => void f.go() }, f.otherWeather ? 'Back to their weather' : `Back to ${f.placeName}`), h('button', { class: 'plain', onclick: () => f.bring() }, f.otherWeather ? 'This weather for all' : 'Bring them here'), this.exit());
    this.strip.replaceChildren(h('p', { class: 'lb' }, here ? 'Flying together' : f.otherWeather ? 'Your friends fly in another weather' : `Your friends are at ${f.placeName}`), ...fill(), foot);
  }

  /** For the report: how the others did. */
  table(): HTMLElement | null {
    const f = this.friends, u = this.units, all = [...f.list.values()].filter((x) => x.about);
    if (!all.length) return null;
    const e = h('table', { class: 'others' }), draw = () => {
      const row = (name: string, r: { time: number; gain: number; far: number } | null, text = '') => h('tr', {}, h('th', { scope: 'row' }, name), ...(r ? [duration(r.time), u.altText(r.gain), u.dist(r.far)] : [text, '', '']).map((t) => h('td', {}, t)));
      e.replaceChildren(h('tr', {}, h('td', {}), ...['Airtime', 'Gained', 'Furthest'].map((t) => h('th', { scope: 'col' }, t))), row('You', f.best), ...all.filter((x) => f.list.has(x.id) || x.about?.best).map((x) => {
        const m = x.now, air = m && m.phase === 'fly';
        return row(x.about!.name, air ? { time: m.time, gain: x.gain, far: x.far } : x.about!.best, 'has not flown yet');
      }));
    };
    draw();
    const t = setInterval(() => { if (e.isConnected) draw(); else clearInterval(t); }, 1000);
    return e;
  }
}
