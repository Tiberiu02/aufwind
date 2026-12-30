/**
 * What is seen while the country is being built: a still of the place, or the last picture before the change.
 * The 3D view lies on top of it and fades in when it is complete.
 */
import { h, svg, ICON } from './dom';

export class Curtain {
  private readonly root = document.querySelector<HTMLElement>('#still')!;
  private readonly frozen = h('canvas', {});
  private readonly name = h('span', { class: 'nm' });
  private readonly line = h('p', { role: 'status' });
  private readonly sign = h('span', { class: 'face' }, this.name);
  private readonly wait: HTMLElement;
  private img: HTMLImageElement | null;
  private shown = '';
  private part = 0;
  private clearing = 0;
  /** The 3D view is hidden. */
  up = true;
  /** When it was hidden. */
  since = performance.now();

  /** @param back what to do when the player does not want to wait */
  constructor(ui: HTMLElement, private readonly view: HTMLCanvasElement, back: () => void) {
    this.img = this.root.querySelector('img');
    this.shown = this.img?.dataset.site ?? '';
    this.root.append(this.frozen);
    this.wait = h('div', { class: 'wait', hidden: true }, h('button', { class: 'tool', 'aria-label': 'Back to the menu', onclick: back }, svg(ICON.back)), h('div', { class: 'board' }, this.sign), this.line);
    ui.append(this.wait);
  }

  /** Is there a still of the place to look at? */
  get picture() {
    return !!this.img;
  }

  /** Keeps the present picture on the screen, unless there is none. Call right after it has been drawn. */
  freeze(picture = true) {
    this.since = performance.now();
    if (this.up) return;
    clearTimeout(this.clearing);
    this.root.style.visibility = '';
    if (!picture) { this.view.classList.remove('lit'); this.up = true; return; }
    const v = this.view, f = this.frozen, k = Math.min(1, 1600 / Math.max(v.width, v.height));
    f.width = Math.max(1, Math.round(v.width * k)); f.height = Math.max(1, Math.round(v.height * k));
    f.getContext('2d')!.drawImage(v, 0, 0, f.width, f.height);
    f.classList.add('on');
    v.classList.remove('lit');
    this.up = true;
  }

  /** The still of a place, or none where it would show another season or time of day. */
  place(site: string | null) {
    if (this.shown === (site ?? '')) return;
    this.shown = site ?? '';
    const old = this.img;
    this.img = null;
    if (!site) { old?.remove(); return; }
    const i = h('img', { alt: '', draggable: 'false' });
    i.src = `${import.meta.env.BASE_URL}stills/${site}.webp`;
    void i.decode().then(() => {
      if (this.shown !== site) return;
      old?.remove();
      this.root.prepend(i);
      this.img = i;
      this.frozen.classList.remove('on');
    }, () => {});
  }

  /** The still lies where the 3D view will be, which the menu moves aside. */
  align(x: number, y: number) {
    this.root.style.setProperty('--x', `${x.toFixed(1)}px`);
    this.root.style.setProperty('--y', `${y.toFixed(1)}px`);
  }

  /** The sign shown while a flight is being prepared; it fills up as the country arrives. */
  announce(name: string | null, text = '', part = 0) {
    this.wait.hidden = name === null;
    if (name === null) { this.part = 0; return; }
    if (this.name.textContent !== name) this.name.textContent = name;
    if (this.line.textContent !== text) this.line.textContent = text;
    this.part = Math.max(this.part, part);
    this.sign.style.setProperty('--part', `${(this.part * 100).toFixed(1)}%`);
  }

  lift() {
    if (!this.up) return;
    this.up = false;
    this.view.classList.add('lit');
    this.clearing = window.setTimeout(() => { this.frozen.classList.remove('on'); this.frozen.width = this.frozen.height = 1; this.root.style.visibility = 'hidden'; }, 1200);
  }
}
