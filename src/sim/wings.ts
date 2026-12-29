/**
 * The gliders. Each is described the way a manufacturer would: size, aspect ratio and
 * measured performance. The aerodynamic coefficients are solved from those numbers
 * when a glider is created (see `Glider`), so the wing in the air matches its data sheet.
 */
export interface WingSpec {
  id: string;
  name: string;
  /** Certification class or purpose. */
  cls: string;
  blurb: string;
  /** Flat area in m2 and flat aspect ratio. */
  area: number;
  aspect: number;
  cells: number;
  /** Wing mass and everything hanging below it, kg. */
  wingMass: number;
  payload: number;
  /** km/h and glide ratios, near 1000 m altitude. */
  trimSpeed: number;
  trimGlide: number;
  topSpeed: number;
  topGlide: number;
  /** How many degrees of angle of attack the canopy can lose before cells fold. */
  collapseMargin: number;
  /** How fast a collapse reopens, 1/s. */
  reinflate: number;
  /** Relative effect of the brakes and of weight shift. */
  brakeGain: number;
  shiftGain: number;
  /** Resistance to winding up in a turn. */
  turnDamping: number;
  tandem?: boolean;
  /** pattern: how the colours are laid out, see the canopy shader; 0 is the maker's. */
  colors: { top: string; accent: string; accent2: string; bottom: string; pattern?: number };
}

export const WINGS: WingSpec[] = [
  {
    id: 'stork', name: 'Stork', cls: 'EN A · school',
    blurb: 'Calm and forgiving. Slow to react, hard to upset, happy to fly itself.',
    area: 27.5, aspect: 4.8, cells: 38, wingMass: 5.4, payload: 90,
    trimSpeed: 37.5, trimGlide: 8.8, topSpeed: 47, topGlide: 6.6,
    collapseMargin: 11.5, reinflate: 0.9, brakeGain: 0.95, shiftGain: 1, turnDamping: 0.95,
    colors: { top: '#f4f5f2', accent: '#e4572e', accent2: '#1d3557', bottom: '#f1efe8' },
  },
  {
    id: 'kite', name: 'Kite', cls: 'EN B · cross-country',
    blurb: 'The all-rounder most pilots fly. Good glide, honest feedback.',
    area: 25.6, aspect: 5.5, cells: 52, wingMass: 4.9, payload: 90,
    trimSpeed: 39.5, trimGlide: 10.1, topSpeed: 54, topGlide: 7.4,
    collapseMargin: 9.5, reinflate: 0.72, brakeGain: 1, shiftGain: 1, turnDamping: 1,
    colors: { top: '#ffb703', accent: '#fb8500', accent2: '#023047', bottom: '#fff4d6' },
  },
  {
    id: 'swift', name: 'Swift', cls: 'EN D · competition',
    blurb: 'Long, thin and fast. Superb glide, but it bites when the air gets rough.',
    area: 24.2, aspect: 6.9, cells: 80, wingMass: 5.2, payload: 98,
    trimSpeed: 41.5, trimGlide: 11.8, topSpeed: 64, topGlide: 8.2,
    collapseMargin: 7.2, reinflate: 0.5, brakeGain: 1.05, shiftGain: 0.85, turnDamping: 1.25,
    colors: { top: '#e9f1f7', accent: '#c1121f', accent2: '#14213d', bottom: '#dfe9f1' },
  },
  {
    id: 'falcon', name: 'Falcon', cls: 'Mini wing · speed',
    blurb: 'Small, quick and direct. Steep descents, big turns, short flights.',
    area: 16.5, aspect: 4.7, cells: 36, wingMass: 3.1, payload: 86,
    trimSpeed: 49, trimGlide: 7.6, topSpeed: 67, topGlide: 5.6,
    collapseMargin: 11.5, reinflate: 1.3, brakeGain: 0.9, shiftGain: 1, turnDamping: 1.3,
    colors: { top: '#2ec4b6', accent: '#ff9f1c', accent2: '#011627', bottom: '#d8fff9' },
  },
  {
    id: 'pelican', name: 'Pelican', cls: 'Tandem · two up',
    blurb: 'You and a passenger. Heavy, stable, and it needs a committed run.',
    area: 41, aspect: 5.3, cells: 48, wingMass: 7.6, payload: 182, tandem: true,
    trimSpeed: 39.5, trimGlide: 9.3, topSpeed: 49, topGlide: 7.0,
    collapseMargin: 11, reinflate: 0.8, brakeGain: 1.05, shiftGain: 1.35, turnDamping: 0.42,
    colors: { top: '#e63946', accent: '#f1faee', accent2: '#1d3557', bottom: '#ffe3e3' },
  },
];

export const wingById = (id: string) => WINGS.find((w) => w.id === id) ?? WINGS[1];
