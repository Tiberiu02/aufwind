/**
 * Keeps the program in the browser: later visits start at once and even without a line, and a page that stays open
 * while a new edition is published still finds its own parts. The page itself is always asked for from the server
 * first, so a new edition shows with the next visit; the parts carry their contents in their names and never change.
 * Pieces of maps do not pass through here. vite.config.ts fills in the list of parts.
 */
const PARTS = [], STORE = 'aufwind-program', HOME = new URL('./', self.location).href;

self.addEventListener('install', (e) => e.waitUntil((async () => {
  const box = await caches.open(STORE), have = new Set((await box.keys()).map((q) => q.url));
  await Promise.all(PARTS.map((p) => HOME + p).filter((u) => !have.has(u)).map((u) => box.add(u)));
  await self.skipWaiting();
})()));

self.addEventListener('activate', (e) => e.waitUntil((async () => {
  // the edition before this one may still be open somewhere: only what is older than that goes
  const box = await caches.open(STORE), note = HOME + 'editions', had = await box.match(note), lists = [PARTS, ...(had ? await had.json() : [])].slice(0, 2), keep = new Set([HOME, note, ...lists.flat().map((p) => HOME + p)]);
  await box.put(note, new Response(JSON.stringify(lists)));
  for (const q of await box.keys()) if (!keep.has(q.url)) await box.delete(q);
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const q = e.request, u = q.url.split(/[?#]/)[0];
  if (q.method !== 'GET' || !u.startsWith(HOME)) return;
  if (u.startsWith(HOME + 'assets/')) e.respondWith(part(q, u));
  else if (q.mode === 'navigate' && (u === HOME || u === HOME + 'index.html')) e.respondWith(page(e));
});

async function part(q, u) {
  const box = await caches.open(STORE);
  return (await box.match(u)) ?? fetch(q);
}

async function page(e) {
  const box = await caches.open(STORE);
  const fresh = fetch(e.request).then((r) => { if (r.ok) e.waitUntil(box.put(HOME, r.clone())); return r; });
  // no line, or one that hardly answers
  const quick = await Promise.race([fresh.catch(() => null), new Promise((r) => setTimeout(r, 3000, null))]);
  return quick ?? (await box.match(HOME)) ?? fresh;
}
