/** In-flight display: the instrument, map, notices, touch brakes and buttons. */
import * as THREE from 'three';
import { DEG, clamp, wrap360, wrapPi } from '../core/math';
import { CAMERA_NAMES, type CameraRig } from '../game/camera';
import type { Input } from '../game/input';
import type { Session } from '../game/session';
import type { Store, Units } from '../game/store';
import type { World } from '../game/world';
import { MEDALS, type Medal } from '../game/challenges';
import { ICON, calm, compass, duration, h, press, svg } from './dom';
import { MapView, type MapMarks } from './map';
import { attribution } from '../world/sources';

export interface HudHooks {
  ears(): void;
  /** A shout to the friends who fly along. */
  call(): void;
  pause(): void;
  camera(): void;
  mute(): void;
  marks(): Partial<MapMarks>;
}

export class Hud {
  readonly root: HTMLElement;
  /** Picture for the instrument on the pilot's flight deck. */
  readonly deckTexture: THREE.CanvasTexture;
  private readonly deck: CanvasRenderingContext2D;
  private readonly f: Record<string, HTMLElement> = {};
  private readonly bar: HTMLElement;
  private readonly windArrow: HTMLElement;
  private readonly navArrow: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly noticeText: HTMLElement;
  private readonly mapCanvas: HTMLCanvasElement;
  private readonly bigMap: HTMLElement;
  private readonly bigCanvas: HTMLCanvasElement;
  private readonly launchBtn: HTMLElement;
  private readonly barBtn: HTMLElement;
  private readonly earsBtn: HTMLElement;
  private readonly toggles: [HTMLElement, HTMLElement];
  private readonly score: HTMLElement;
  private readonly feats: HTMLElement;
  private readonly soundBtn: HTMLElement;
  private readonly callBtn: HTMLElement;
  private readonly attrib: HTMLElement;
  private map: MapView | null = null;
  private timer = 0;
  private reach = 9;
  private deckTimer = 0;
  private mapTimer = 0;
  private noticeUntil = 0;
  private quietUntil = 0;
  private sticky = '';
  /** When the hint on show was last the right one. */
  private wanted = 0;
  private bigScale = 1;
  /** What the navigation arrow points to instead of the landing field, with the distance left in the race. */
  goal: { x: number; z: number; name: string; left: number } | null = null;
  mapOpen = false;

