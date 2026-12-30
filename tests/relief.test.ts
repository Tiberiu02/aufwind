import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { FromWorker, NodeResult, ToWorker } from '../src/workers/protocol';

/** Mountains with ridges and gullies, by position in the world, 0..1. */
const ground = (u: number, v: number) => { const x = u * 4e7, y = v * 4e7; return 1500 + 700 * Math.sin(x / 2100) * Math.cos(y / 2600) + 160 * Math.sin(x / 410 + y / 530) + 40 * Math.sin(x / 130 - y / 170); };

let down = false;
const asked: string[] = [], got: FromWorker[] = [];
let worker: { onmessage(e: { data: ToWorker }): void };
interface Pic { url: string; width: number; height: number; close(): void }
beforeAll(async () => {
  class Canvas {
    pic: Pic | null = null;
    constructor(readonly width: number, readonly height: number) {}
    getContext() {
      const self = this, known: Record<string, unknown> = {
        drawImage(b: Pic) { self.pic = b; },
        getImageData(_x: number, _y: number, w: number, h: number) {
          const d = new Uint8ClampedArray(w * h * 4).fill(120), q = /mapterhorn\.com\/(\d+)\/(\d+)\/(\d+)/.exec(self.pic?.url ?? '');
          if (q) for (let j = 0, o = 0; j < h; j++) for (let i = 0; i < w; i++, o += 4) {
            const n = 2 ** +q[1], e = ground((+q[2] + (i + 0.5) / 512) / n, (+q[3] + (j + 0.5) / 512) / n) + 32768;
            d[o] = e >> 8; d[o + 1] = e & 255; d[o + 2] = Math.floor((e % 1) * 256); d[o + 3] = 255;
          }
          return { data: d };
        },
      };
      return new Proxy(known, { get: (t, k) => t[k as string] ?? (() => {}), set: () => true });
    }
    transferToImageBitmap() { return { close() {} }; }
  }
  vi.stubGlobal('OffscreenCanvas', Canvas);
  vi.stubGlobal('createImageBitmap', async (b: { url: string }) => ({ url: b.url, width: 256, height: 256, close() {} }));
  vi.stubGlobal('fetch', async (url: string) => { if (down) throw new TypeError('no line'); if (url.includes('mapterhorn')) asked.push(url.replace(/.*com\//, '').replace('.webp', '')); return { ok: true, status: 200, blob: async () => ({ url, size: 9999 }), json: async () => ({ tiles: [] }), arrayBuffer: async () => new ArrayBuffer(0) }; });
  worker = { postMessage: (m: FromWorker) => { got.push(m); } } as never;
  vi.stubGlobal('self', worker);
  await import('../src/workers/terrain.worker');
});
afterAll(() => { vi.unstubAllGlobals(); });

const fresh = () => { asked.length = 0; worker.onmessage({ data: { type: 'init', imageryUrl: 'https://photos/{z}/{x}/{y}', imageryMax: 20, paint: false, elevationUrl: 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp', elevationMax: 16, cells: 32, relief: 128, lidar: false, grade: [1, 1, 1], photoSun: [0.3, 0.8, 0.5], tint: [1, 1, 1] } }); };
async function piece(z: number, x: number, y: number) {
  got.length = 0;
  worker.onmessage({ data: { type: 'node', id: 1, z, x, y, size: 4e7 / 2 ** z } });
  while (!got.length) await new Promise((r) => setTimeout(r, 2));
  return got[0] as NodeResult;
}

it('does without the next elevation tile at the edge of one, and looks the same', async () => {
  for (const [z, x, y] of [[14, 8540, 5776], [15, 17083, 11559]]) { // the first and the last quarter of a tile
    fresh();
    const alone = await piece(z, x, y);
    expect(alone.type).toBe('node');
    expect(asked.filter((u) => u.startsWith(`${z - 2}/`))).toEqual([`${z - 2}/${x >> 2}/${y >> 2}`]);
    // with all tiles around at hand
    for (const [i, j] of [[-1, -1], [1, 1], [-1, 1], [1, -1], [0, 1], [1, 0], [-1, 0], [0, -1]]) await piece(z, x + i * 4, y + j * 4);
    const exact = await piece(z, x, y);
    expect(exact.heights).toEqual(alone.heights);
    let sum = 0, worst = 0;
    for (let o = 0; o < exact.geo.length; o++) if (o % 4 < 3) { const d = Math.abs(exact.geo[o] - alone.geo[o]); sum += d; worst = Math.max(worst, d); }
    expect(sum / (exact.geo.length * 0.75)).toBeLessThan(1);
    expect(worst).toBeLessThan(40);
  }
});

it('hands over no piece at all rather than one at the height of the sea when the line is cut', async () => {
  fresh();
  down = true;
  expect((await piece(14, 8541, 5777)).type).toBe('error');
  down = false;
  const back = await piece(14, 8541, 5777);
  expect(back.type).toBe('node');
  expect(back.min).toBeGreaterThan(300);
});
