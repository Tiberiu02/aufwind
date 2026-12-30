import { afterEach, describe, expect, it, vi } from 'vitest';
import { download } from '../src/core/net';

const text = (r: Response) => r.text();
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('downloads', () => {
  it('asks again when a server never answers', async () => {
    vi.useFakeTimers();
    let n = 0;
    vi.stubGlobal('fetch', (_: string, o: RequestInit) => (++n === 1 ? new Promise((_, no) => o.signal!.addEventListener('abort', () => no(new Error('aborted')))) : Promise.resolve(new Response('map'))));
    const p = download('x', text);
    await vi.advanceTimersByTimeAsync(20000);
    expect(await p).toBe('map');
    expect(n).toBe(2);
  });
  it('tells a missing file from a broken server', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', () => Promise.resolve(new Response('', { status: 404 })));
    expect(await download('x', text)).toBeNull();
    let n = 0;
    vi.stubGlobal('fetch', () => { n++; return Promise.resolve(new Response('', { status: 503 })); });
    const p = download('x', text).catch((e: Error) => e.message);
    await vi.advanceTimersByTimeAsync(10000);
    expect(await p).toBe('network');
    expect(n).toBe(4);
  });
  it('stops at once when it is no longer needed', async () => {
    const c = new AbortController();
    vi.stubGlobal('fetch', (_: string, o: RequestInit) => new Promise((_, no) => o.signal!.addEventListener('abort', () => no(new Error('aborted')))));
    const p = download('x', text, c.signal).catch((e: Error) => e.message);
    c.abort();
    expect(await p).toBe('aborted');
  });
});