  constructor(parent: HTMLElement, private readonly input: Input, private readonly rig: CameraRig, private readonly units: Units, private readonly store: Store, private readonly hooks: HudHooks) {
    const cv = document.createElement('canvas');
    cv.width = 384; cv.height = 234;
    this.deck = cv.getContext('2d')!;
    this.deck.scale(1.5, 1.5);
    this.deckTexture = new THREE.CanvasTexture(cv);
    this.deckTexture.colorSpace = THREE.NoColorSpace;

    // a number, its unit, and below them what it is
    const field = (id: string, label: string, cls = '') => {
      const b = h('b', {}, '0'), unit = h('i'), s = h('span', {}, label);
      this.f[id] = b; this.f[id + 'U'] = unit; this.f[id + 'L'] = s;
      return h('div', { class: `f ${id} ${cls}` }, h('div', { class: 'v' }, b, unit), s);
    };
    this.bar = h('i');
    this.windArrow = h('div', { class: 'arrow' }, svg('<path d="M12 21V4M5.5 10.5L12 4l6.5 6.5"/>', 24, 'stroke-width="2.6"'));
    this.navArrow = h('div', { class: 'arrow' }, svg('<path d="M12 3l6.5 17L12 16l-6.5 4z" fill="currentColor"/>', 22));
    const wind = field('wind', 'wind');
    wind.prepend(this.windArrow);
    const nav = field('nav', 'landing');
    nav.prepend(this.navArrow);
    const lcd = h('div', { class: 'lcd', role: 'group', 'aria-label': 'Flight instrument' },
      h('div', { class: 'vbar' }, this.bar), field('vario', 'climb'), field('alt', 'altitude'), field('agl', 'above ground'),
      field('speed', 'speed'), wind, nav, field('glide', 'glide', 'wide'), field('time', 'airtime', 'wide'));

    this.noticeText = h('span');
    this.notice = h('div', { class: 'notice', role: 'status' }, this.noticeText);
    this.mapCanvas = h('canvas', { class: 'minimap', width: 360, height: 360, title: 'Open the map (M)' });
    press(this.mapCanvas, () => this.toggleMap());
    this.bigCanvas = h('canvas');
    this.bigMap = h('div', { class: 'bigmap', hidden: true }, this.bigCanvas,
      press(h('button', { class: 'tool close', 'aria-label': 'Close map' }, svg(ICON.close)), () => this.toggleMap()));
    this.pinchMap();
    this.bigCanvas.addEventListener('wheel', (e) => { e.preventDefault(); this.bigScale = clamp(this.bigScale * Math.exp(e.deltaY * 0.001), 0.2, 4); }, { passive: false });

    this.soundBtn = press(h('button', { class: 'tool', 'aria-label': 'Turn the sound off', title: 'Sound (N)' }, svg(ICON.sound)), () => hooks.mute());
    const tools = h('div', { class: 'tools' },
      press(h('button', { class: 'tool', 'aria-label': 'Pause', title: 'Pause (Esc)' }, svg(ICON.pause)), () => hooks.pause()),
      press(h('button', { class: 'tool', 'aria-label': 'Change camera', title: 'Camera (C)' }, svg(ICON.camera)), () => hooks.camera()),
      press(h('button', { class: 'tool', 'aria-label': 'Map', title: 'Map (M)' }, svg(ICON.map)), () => this.toggleMap()),
      this.soundBtn,
      this.callBtn = press(h('button', { class: 'tool call', hidden: true, 'aria-label': 'Call your friends', title: 'Call your friends (J)' }, svg(ICON.hand)), () => hooks.call()));

    this.launchBtn = h('button', { class: 'run', 'aria-label': 'Hold to run' }, 'Hold to run');
    let runner = -1;
    this.launchBtn.addEventListener('touchstart', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false }); // holding it is no long press
    this.launchBtn.addEventListener('pointerdown', (e) => { e.preventDefault(); runner = e.pointerId; input.launchButton = true; this.launchBtn.classList.add('on'); });
    // In the air the speed bar takes this button's place, so lifting the thumb must not count as a tap on it.
    for (const n of ['pointerup', 'pointercancel', 'blur']) addEventListener(n, (e) => {
      if (!input.launchButton || (e instanceof PointerEvent && e.pointerId !== runner)) return;
      input.launchButton = false;
      this.launchBtn.classList.remove('on');
      this.quietUntil = performance.now() + 1000;
    });
    this.barBtn = press(h('button', { class: 'barbtn', 'aria-label': 'Speed bar' }, svg(ICON.foot, 24), h('span', {}, 'Speed bar')), () => this.stepBar());
    this.earsBtn = press(h('button', { class: 'barbtn', 'aria-label': 'Big ears' }, svg(ICON.ears, 24), h('span', {}, 'Big ears')), () => hooks.ears());
    const toggle = (side: 0 | 1) => h('div', { class: `brake b${side}` }, h('div', { class: 'cord' }), h('div', { class: 'grip' }, svg('<path d="M12 1.5L4.6 15.2h14.8z" stroke="#0c0f11" stroke-opacity=".45" stroke-width="3.4"/><path d="M12 1.5L4.6 15.2h14.8z" stroke-width="2.2"/><rect x="2.6" y="13.4" width="18.8" height="4.9" rx="2.4" fill="#15181a" stroke="#fff" stroke-opacity=".55" stroke-width=".5"/>', 62)));
    this.toggles = [toggle(0), toggle(1)];
    this.score = h('div', { class: 'score', hidden: true });
    this.feats = h('div', { class: 'feats', role: 'status' });

