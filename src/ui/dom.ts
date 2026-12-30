/** Tiny helper for building interface elements. */
type Child = Node | string | null | undefined | false;
type Props = Record<string, unknown> & { class?: string };

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.className = String(v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k in e && typeof v !== 'string') (e as unknown as Record<string, unknown>)[k] = v;
    else e.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children) if (c || c === '') e.append(c as Node | string);
  return e;
}

export function svg(path: string, size = 22, extra = ''): HTMLElement {
  const s = document.createElement('span');
  s.className = 'icon';
  s.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${path}</svg>`;
  return s;
}

/**
 * A button for the time in the air. Browsers make a click only of a lone finger, so with a thumb on a brake
 * the other hand could not press anything: here a tap counts by itself.
 */
export function press(e: HTMLElement, act: () => void) {
  let id = -1, x = 0, y = 0;
  e.addEventListener('pointerdown', (p) => { if (p.pointerType !== 'mouse') { id = p.pointerId; x = p.clientX; y = p.clientY; } });
  e.addEventListener('pointercancel', () => { id = -1; });
  e.addEventListener('pointerup', (p) => {
    if (p.pointerId !== id) return;
    id = -1;
    if (Math.hypot(p.clientX - x, p.clientY - y) < 14) act();
  });
  e.addEventListener('touchend', (t) => { if (t.cancelable) t.preventDefault(); }); // no click after it, which would land on whatever has opened
  e.addEventListener('click', act);
  return e;
}

export const ICON = {
  pause: '<path d="M8 5v14M16 5v14"/>',
  camera: '<path d="M3 8h4l2-3h6l2 3h4v11H3z"/><circle cx="12" cy="13" r="3.6"/>',
  map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14"/>',
  sound: '<path d="M4 9v6h4l5 4V5L8 9zM16.5 8.5a5 5 0 010 7M19 6a8.5 8.5 0 010 12"/>',
  mute: '<path d="M4 9v6h4l5 4V5L8 9zM17 9.5l5 5M22 9.5l-5 5"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.6M12 18.6v2.6M2.8 12h2.6M18.6 12h2.6M5.5 5.5l1.8 1.8M16.7 16.7l1.8 1.8M5.5 18.5l1.8-1.8M16.7 7.3l1.8-1.8"/>',
  close: '<path d="M5 5l14 14M19 5L5 19"/>',
  foot: '<path d="M4 17h16M6 17V7M18 17V7M6 11h12"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  back: '<path d="M14 5l-7 7 7 7"/>',
  hand: '<path d="M7.4 12.6V6.3a1.45 1.45 0 012.9 0v4.9M10.3 11V4.4a1.45 1.45 0 012.9 0V11M13.2 11V5.4a1.45 1.45 0 012.9 0v6M16.1 9.4a1.45 1.45 0 012.9 0v4.9c0 4-2.4 6.7-6.2 6.7-3.1 0-4.6-1.5-6-4.1l-2.3-4.3a1.4 1.4 0 012.5-1.4l1.4 2.2"/>',
  ears: '<path d="M6 11c2-4.5 10-4.5 12 0M6 11l-3.5 1 .8 4M18 11l3.5 1-.8 4M6 11l6 9 6-9"/>',
};

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
export const compass = (deg: number) => POINTS[Math.round((((deg % 360) + 360) % 360) / 22.5) % 16];

export function duration(s: number) {
  s = Math.max(0, Math.floor(s));
  const hh = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return hh ? `${hh}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
}

export const clock = (t: number) => { const m = Math.round(t * 60); return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`; };

export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Puts everything beside `top` out of reach of keys and screen readers until the returned function is called, which also gives the focus back. */
export function alone(top: HTMLElement) {
  const from = document.activeElement, others = [...top.parentElement!.children].filter((e): e is HTMLElement => e instanceof HTMLElement && e !== top && !e.inert);
  for (const e of others) e.inert = true;
  return () => {
    for (const e of others) e.inert = false;
    // not to a button of the flight display: it would react to the space bar, which is for running
    if (from instanceof HTMLElement && from.isConnected && !from.closest('.hud')) from.focus({ preventScroll: true });
  };
}
