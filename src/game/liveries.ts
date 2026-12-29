/** Colours for the wing. Most have to be earned: a bronze medal gives one point, silver two, gold three. */
import type { WingSpec } from '../sim/wings';

export interface Livery {
  id: string;
  name: string;
  /** Medal points it takes. */
  points: number;
  colors: WingSpec['colors'];
  /** For the little picture in the menu. */
  css: string;
  /** One colour, or several that follow each other. */
  smoke: string[];
}

const livery = (id: string, name: string, points: number, pattern: number, top: string, accent: string, accent2: string, bottom: string, css: string, smoke: string[]): Livery => ({ id, name, points, colors: { top, accent, accent2, bottom, pattern }, css, smoke });

export const LIVERIES: Livery[] = [
  livery('alpenglow', 'Alpenglow', 3, 1, '#ff8a3d', '#d6246e', '#3b1a5a', '#ffd9b8', 'linear-gradient(#ff8a3d, #d6246e)', ['#ff5d6c']),
  livery('signpost', 'Signpost', 6, 3, '#f5c400', '#15181a', '#15181a', '#fbe88a', 'repeating-linear-gradient(115deg, #f5c400 0 9px, #15181a 9px 18px)', ['#f7cf1e']),
  livery('sunrise', 'Sunrise', 10, 4, '#e4322b', '#fff4dc', '#7d1220', '#ffdcd2', 'repeating-conic-gradient(from 7deg at 50% 100%, #e4322b 0 15deg, #fff4dc 15deg 30deg)', ['#f24236']),
  livery('skyline', 'Skyline', 16, 6, '#8fd0f0', '#1f5a80', '#ffffff', '#d9eef8', 'linear-gradient(135deg, transparent 50%, #1f5a80 50%) 0 100% / 15px 75% repeat-x, linear-gradient(225deg, transparent 50%, #1f5a80 50%) 0 100% / 15px 75% repeat-x, #8fd0f0', ['#bfe6fb']),
  livery('checkers', 'Checkers', 24, 5, '#f4f5f2', '#d52b1e', '#8f1a12', '#f6e4e1', 'conic-gradient(#d52b1e 25%, #f4f5f2 0 50%, #d52b1e 0 75%, #f4f5f2 0) 0 0 / 14px 14px', ['#ffffff', '#e8382a']),
  livery('meadow', 'Alpine meadow', 34, 1, '#1f7a43', '#d9e021', '#f08cc0', '#e3f2c4', 'linear-gradient(#1f7a43, #d9e021)', ['#7ed957']),
  livery('rainbow', 'Rainbow', 48, 2, '#ffffff', '#ffffff', '#1b1d3a', '#ffffff', 'linear-gradient(90deg, #e5342c, #f78f1e, #f7d417, #35a94a, #2a7fd0, #5b3fa6)', ['#f0483e', '#f79a2b', '#f9dc33', '#46b95a', '#3b90e0', '#7456c4']),
  livery('night', 'Night flight', 70, 8, '#0b1440', '#f7e7b0', '#2b3b8f', '#22306f', 'radial-gradient(circle at 25% 35%, #fff 0 1.2px, transparent 2px), radial-gradient(circle at 70% 60%, #ffe9a8 0 1.4px, transparent 2.2px), radial-gradient(circle at 48% 20%, #fff 0 1px, transparent 1.8px), #0b1440', ['#8fa6ff']),
  livery('gold', 'Gold', 100, 7, '#e0a21b', '#f7dc7a', '#8a5a06', '#ffe9a6', 'linear-gradient(110deg, #b67a0c, #f9e08a 45%, #d39718)', ['#ffd84a']),
];

export const liveryById = (id: string) => LIVERIES.find((l) => l.id === id) ?? null;

/** The wing in the chosen colours, or as the maker paints it. */
export function painted(w: WingSpec, id: string, points: number): WingSpec {
  const l = liveryById(id);
  return l && points >= l.points ? { ...w, colors: l.colors } : w;
}
