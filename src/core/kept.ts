/** What takes long to work out is kept in the browser for the next visit. Where there is no such store it is worked out again. */
const STORE = 'aufwind-made';

const soon = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<undefined>((r) => setTimeout(r, ms))]).catch(() => undefined);

/**
 * @param maker address of the worker that makes it. It changes with every new edition of the worker, and then what the old one made goes.
 * @param what what is asked of it
 */
export async function kept(maker: string, what: string, make: () => Promise<Uint8Array<ArrayBuffer>>): Promise<Uint8Array<ArrayBuffer>> {
  if (!import.meta.env.PROD || typeof caches === 'undefined') return make();
  const key = `${new URL(maker, location.href)}?${what}`, box = await soon(caches.open(STORE), 500), had = await soon(Promise.resolve(box?.match(key)), 500);
  const old = had && await soon(had.arrayBuffer(), 2000);
  if (old?.byteLength) return new Uint8Array(old);
  const made = await make();
  if (box) void store(box, key, new Response(made.slice()));
  return made;
}

async function store(box: Cache, key: string, r: Response) {
  try {
    await box.put(key, r);
    const maker = key.split('?')[0], name = maker.replace(/-[^/-]{8}\.js$/, '-');
    for (const q of await box.keys()) if (q.url.startsWith(name) && !q.url.startsWith(maker)) await box.delete(q);
  } catch { /* full, or not allowed */ }
}
