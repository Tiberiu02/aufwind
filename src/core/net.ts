/** Downloads that do not wait for ever: a map server that has stopped answering is asked again. */

/** How long to wait for the first and the later answers, and for the rest of a file, ms. */
const ANSWER = [15000, 20000, 30000], BODY = 60000;

/**
 * @param read takes what is needed from the answer
 * @param fresh ask the server whether what the browser has kept is still good. Pieces of maps stay the same for
 * months, but most servers let them count as new for an hour only: asking again would delay every later visit.
 * @returns null if the server says there is no such file
 */
export async function download<T>(url: string, read: (r: Response) => Promise<T>, signal?: AbortSignal, tries = 4, fresh = false): Promise<T | null> {
  for (let i = 0; ; i++) {
    const stop = new AbortController(), cancel = () => stop.abort();
    signal?.addEventListener('abort', cancel);
    if (signal?.aborted) cancel();
    let timer = setTimeout(cancel, ANSWER[Math.min(i, ANSWER.length - 1)]);
    try {
      const r = await fetch(url, { signal: stop.signal, mode: 'cors', credentials: 'omit', cache: fresh || i ? 'default' : 'force-cache' });
      clearTimeout(timer);
      if (r.ok) { timer = setTimeout(cancel, BODY); return await read(r); }
      if (r.status < 500 && r.status !== 429) return null;
    } catch (e) {
      if (signal?.aborted) throw e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
    }
    if (i + 1 >= tries) throw new Error('network');
    await new Promise((f) => setTimeout(f, 350 * 2 ** i));
  }
}

export const blobOf = (r: Response) => r.blob();
