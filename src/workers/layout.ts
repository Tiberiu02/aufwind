/** What the page has to know about the workers' answers. It must not load the workers themselves: they would listen to the page's messages. */

/** Close-up surfaces of the ground, in the order in which they are stacked. */
export const LAYERS = ['turf', 'meadow', 'litter', 'stones', 'rock', 'snow', 'sand', 'asphalt'] as const;
/** One more than the surfaces: hummocks, laid under all of them. */
export const DEPTH = LAYERS.length + 1;

/** Chunks per side of a forest tile. */
export const FOREST_SPLIT = 3;
/** Order of species in the replies, per flora. */
export const FLORA_SPECIES = {
  alpine: ['spruce', 'larch', 'beech', 'maple', 'shrub'],
  mixed: ['spruce', 'beech', 'maple', 'shrub'],
  pine: ['pine', 'shrub'],
  tropical: ['tropic', 'palm', 'shrub'],
  shrub: ['shrub', 'pine'],
} as const;
