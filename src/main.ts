import './ui/style.css';
import { App } from './game/app';
import { h } from './ui/dom';

const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
const ui = document.querySelector<HTMLElement>('#ui')!;

function supported() {
  const c = document.createElement('canvas');
  return !!c.getContext('webgl2') && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined';
}

if (!supported()) {
  ui.append(h('div', { class: 'veil' }, h('div', { class: 'box' }, h('h2', {}, 'This browser cannot show the terrain'),
    h('p', {}, 'Aufwind needs WebGL 2. Update your browser, or turn on hardware acceleration in its settings, then reload this page.'))));
} else {
  const app = new App(canvas, ui);
  (window as unknown as { aufwind: App }).aufwind = app;
}

// Once the first visit has loaded what it needs, the program is kept for the next one (see sw.js).
if (import.meta.env.PROD && location.protocol === 'https:') setTimeout(() => void navigator.serviceWorker?.register('./sw.js').catch(() => {}), 30000);