    this.root = h('div', { class: 'hud', hidden: true }, ...this.toggles, lcd, this.notice, this.mapCanvas, tools, h('div', { class: 'pedals' }, this.earsBtn, this.barBtn, this.launchBtn), this.attrib = h('p', { class: 'attrib' }), this.score, this.feats, this.bigMap);
    // A button that keeps the focus would react to the space bar, which is for running.
    this.root.addEventListener('click', () => (document.activeElement as HTMLElement | null)?.blur());
    parent.append(this.root);
  }

  /** Two fingers on the big map, like the wheel. */
  private pinchMap() {
    const c = this.bigCanvas, at = new Map<number, [number, number]>(), gap = () => { const [a, b] = [...at.values()]; return b ? Math.max(30, Math.hypot(a[0] - b[0], a[1] - b[1])) : 0; };
    c.addEventListener('pointerdown', (e) => { at.set(e.pointerId, [e.clientX, e.clientY]); });
    c.addEventListener('pointermove', (e) => {
      if (!at.has(e.pointerId)) return;
      const was = gap();
      at.set(e.pointerId, [e.clientX, e.clientY]);
      if (was) { this.bigScale = clamp((this.bigScale * was) / gap(), 0.2, 4); this.mapTimer = 0; }
    });
    for (const n of ['pointerup', 'pointercancel'] as const) c.addEventListener(n, (e) => at.delete(e.pointerId));
  }

  private stepBar() {
    if (this.input.launchButton || performance.now() < this.quietUntil) return;
    const v = this.input.barButton >= 1 ? 0 : this.input.barButton >= 0.5 ? 1 : 0.5;
    this.input.barButton = v;
    this.barBtn.dataset.step = String(v);
  }

  /** Standing in the challenge being flown: one big line and one small one; empty hides it. */
  setScore(big: string, small = '') {
    const key = big + '|' + small;
    if (key === this.scoreKey) return;
    this.scoreKey = key;
    this.score.hidden = !big;
    this.score.replaceChildren(h('b', {}, big), h('span', {}, small));
  }
  private scoreKey = '';

  /** A line that pops up in the middle of the view and floats away. */
  feat(text: string, extra = '') {
    const e = h('p', {}, text, extra ? h('em', {}, extra) : null);
    this.feats.append(e);
    while (this.feats.children.length > 3) this.feats.firstElementChild!.remove();
    setTimeout(() => e.remove(), 2400);
  }

  medal(m: Medal, name: string, result: string) {
    this.prize(`m${m}`, `${MEDALS[m]} for ${name.toLowerCase()}`, result);
  }

  /** A mountain flown over. */
  summit(name: string, text: string) {
    this.prize('peak', name, text);
  }

  private readonly prizes: HTMLElement[] = [];
  private prizeTimer = 0;
  /** What has been won is shown one after the other. */
  private prize(medal: string, title: string, text: string) {
    this.prizes.push(h('div', { class: 'won', role: 'status' }, h('i', { class: `medal ${medal}` }), h('p', {}, h('b', {}, title), h('span', {}, text))));
    if (this.prizes.length === 1) this.award();
  }
  private award() {
    const e = this.prizes[0];
    if (!e) return;
    const ms = this.prizes.length > 1 ? 2800 : 5000;
    e.style.animationDuration = `${ms}ms`;
    this.root.append(e);
    this.prizeTimer = window.setTimeout(() => { e.remove(); this.prizes.shift(); this.award(); }, ms);
  }

  /** Everything for a new flight, not to be seen before `show`. */
  begin(world: World) {
    this.root.style.visibility = 'hidden';
    this.timer = this.mapTimer = 0;
    this.setScore('');
    this.feats.replaceChildren();
    clearTimeout(this.prizeTimer);
    this.prizes.splice(0)[0]?.remove();
    this.goal = null;
    this.map = new MapView(world.site, world.geo);
    this.attrib.textContent = attribution(world.site.imagery);
    this.input.barButton = 0;
    this.barBtn.dataset.step = '0';
    this.say('', 0);
    this.sticky = '';
    this.mapOpen = false;
    this.mapCanvas.style.visibility = '';
    this.bigMap.hidden = true;
    this.bigScale = 1;
    this.root.hidden = false;
  }

  show() {
    this.root.style.visibility = '';
    this.root.style.animation = 'none'; // start it anew
    void this.root.offsetWidth;
    this.root.style.animation = '';
  }

  hide() {
    this.root.hidden = true;
  }

  private rects: [number, number, number, number][] = [];
  private rectsAt = -1e9;
  /** Where instrument, map and buttons cover the view: left, top, right, bottom. */
  covers(): [number, number, number, number][] {
    if (this.root.hidden) return [];
    const now = performance.now();
    if (now - this.rectsAt > 400) {
      this.rectsAt = now;
      this.rects = [...this.root.querySelectorAll<HTMLElement>('.lcd, .minimap, .tool, .notice.show, .score, .won, .attrib')].filter((e) => !e.closest('.bigmap') && e.style.visibility !== 'hidden').map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom] as [number, number, number, number]; }).filter((b) => b[2] - b[0] > 4);
    }
    return this.rects;
  }

  /** Friends fly along. */
  company(there: boolean) {
    if (this.callBtn.hidden === there) this.callBtn.hidden = !there;
  }

  setMuted(m: boolean) {
    this.soundBtn.replaceChildren(svg(m ? ICON.mute : ICON.sound));
    this.soundBtn.ariaLabel = m ? 'Turn the sound on' : 'Turn the sound off';
  }

  /** Show a line of guidance; 0 seconds keeps it until replaced. */
  say(text: string, seconds = 4) {
    this.notice.classList.toggle('show', !!text);
    this.notice.classList.toggle('hint', seconds === 0);
    if (text && text !== this.noticeText.textContent) { // the old line stays while the sign goes away; a new one fades in
      this.noticeText.textContent = text;
      if (!calm()) this.noticeText.animate({ opacity: [0, 1] }, 160);
    }
    this.noticeUntil = seconds > 0 ? performance.now() + seconds * 1000 : text ? Infinity : 0;
  }

  /** Guidance that stays while a situation lasts and never interrupts a timed message. */
  hint(text: string) {
    const now = performance.now();
    if (text === this.sticky) { this.wanted = now; return; }
    // a line that came and went with every gust could not be read; only the urgent ones do not wait
    if (!/^(Now|Run)/.test(text) && now - this.wanted < (text ? 350 : 700)) return;
    this.wanted = now;
    this.sticky = text;
    if (this.noticeUntil === Infinity || performance.now() > this.noticeUntil) this.say(text, 0);
  }

  cameraName() {
    this.say(`${CAMERA_NAMES[this.rig.mode]} camera`, 1.4);
  }

  toggleMap() {
    this.mapOpen = !this.mapOpen;
    this.bigMap.hidden = !this.mapOpen;
    this.mapCanvas.style.visibility = this.mapOpen ? 'hidden' : '';
    this.mapTimer = 0;
  }

  update(dt: number, s: Session, world: World) {
    if (this.noticeUntil && performance.now() > this.noticeUntil) this.say(this.sticky, 0);
    const { input } = this, touch = input.touchMode;
    this.root.classList.toggle('touch', touch);
    this.root.classList.toggle('afoot', s.phase !== 'fly');
    input.free = s.phase === 'ready';
    this.root.classList.toggle('inside', this.rig.mode === 'pilot' && s.phase === 'fly');
    const ground = s.phase !== 'fly' && !s.over;
    const hide = (e: HTMLElement, v: boolean) => { if (e.hidden !== v) e.hidden = v; };
    hide(this.launchBtn, !ground || !touch);
    hide(this.barBtn, ground || !touch || s.over);
    hide(this.earsBtn, ground || !touch || s.over || s.agl < 25);
    if ((this.earsBtn.dataset.step === '1') !== input.ears) this.earsBtn.dataset.step = input.ears ? '1' : '0';

    // ---- brake handles under the thumbs
    for (const side of [0, 1] as const) {
      const t = [...input.touches.values()].find((q) => q.side === side), e = this.toggles[side];
      const pull = side === 0 ? s.g.brakeL : s.g.brakeR;
      if (!touch) continue;
      e.classList.toggle('held', !!t);
      const p = pull.toFixed(2);
      if (e.dataset.pull !== p) { e.dataset.pull = p; e.style.setProperty('--pull', p); }
      if (t) {
        const y = clamp(t.y, t.y0, t.y0 + t.travel);
        e.style.transform = `translate(${t.x}px, ${y}px)`;
      } else e.style.transform = '';
    }

    const v = s.vario;
    const reach = Math.round(clamp(v / 5, -1, 1) * 100) / 100;
    if (reach !== this.reach) {
      this.reach = reach;
      this.bar.style.transform = `scaleY(${reach})`; // stretched, not laid out anew: this happens in nearly every picture
      this.bar.className = reach >= 0 ? 'up' : 'down';
    }

    this.timer -= dt;
    if (this.timer <= 0) {
      this.timer = 0.12;
      this.fields(s, world);
      // The instrument on the flight deck only needs care while it can be read.
      if (this.rig.mode === 'pilot' || --this.deckTimer < 0) { this.deckTimer = 10; this.drawDeck(s, world); }
    }
    this.mapTimer -= dt;
    if (this.mapTimer <= 0 && this.map) {
      this.mapTimer = this.mapOpen ? 0.12 : 0.25;
      const g = s.g;
      const m: MapMarks = { x: g.pos[0], z: g.pos[2], course: s.phase === 'fly' ? s.course : s.heading, track: s.track, target: s.target, launch: s.launchPos, ...this.hooks.marks() };
      const c = this.mapCanvas.getContext('2d')!;
      if (getComputedStyle(this.mapCanvas).display !== 'none') {
        const mpp = clamp(1.6 + s.agl / 260, 2.2, 8);
        this.map.draw(c, 360, 360, g.pos[0], g.pos[2], mpp, m, 2);
      }
      if (this.mapOpen) {
        const r = this.bigCanvas.getBoundingClientRect(), pr = Math.min(2, devicePixelRatio || 1);
        const w = Math.round(r.width * pr), hh = Math.round(r.height * pr);
        if (this.bigCanvas.width !== w || this.bigCanvas.height !== hh) { this.bigCanvas.width = w; this.bigCanvas.height = hh; }
        const span = Math.max(3500, Math.hypot(g.pos[0] - s.target.x, g.pos[2] - s.target.z) * 1.35);
        this.map.draw(this.bigCanvas.getContext('2d')!, w, hh, (g.pos[0] + s.target.x) / 2, (g.pos[2] + s.target.z) / 2, (span / Math.min(w, hh)) * this.bigScale, m, pr, pr < 1.5 ? 1 : 0);
      }
    }
  }

  /** What stands in the fields; reading it back from the page would be slower. */
  private readonly written: Record<string, string> = {};

  private nav(s: Session, world: World) {
    const g = s.g, to = this.goal ?? s.target, dx = to.x - g.pos[0], dz = to.z - g.pos[2], d = Math.hypot(dx, dz);
    const bearing = Math.atan2(dx, -dz), ty = world.heightAt(s.target.x, s.target.z);
    const arrive = g.pos[1] - 1 - ty - (this.goal?.left ?? d) / (s.wing.trimGlide * 0.88);
    return { d, bearing, arrive };
  }

  private fields(s: Session, world: World) {
    const { f, units: u } = this, g = s.g, tight = innerWidth < 600 || innerHeight <= 520, tiny = innerWidth < 385; // asked before anything is written, or the page would lay itself out twice
    const was = this.written, set = (k: string, v: string) => { if (was[k] !== v) f[k].textContent = was[k] = v; };
    const v = u.vario(s.vario);
    set('vario', /^\d/.test(v) ? `+${v}` : v); set('varioU', u.varioUnit);
    f.vario.className = s.vario > 0.1 ? 'climb' : s.vario < -2 ? 'sink' : '';
    // where there is no room the unit takes the place of the words
    if (tight) set('varioL', u.varioUnit); else set('varioL', /^\d/.test(v) ? 'climb' : s.vario > 0 ? 'climbing' : 'sinking');
    set('alt', String(u.alt(g.pos[1] - 1))); set('altU', u.altUnit);
    set('agl', String(u.alt(s.agl))); set('aglU', u.altUnit); set('aglL', tight ? 'over ground' : 'above ground');
    set('speed', String(u.speed(s.groundSpeed))); set('speedU', u.speedUnit); set('speedL', tight ? u.speedUnit : 'speed');
    set('glide', Number.isFinite(s.glideRatio) && s.phase === 'fly' ? (s.glideRatio > 60 ? '60+' : s.glideRatio.toFixed(1)) : '–');
    const wx = s.wind[0], wz = s.wind[2], ws = Math.hypot(wx, wz), from = wrap360(Math.atan2(-wx, wz) / DEG);
    const facing = this.rig.mode === 'spectator' ? 0 : s.phase === 'fly' ? g.heading : s.heading;
    this.windArrow.style.transform = `rotate(${wrapPi((from + 180) * DEG - facing) / DEG}deg)`;
    set('wind', String(u.speed(ws))); set('windU', u.speedUnit); set('windL', tiny ? 'wind' : `wind ${compass(from)}`);
    const n = this.nav(s, world);
    this.navArrow.style.transform = `rotate(${wrapPi(n.bearing - facing) / DEG}deg)`;
    const [far, unit] = u.dist(n.d).split(' ');
    set('nav', far); set('navU', unit);
    const arr = `${n.arrive >= 0 ? '+' : '−'}${Math.abs(u.alt(n.arrive))} ${u.altUnit}`;
    set('navL', this.goal ? `${this.goal.name.replace('turnpoint', 'point')}${this.goal.name === 'rising air' ? '' : `, ${arr}`}` : n.d < 60 ? 'landing field' : `arrive ${arr}`);
    f.navL.className = n.arrive < 0 ? 'low' : '';
    set('time', duration(s.flightTime));
  }

  /** The same numbers on the flight deck, in less room: arrows instead of words. */
  private drawDeck(s: Session, world: World) {
    const c = this.deck, u = this.units, W = 256, H = 156, ink = '#0c120c', n = this.nav(s, world);
    c.fillStyle = '#d5dbce'; c.fillRect(0, 0, W, H);
    // vario tape
    const v = clamp(s.vario / 5, -1, 1);
    c.fillStyle = v >= 0 ? '#0b7a3b' : '#c4261a';
    c.fillRect(8, 78 - Math.max(0, v) * 70, 19, Math.abs(v) * 70);
    c.fillStyle = c.strokeStyle = ink;
    c.fillRect(6, 77, 23, 2);
    c.lineWidth = 1;
    c.strokeRect(6.5, 6.5, 22, 143);
    c.beginPath(); c.moveTo(34, 60); c.lineTo(250, 60); c.moveTo(34, 107); c.lineTo(250, 107); c.stroke();
    /** A number with its unit, from the left or up to the right edge; returns where it begins. */
    const put = (t: string, unit: string, y: number, right: boolean, size = 28) => {
      const big = `700 ${size}px "B612", sans-serif`, small = '400 13px "B612", sans-serif';
      c.font = small;
      const end = unit ? c.measureText(unit).width + 4 : 0;
      c.font = big;
      const w = c.measureText(t).width, x = right ? 249 - end - w : 37;
      c.fillText(t, x, y);
      c.font = small;
      c.fillText(unit, x + w + 4, y);
      return x;
    };
    const arrow = (x: number, y: number, a: number, solid: boolean) => {
      c.save();
      c.translate(x, y); c.rotate(a);
      c.beginPath();
      if (solid) { c.moveTo(0, -11); c.lineTo(8, 10); c.lineTo(0, 5); c.lineTo(-8, 10); c.closePath(); c.fill(); }
      else { c.moveTo(0, 10); c.lineTo(0, -9); c.moveTo(-6, -2); c.lineTo(0, -9); c.lineTo(6, -2); c.lineWidth = 2.6; c.stroke(); }
      c.restore();
    };
    const climb = u.vario(s.vario), wind = Math.hypot(s.wind[0], s.wind[2]), facing = s.phase === 'fly' ? s.g.heading : s.heading;
    put(/^\d/.test(climb) ? `+${climb}` : climb, u.varioUnit, 48, false, u.varioUnit.length > 4 ? 36 : 44);
    arrow(put(String(u.speed(wind)), '', 45, true) - 17, 35, Math.atan2(s.wind[0], -s.wind[2]) - facing, false);
    const feet = u.altUnit === 'ft'; // five digits
    put(String(u.alt(s.g.pos[1] - 1)), u.altUnit, 95, false, feet ? 24 : 28);
    const x = put(String(u.alt(s.agl)), feet ? '' : u.altUnit, 95, true, feet ? 24 : 28) - 16; // height over ground: an arrow down to a line
    arrow(x, 80, Math.PI, false);
    c.fillRect(x - 9, 93, 18, 2.5);
    put(String(u.speed(s.groundSpeed)), u.speedUnit, 143, false);
    const [far, unit] = u.dist(n.d).split(' ');
    arrow(put(far, unit, 143, true) - 17, 133, n.bearing - facing, true);
    this.deckTexture.needsUpdate = true;
  }

  get settings() {
    return this.store.settings;
  }
}
