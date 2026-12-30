/** The secret in the link of a group, the weather that goes with it, and what the relays get to see instead. */
import { clamp } from '../core/math';
import type { Conditions } from '../sim/weather';

/** No letters that look like others. */
const LETTERS = '0123456789abcdefghjkmnpqrstvwxyz';
const LENGTH = 16;

/** Eighty random bits: nobody finds a group by trying. */
export function newCode(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(LENGTH)), (b) => LETTERS[b & 31]).join('');
}

const text = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const bytes = (t: string) => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** Weather as it fits into a link; what comes back is what everybody flies in, the one who made the group too. */
export function packWeather(c: Conditions): string {
  const w = new DataView(new ArrayBuffer(16)), u16 = (o: number, v: number) => w.setUint16(o, clamp(Math.round(v), 0, 65535));
  u16(0, c.dayOfYear); u16(2, c.time * 100); u16(4, ((c.windDir % 360) + 360) % 360); u16(6, c.windSpeed * 100); u16(8, c.thermals * 1000); u16(10, c.base); u16(12, c.fog ?? 0);
  w.setUint8(14, clamp(Math.round(c.turbulence * 50), 0, 255)); w.setUint8(15, c.clouds ? 1 : 0);
  return text(new Uint8Array(w.buffer));
}

export function unpackWeather(t: string): Conditions | null {
  if (!/^[\w-]{22}$/.test(t)) return null;
  const w = new DataView(bytes(t).buffer), u = (o: number) => w.getUint16(o);
  const c: Conditions = { dayOfYear: clamp(u(0), 1, 366), time: clamp(u(2) / 100, 0, 24), windDir: u(4) % 360, windSpeed: clamp(u(6) / 100, 0, 60), thermals: clamp(u(8) / 1000, 0, 2), base: clamp(u(10), 0, 9000), turbulence: clamp(w.getUint8(14) / 50, 0, 3), clouds: w.getUint8(15) === 1 };
  if (u(12)) c.fog = clamp(u(12), 1, 6000);
  return c;
}

export interface Invitation {
  code: string;
  cond: Conditions | null;
}

export const invite = (i: { code: string; cond: Conditions }) => `#fly=${i.code}.${packWeather(i.cond)}`;

export function readInvite(hash: string): Invitation | null {
  const m = /^#fly=([0-9a-hjkmnp-tv-z]{16})(?:\.([\w-]{22}))?$/.exec(hash);
  return m && { code: m[1], cond: m[2] ? unpackWeather(m[2]) : null };
}

/** Where the group meets on the relays, and the key for everything said there. Neither leads back to the code. */
export async function secrets(code: string): Promise<{ topic: string; key: CryptoKey }> {
  const enc = new TextEncoder(), from = await crypto.subtle.importKey('raw', enc.encode(code), 'HKDF', false, ['deriveBits', 'deriveKey']);
  const how = (info: string) => ({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('aufwind fly together 1'), info: enc.encode(info) });
  const topic = new Uint8Array(await crypto.subtle.deriveBits(how('topic'), from, 128));
  return { topic: Array.from(topic, (b) => b.toString(16).padStart(2, '0')).join(''), key: await crypto.subtle.deriveKey(how('key'), from, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']) };
}

export async function seal(key: CryptoKey, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12)), c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(plain)));
  const out = new Uint8Array(12 + c.length);
  out.set(iv); out.set(c, 12);
  let s = '';
  for (let i = 0; i < out.length; i += 8192) s += String.fromCharCode(...out.subarray(i, i + 8192));
  return btoa(s);
}

/** Null for everything that was not written with this key. */
export async function open(key: CryptoKey, sealed: string): Promise<string | null> {
  try {
    const b = Uint8Array.from(atob(sealed), (c) => c.charCodeAt(0));
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b.subarray(0, 12) }, key, b.subarray(12)));
  } catch { return null; }
}
