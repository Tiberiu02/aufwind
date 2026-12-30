/** Land cover per level 14 map tile: a small grid of kinds. */
export const COVER = { none: 0, wood: 1, grass: 2, rock: 3, ice: 4, water: 5, sand: 6, farmland: 7 } as const;
export const COVER_N = 128;

/** Patches along one side of a map tile of forest. */
export const FOREST_SPLIT = 3;
/** Order of species in the replies, per flora. */
export const FLORA_SPECIES = {
  alpine: ['spruce', 'larch', 'beech', 'maple', 'shrub'],
  mixed: ['spruce', 'beech', 'maple', 'shrub'],
  pine: ['pine', 'shrub'],
  tropical: ['tropic', 'palm', 'shrub'],
  shrub: ['shrub', 'pine'],
} as const;
