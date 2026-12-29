/**
 * Local coordinates. Every site gets a flat frame in metres around its origin: x east, z south,
 * y up (metres above sea level). It is Web Mercator scaled by cos(latitude), so map tiles stay
 * axis-aligned squares. Over the 40 km that matter here the scale error stays below 0.5 %.
 */
import { DEG } from '../core/math';

export const EARTH = 40075016.68557849;
export const EARTH_R = 6371008.8;

export interface LatLon {
  lat: number;
  lon: number;
}

export const mercX = (lon: number) => (lon / 360 + 0.5) * EARTH;
/** Mercator northing measured from the top of the map, so it grows southwards like tile rows. */
export const mercY = (lat: number) => (0.5 - Math.asinh(Math.tan(lat * DEG)) / (2 * Math.PI)) * EARTH;

export class GeoFrame {
  readonly mx0: number;
  readonly my0: number;
  /** Ground metres per Mercator metre. */
  readonly k: number;

  constructor(readonly origin: LatLon) {
    this.mx0 = mercX(origin.lon);
    this.my0 = mercY(origin.lat);
    this.k = Math.cos(origin.lat * DEG);
  }

  toLocal(p: LatLon): { x: number; z: number } {
    return { x: (mercX(p.lon) - this.mx0) * this.k, z: (mercY(p.lat) - this.my0) * this.k };
  }

  toLatLon(x: number, z: number): LatLon {
    const mx = x / this.k + this.mx0;
    const my = z / this.k + this.my0;
    return {
      lon: (mx / EARTH - 0.5) * 360,
      lat: Math.atan(Math.sinh(2 * Math.PI * (0.5 - my / EARTH))) / DEG,
    };
  }

  /** Side length of a tile in local metres. */
  tileSize(z: number) {
    return (EARTH / 2 ** z) * this.k;
  }

  /** Local x and z of the north-west corner of a tile. */
  tileOrigin(z: number, tx: number, ty: number) {
    const s = EARTH / 2 ** z;
    return { x: (tx * s - this.mx0) * this.k, z: (ty * s - this.my0) * this.k };
  }

  /** Fractional tile coordinates of a local position. */
  tileAt(z: number, x: number, zz: number) {
    const s = EARTH / 2 ** z;
    return { x: (x / this.k + this.mx0) / s, y: (zz / this.k + this.my0) / s };
  }
}

export function formatLatLon(p: LatLon) {
  const f = (v: number, a: string, b: string) => {
    const d = Math.abs(v), deg = Math.floor(d), m = (d - deg) * 60;
    return `${deg}°${m.toFixed(2).padStart(5, '0')}′${v >= 0 ? a : b}`;
  };
  return `${f(p.lat, 'N', 'S')} ${f(p.lon, 'E', 'W')}`;
}
