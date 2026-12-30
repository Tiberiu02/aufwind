/**
 * Flying sites. Launch and landing positions come from OpenStreetMap where they are mapped
 * there (most are), otherwise they were picked on aerial photos and elevation data.
 */
import type { LatLon } from '../world/geo';
import type { ImageryId } from '../world/sources';

export interface Spot extends LatLon {
  name: string;
}

export interface Site {
  id: string;
  name: string;
  place: string;
  country: string;
  /** ISO code for the flag. */
  cc: string;
  swiss: boolean;
  imagery: ImageryId;
  /** Deepest elevation level available here. */
  elevationMax: number;
  launch: Spot & { heading: number; altitude: number };
  landing: Spot & { altitude: number };
  /** Alternative official landing fields nearby. */
  alternates?: Spot[];
  /** Difficulty 1..3. */
  level: 1 | 2 | 3;
  kind: 'Thermals' | 'Ridge soaring' | 'Big glide' | 'Cross-country';
  blurb: string;
  tip: string;
  conditions: { windDir: number; windSpeed: number; thermals: number; base: number; time: number; day: number };
  coastal?: boolean;
  valleyWind?: number;
  haze: number;
  /** Direction of the best view, degrees; the menu starts there. */
  look?: number;
  hotspots?: (LatLon & { strength: number })[];
  /** Share of larches near the tree line; high in the dry inner valleys. */
  larch?: number;
  /** Balances the colour of a photo with a cast, on land; linear red, green and blue. */
  tint?: [number, number, number];
  /** Trees that grow here. */
  flora: 'alpine' | 'mixed' | 'pine' | 'tropical' | 'shrub';
  cows?: boolean;
  /** Found by the player. */
  own?: boolean;
  /** Height of the snow line in the middle of winter and of summer, m. */
  snow?: [number, number];
  /** Traffic keeps to the left. */
  leftHand?: boolean;
  /** Colour of the local trains, linear. */
  train?: [number, number, number];
  /** Landmarks worth naming even without map data. */
  peaks: (LatLon & { name: string; ele: number })[];
}

export const SITES: Site[] = [
  {
    id: 'interlaken', name: 'Niederhorn', place: 'Interlaken', country: 'Switzerland', cc: 'CH', swiss: true,
    imagery: 'swisstopo', elevationMax: 16,
    launch: { name: 'Niederhorn', lat: 46.71158, lon: 7.77887, heading: 143, altitude: 1930 },
    landing: { name: 'Höhematte', lat: 46.68545, lon: 7.85835, altitude: 567 },
    alternates: [{ name: 'Lehn', lat: 46.6805, lon: 7.8236 }],
    level: 1, kind: 'Thermals',
    blurb: 'The classic. Launch above Lake Thun with the Eiger, Mönch and Jungfrau lined up in front of you, then land on the meadow in the middle of Interlaken.',
    tip: 'The south face of the Niederhorn works from late morning. Leave the ridge with at least 1200 m on the altimeter to reach the Höhematte comfortably.',
    conditions: { windDir: 160, windSpeed: 9, thermals: 0.75, base: 2850, time: 13, day: 196 },
    look: 133, train: [0.62, 0.44, 0.02], haze: 6, flora: 'alpine', snow: [650, 3300], cows: true,
    hotspots: [{ lat: 46.7118, lon: 7.7835, strength: 0.75 }, { lat: 46.7062, lon: 7.8262, strength: 0.6 }],
    peaks: [
      { name: 'Eiger', lat: 46.5776, lon: 8.0053, ele: 3967 }, { name: 'Mönch', lat: 46.5584, lon: 7.9973, ele: 4110 },
      { name: 'Jungfrau', lat: 46.5368, lon: 7.9626, ele: 4158 }, { name: 'Schreckhorn', lat: 46.5898, lon: 8.1181, ele: 4078 },
      { name: 'Niesen', lat: 46.6450, lon: 7.6513, ele: 2362 }, { name: 'Schynige Platte', lat: 46.6526, lon: 7.9106, ele: 2076 },
    ],
  },
  {
    id: 'grindelwald', name: 'First', place: 'Grindelwald', country: 'Switzerland', cc: 'CH', swiss: true,
    imagery: 'swisstopo', elevationMax: 16,
    launch: { name: 'First', lat: 46.65727, lon: 8.05518, heading: 165, altitude: 2111 },
    landing: { name: 'Bodmi', lat: 46.62869, lon: 8.04316, altitude: 1133 },
    alternates: [{ name: 'Grund', lat: 46.62006, lon: 8.02971 }],
    level: 1, kind: 'Thermals',
    blurb: 'Straight across the valley from the north face of the Eiger. Sunny south slopes, reliable climbs and one of the great walls of the Alps as your backdrop.',
    tip: 'Work the grassy ribs below the lift early in the day. Later the valley wind blows up from Interlaken, so set up your landing into the west.',
    conditions: { windDir: 185, windSpeed: 8, thermals: 0.85, base: 3300, time: 13, day: 200 },
    look: 195, train: [0.62, 0.44, 0.02], haze: 5, flora: 'alpine', snow: [650, 3300], cows: true,
    hotspots: [{ lat: 46.6555, lon: 8.0605, strength: 0.8 }],
    peaks: [
      { name: 'Eiger', lat: 46.5776, lon: 8.0053, ele: 3967 }, { name: 'Wetterhorn', lat: 46.6389, lon: 8.1153, ele: 3690 },
      { name: 'Schreckhorn', lat: 46.5898, lon: 8.1181, ele: 4078 }, { name: 'Mönch', lat: 46.5584, lon: 7.9973, ele: 4110 },
      { name: 'Jungfrau', lat: 46.5368, lon: 7.9626, ele: 4158 }, { name: 'Fiescherhorn', lat: 46.5514, lon: 8.0608, ele: 4049 },
      { name: 'Schwarzhorn', lat: 46.6841, lon: 8.0754, ele: 2928 },
    ],
  },
  {
    id: 'lauterbrunnen', name: 'Schiltgrat', place: 'Lauterbrunnen', country: 'Switzerland', cc: 'CH', swiss: true,
    imagery: 'swisstopo', elevationMax: 16,
    launch: { name: 'Schiltgrat, above Mürren', lat: 46.55661, lon: 7.87328, heading: 150, altitude: 2086 },
    landing: { name: 'Stechelberg', lat: 46.55639, lon: 7.90264, altitude: 858 },
    level: 2, kind: 'Big glide',
    blurb: 'Fly off the balcony of Mürren and out over a valley with vertical walls and waterfalls on both sides, the Jungfrau right in your face.',
    tip: 'The landing field lies almost straight below the launch. You arrive high, so burn height over the valley floor with wide turns, away from the walls.',
    conditions: { windDir: 150, windSpeed: 7, thermals: 0.7, base: 3300, time: 12.5, day: 200 },
    look: 102, train: [0.03, 0.20, 0.08], haze: 5, flora: 'alpine', snow: [650, 3300], cows: true,
    hotspots: [{ lat: 46.5605, lon: 7.8690, strength: 0.7 }],
    peaks: [
      { name: 'Jungfrau', lat: 46.5368, lon: 7.9626, ele: 4158 }, { name: 'Eiger', lat: 46.5776, lon: 8.0053, ele: 3967 },
      { name: 'Mönch', lat: 46.5584, lon: 7.9973, ele: 4110 }, { name: 'Schilthorn', lat: 46.5575, lon: 7.8350, ele: 2970 },
      { name: 'Gspaltenhorn', lat: 46.5108, lon: 7.8263, ele: 3436 }, { name: 'Lauterbrunner Breithorn', lat: 46.4797, lon: 7.8778, ele: 3780 },
    ],
  },
  {
    id: 'zermatt', name: 'Riffelberg', place: 'Zermatt', country: 'Switzerland', cc: 'CH', swiss: true,
    imagery: 'swisstopo', elevationMax: 16,
    launch: { name: 'Riffelberg', lat: 45.99434, lon: 7.76003, heading: 318, altitude: 2613 },
    landing: { name: 'Zermatt, Zen Stecken', lat: 46.01095, lon: 7.74175, altitude: 1655 },
    level: 3, kind: 'Thermals',
    blurb: 'High and thin air in front of the most famous mountain there is. The Matterhorn stands ahead and to the left from your first step.',
    tip: 'At this altitude everything happens faster: you need more speed to lift off and to land. The valley wind in Zermatt can be strong in the afternoon.',
    conditions: { windDir: 300, windSpeed: 9, thermals: 0.8, base: 4200, time: 12.5, day: 205 },
    look: 262, train: [0.46, 0.015, 0.02], haze: 3.5, larch: 0.6, flora: 'alpine', snow: [800, 3400],
    hotspots: [{ lat: 45.9975, lon: 7.7545, strength: 0.8 }],
    peaks: [
      { name: 'Matterhorn', lat: 45.9764, lon: 7.6586, ele: 4478 }, { name: 'Dent Blanche', lat: 46.0342, lon: 7.6119, ele: 4357 },
      { name: 'Ober Gabelhorn', lat: 46.0386, lon: 7.6681, ele: 4063 }, { name: 'Zinalrothorn', lat: 46.0647, lon: 7.6903, ele: 4221 },
      { name: 'Weisshorn', lat: 46.1013, lon: 7.7161, ele: 4506 }, { name: 'Dom', lat: 46.0940, lon: 7.8588, ele: 4546 },
      { name: 'Dufourspitze', lat: 45.9369, lon: 7.8669, ele: 4634 }, { name: 'Breithorn', lat: 45.9411, lon: 7.7494, ele: 4164 },
    ],
  },
  {
    id: 'fiesch', name: 'Fiescheralp', place: 'Fiesch, Aletsch', country: 'Switzerland', cc: 'CH', swiss: true,
    imagery: 'swisstopo', elevationMax: 16,
    launch: { name: 'Heimatt, Fiescheralp', lat: 46.41427, lon: 8.10780, heading: 140, altitude: 2151 },
    landing: { name: 'Fiesch', lat: 46.40925, lon: 8.13785, altitude: 1056 },
    level: 3, kind: 'Cross-country',
    blurb: 'The motorway of the Alps. Strong thermals along the Upper Valais ridge and, just behind the launch, the Aletsch Glacier.',
    tip: 'Climb first, then follow the ridge north-east towards the Grimsel or south-west above Bettmeralp. Get high enough and you can look down on the glacier.',
    conditions: { windDir: 200, windSpeed: 10, thermals: 1.1, base: 3900, time: 13.5, day: 196 },
    look: 205, train: [0.46, 0.015, 0.02], haze: 4, larch: 0.6, flora: 'alpine', snow: [800, 3400], cows: true,
    hotspots: [{ lat: 46.4168, lon: 8.1048, strength: 0.95 }, { lat: 46.4270, lon: 8.1290, strength: 0.9 }],
    peaks: [
      { name: 'Eggishorn', lat: 46.4297, lon: 8.0933, ele: 2927 }, { name: 'Bettmerhorn', lat: 46.4181, lon: 8.0733, ele: 2872 },
      { name: 'Finsteraarhorn', lat: 46.5372, lon: 8.1261, ele: 4274 }, { name: 'Aletschhorn', lat: 46.4650, lon: 7.9933, ele: 4194 },
      { name: 'Weisshorn', lat: 46.1013, lon: 7.7161, ele: 4506 }, { name: 'Monte Leone', lat: 46.2497, lon: 8.1106, ele: 3553 },
    ],
  },
  {
    id: 'verbier', name: 'Les Ruinettes', place: 'Verbier', country: 'Switzerland', cc: 'CH', swiss: true,
    imagery: 'swisstopo', elevationMax: 16,
    launch: { name: 'Les Ruinettes', lat: 46.09016, lon: 7.25164, heading: 250, altitude: 2165 },
    landing: { name: 'Montagnier', lat: 46.07205, lon: 7.22600, altitude: 858 },
    alternates: [{ name: 'Verbier, centre sportif', lat: 46.10248, lon: 7.21931 }],
    level: 2, kind: 'Thermals',
    blurb: 'A sunny bowl facing south-west over the Val de Bagnes, with the Grand Combin on one side and the Mont Blanc range on the other.',
    tip: 'The afternoon sun hits this side square on. Hop from spur to spur above the village before you head down to the valley floor.',
    conditions: { windDir: 235, windSpeed: 9, thermals: 0.9, base: 3500, time: 14.5, day: 200 },
    look: 200, train: [0.50, 0.02, 0.02], haze: 4.5, larch: 0.6, flora: 'alpine', snow: [700, 3300], cows: true,
    hotspots: [{ lat: 46.0945, lon: 7.2560, strength: 0.85 }],
    peaks: [
      { name: 'Grand Combin', lat: 45.9375, lon: 7.2992, ele: 4314 }, { name: 'Mont Blanc', lat: 45.8326, lon: 6.8652, ele: 4806 },
      { name: 'Mont Fort', lat: 46.0833, lon: 7.3208, ele: 3329 }, { name: 'Pierre Avoi', lat: 46.1178, lon: 7.2003, ele: 2473 },
      { name: 'Le Catogne', lat: 46.0578, lon: 7.1089, ele: 2598 },
    ],
  },
  {
    id: 'ebenalp', name: 'Ebenalp', place: 'Appenzell', country: 'Switzerland', cc: 'CH', swiss: true,
    imagery: 'swisstopo', elevationMax: 16,
    launch: { name: 'Ebenalp', lat: 47.28381, lon: 9.41411, heading: 95, altitude: 1582 },
    landing: { name: 'Wasserauen', lat: 47.28359, lon: 9.42713, altitude: 875 },
    level: 1, kind: 'Thermals',
    blurb: 'Limestone ridges like a folded curtain, green Appenzell hills to the north and the Säntis behind. Short, pretty and full of character.',
    tip: 'Turn right after launch and soar the cliffs towards the Seealpsee while the morning sun is on them. The landing field sits in a narrow valley.',
    conditions: { windDir: 105, windSpeed: 9, thermals: 0.65, base: 2500, time: 11.5, day: 196 },
    look: 226, train: [0.48, 0.02, 0.02], haze: 6, flora: 'alpine', snow: [600, 3300], cows: true,
    hotspots: [{ lat: 47.2805, lon: 9.4105, strength: 0.65 }],
    peaks: [
      { name: 'Säntis', lat: 47.2494, lon: 9.3433, ele: 2502 }, { name: 'Altmann', lat: 47.2397, lon: 9.3711, ele: 2435 },
      { name: 'Schäfler', lat: 47.2764, lon: 9.3972, ele: 1924 }, { name: 'Hoher Kasten', lat: 47.2817, lon: 9.4844, ele: 1794 },
      { name: 'Marwees', lat: 47.2606, lon: 9.4092, ele: 2056 },
    ],
  },
  {
    id: 'sonchaux', name: 'Sonchaux', place: 'Villeneuve, Lake Geneva', country: 'Switzerland', cc: 'CH', swiss: true,
    imagery: 'swisstopo', elevationMax: 16,
    launch: { name: 'Sonchaux', lat: 46.41801, lon: 6.95048, heading: 215, altitude: 1391 },
    landing: { name: 'Noville', lat: 46.38961, lon: 6.91745, altitude: 378 },
    alternates: [{ name: 'Rennaz', lat: 46.38716, lon: 6.92332 }],
    level: 1, kind: 'Big glide',
    blurb: 'A thousand metres of air above the end of Lake Geneva, with the Dents du Midi across the Rhône. Acro pilots train here over the water.',
    tip: 'Smooth evening air makes this the place to practise spirals and wingovers. Keep an eye on the lake breeze when you set up to land.',
    conditions: { windDir: 240, windSpeed: 8, thermals: 0.45, base: 2300, time: 17, day: 196 },
    look: 205, train: [0.55, 0.02, 0.02], haze: 7, flora: 'mixed', snow: [700, 3300],
    peaks: [
      { name: 'Rochers de Naye', lat: 46.4319, lon: 6.9764, ele: 2042 }, { name: 'Dents du Midi', lat: 46.1608, lon: 6.9236, ele: 3257 },
      { name: 'Grammont', lat: 46.3567, lon: 6.8219, ele: 2172 }, { name: 'Dent de Jaman', lat: 46.4497, lon: 6.9767, ele: 1875 },
    ],
  },
  {
    id: 'rigi', name: 'Rigi Kulm', place: 'Lake Lucerne', country: 'Switzerland', cc: 'CH', swiss: true,
    imagery: 'swisstopo', elevationMax: 16,
    launch: { name: 'Rigi Kulm', lat: 47.05503, lon: 8.48523, heading: 197, altitude: 1750 },
    landing: { name: 'Weggis', lat: 47.03245, lon: 8.44345, altitude: 488 },
    alternates: [{ name: 'Goldau', lat: 47.05173, lon: 8.54413 }],
    level: 2, kind: 'Thermals',
    blurb: 'An island mountain between three lakes. Glide out over Lake Lucerne with the whole chain of the Alps along the horizon.',
    tip: 'Follow the south face past Kaltbad. The field above Weggis slopes uphill, so fly in along the lake and land up the hill.',
    conditions: { windDir: 200, windSpeed: 9, thermals: 0.65, base: 2400, time: 13, day: 196 },
    look: 205, train: [0.50, 0.02, 0.02], haze: 7, flora: 'mixed', snow: [600, 3300], cows: true,
    hotspots: [{ lat: 47.0490, lon: 8.4770, strength: 0.6 }],
    peaks: [
      { name: 'Pilatus', lat: 46.9794, lon: 8.2525, ele: 2128 }, { name: 'Titlis', lat: 46.7722, lon: 8.4378, ele: 3238 },
      { name: 'Bürgenstock', lat: 46.9983, lon: 8.3847, ele: 1128 }, { name: 'Uri Rotstock', lat: 46.8778, lon: 8.5347, ele: 2928 },
      { name: 'Grosser Mythen', lat: 47.0300, lon: 8.6881, ele: 1898 },
    ],
  },
  // ------------------------------------------------------------------ the world
  {
    id: 'annecy', name: 'Col de la Forclaz', place: 'Annecy', country: 'France', cc: 'FR', swiss: false,
    imagery: 'ign', elevationMax: 16,
    launch: { name: 'Montmin', lat: 45.81433, lon: 6.24672, heading: 277, altitude: 1275 },
    landing: { name: 'Doussard', lat: 45.78155, lon: 6.22172, altitude: 466 },
    level: 1, kind: 'Thermals',
    blurb: 'Astroturf launch, turquoise lake, limestone teeth. Probably the busiest and one of the loveliest flying sites on Earth.',
    tip: 'Climb on the sunny rocks of the Dents de Lanfon to the north, or simply enjoy the glide along the lake shore to Doussard.',
    conditions: { windDir: 280, windSpeed: 9, thermals: 0.75, base: 2450, time: 14, day: 196 },
    look: 272, train: [0.30, 0.31, 0.33], haze: 7, flora: 'mixed', snow: [750, 3300],
    hotspots: [{ lat: 45.8165, lon: 6.2490, strength: 0.75 }, { lat: 45.8560, lon: 6.2350, strength: 0.7 }],
    peaks: [
      { name: 'La Tournette', lat: 45.8289, lon: 6.2869, ele: 2351 }, { name: 'Dents de Lanfon', lat: 45.8656, lon: 6.2417, ele: 1824 },
      { name: 'Semnoz', lat: 45.7975, lon: 6.1036, ele: 1699 }, { name: 'Roc des Boeufs', lat: 45.7756, lon: 6.1694, ele: 1774 },
    ],
  },
  {
    id: 'chamonix', name: 'Plan de l’Aiguille', place: 'Chamonix, Mont Blanc', country: 'France', cc: 'FR', swiss: false,
    imagery: 'ign', elevationMax: 16,
    launch: { name: 'Plan de l’Aiguille', lat: 45.90212, lon: 6.88383, heading: 265, altitude: 2282 },
    landing: { name: 'Bois du Bouchet', lat: 45.92931, lon: 6.87644, altitude: 1041 },
    alternates: [{ name: 'Le Savoy', lat: 45.92748, lon: 6.86784 }],
    level: 3, kind: 'Big glide',
    blurb: 'Granite needles overhead, seracs next door and the roof of Western Europe behind you. Serious mountains, unforgettable flight.',
    tip: 'Smoothest in the morning. Cross to the Brévent side, which gets the sun, if you want to climb and look back at Mont Blanc.',
    conditions: { windDir: 280, windSpeed: 7, thermals: 0.7, base: 3700, time: 12, day: 200 },
    look: 185, train: [0.48, 0.03, 0.03], haze: 3.5, larch: 0.45, flora: 'alpine', snow: [700, 3300],
    hotspots: [{ lat: 45.9385, lon: 6.8500, strength: 0.85 }],
    peaks: [
      { name: 'Mont Blanc', lat: 45.8326, lon: 6.8652, ele: 4806 }, { name: 'Aiguille du Midi', lat: 45.8789, lon: 6.8875, ele: 3842 },
      { name: 'Grandes Jorasses', lat: 45.8689, lon: 6.9881, ele: 4208 }, { name: 'Aiguille Verte', lat: 45.9347, lon: 6.9700, ele: 4122 },
      { name: 'Le Brévent', lat: 45.9336, lon: 6.8378, ele: 2525 }, { name: 'Les Drus', lat: 45.9328, lon: 6.9564, ele: 3754 },
    ],
  },
  {
    id: 'pilat', name: 'Dune du Pilat', place: 'Arcachon', country: 'France', cc: 'FR', swiss: false,
    imagery: 'ign', elevationMax: 16,
    launch: { name: 'South edge', lat: 44.57440, lon: -1.22594, heading: 298, altitude: 58 },
    landing: { name: 'Beach', lat: 44.57560, lon: -1.22690, altitude: 2 },
    level: 1, kind: 'Ridge soaring',
    blurb: 'The tallest sand dune in Europe, a steady sea breeze and nothing hard to bump into. Float along the crest for as long as the wind lasts.',
    tip: 'Fly parallel to the edge, a wingspan or two in front of it, and turn away from the slope every time. If you sink below the edge, the beach is right there.',
    conditions: { windDir: 298, windSpeed: 28, thermals: 0, base: 1100, time: 18, day: 180 },
    coastal: true, look: 12, haze: 9, flora: 'pine',
    peaks: [{ name: 'Cap Ferret', lat: 44.6280, lon: -1.2500, ele: 12 }, { name: 'Banc d’Arguin', lat: 44.5760, lon: -1.2420, ele: 3 }],
  },
  {
    id: 'tenerife', name: 'Izaña', place: 'Tenerife', country: 'Spain', cc: 'ES', swiss: false,
    imagery: 'pnoa', elevationMax: 16,
    launch: { name: 'Izaña', lat: 28.32900, lon: -16.49152, heading: 319, altitude: 2191 },
    landing: { name: 'Playa Jardín, Puerto de la Cruz', lat: 28.41269, lon: -16.55965, altitude: 5 },
    level: 2, kind: 'Big glide',
    blurb: 'From the shoulder of a volcano at 2200 m down to a black sand beach, over pine forest and banana terraces, with Teide looking on.',
    tip: 'It is eleven kilometres to the beach, so do not dawdle on launch. The trade wind picks up near the coast: come in with height to spare.',
    conditions: { windDir: 330, windSpeed: 8, thermals: 0.45, base: 3000, time: 12.5, day: 100 },
    valleyWind: 0.5, look: 247, haze: 6, flora: 'pine', snow: [3000, 4600],
    peaks: [{ name: 'Teide', lat: 28.2724, lon: -16.6425, ele: 3715 }, { name: 'Montaña Blanca', lat: 28.2694, lon: -16.6172, ele: 2748 }],
  },
  {
    id: 'oludeniz', name: 'Babadağ', place: 'Ölüdeniz', country: 'Türkiye', cc: 'TR', swiss: false,
    imagery: 'sentinel', elevationMax: 12,
    launch: { name: 'Babadağ 1700', lat: 36.53927, lon: 29.16967, heading: 246, altitude: 1720 },
    landing: { name: 'Belcekız beach', lat: 36.5458, lon: 29.1236, altitude: 5 },
    level: 1, kind: 'Big glide',
    blurb: 'A mountain that drops straight into the sea. 1700 metres of height, four kilometres to the beach and the Blue Lagoon in between.',
    tip: 'You have height to burn, so tour the lagoon. Approach along the promenade from the sea side and flare over the beach.',
    conditions: { windDir: 235, windSpeed: 9, thermals: 0.5, base: 2700, time: 14, day: 250 },
    coastal: true, look: 235, haze: 7, flora: 'pine', snow: [1650, 3600],
    hotspots: [{ lat: 36.5405, lon: 29.1660, strength: 0.6 }],
    peaks: [{ name: 'Babadağ', lat: 36.5300, lon: 29.1815, ele: 1969 }],
  },
  {
    id: 'pokhara', name: 'Sarangkot', place: 'Pokhara', country: 'Nepal', cc: 'NP', swiss: false,
    imagery: 'sentinel', elevationMax: 12,
    launch: { name: 'Sarangkot', lat: 28.24167, lon: 83.95086, heading: 135, altitude: 1422 },
    landing: { name: 'Khahare, Phewa lakeside', lat: 28.2269, lon: 83.93417, altitude: 796 },
    level: 1, kind: 'Thermals',
    blurb: 'Gentle, dependable thermals above Phewa Lake while eight-thousanders glow on the horizon. Eagles often share the climb.',
    tip: 'House thermals rise from the terraces below launch. Top out, turn north and look at Machapuchare and the Annapurnas.',
    conditions: { windDir: 170, windSpeed: 7, thermals: 0.6, base: 2350, time: 12.5, day: 310 },
    valleyWind: 0.5, look: 350, leftHand: true, haze: 9, flora: 'tropical', snow: [3500, 5300],
    hotspots: [{ lat: 28.2425, lon: 83.9465, strength: 0.65 }, { lat: 28.2465, lon: 83.9620, strength: 0.6 }],
    peaks: [
      { name: 'Machapuchare', lat: 28.4950, lon: 83.9490, ele: 6993 }, { name: 'Annapurna I', lat: 28.5961, lon: 83.8203, ele: 8091 },
      { name: 'Annapurna South', lat: 28.5183, lon: 83.8061, ele: 7219 }, { name: 'Annapurna II', lat: 28.5350, lon: 84.1222, ele: 7937 },
    ],
  },
  {
    id: 'fuji', name: 'Asagiri', place: 'Mount Fuji', country: 'Japan', cc: 'JP', swiss: false,
    imagery: 'gsi', elevationMax: 14,
    launch: { name: 'Kenashi ridge', lat: 35.41761, lon: 138.56263, heading: 85, altitude: 1421 },
    landing: { name: 'Asagiri highland', lat: 35.4160, lon: 138.5778, altitude: 880 },
    level: 2, kind: 'Thermals',
    blurb: 'Launch from a clearing in the forest and there it is: Mount Fuji, alone and perfect, filling the sky above the Asagiri highland.',
    tip: 'Follow the ridge north to stay up. The highland is wide open, so there is room for a relaxed approach.',
    conditions: { windDir: 95, windSpeed: 9, thermals: 0.6, base: 2300, time: 10.5, day: 300 },
    look: 113, train: [0.08, 0.20, 0.50], leftHand: true, haze: 5, flora: 'mixed', snow: [1400, 3800],
    hotspots: [{ lat: 35.4215, lon: 138.5600, strength: 0.65 }],
    peaks: [{ name: 'Mount Fuji', lat: 35.3606, lon: 138.7274, ele: 3776 }, { name: 'Kenashi-yama', lat: 35.4131, lon: 138.5439, ele: 1964 }, { name: 'Ryūgatake', lat: 35.4447, lon: 138.5750, ele: 1485 }],
  },
  {
    id: 'rio', name: 'Pedra Bonita', place: 'Rio de Janeiro', country: 'Brazil', cc: 'BR', swiss: false,
    imagery: 'sentinel', elevationMax: 12,
    launch: { name: 'Pedra Bonita ramp', lat: -22.98842, lon: -43.27898, heading: 150, altitude: 513 },
    landing: { name: 'Praia do Pepino', lat: -22.99995, lon: -43.2655, altitude: 4 },
    level: 1, kind: 'Big glide',
    blurb: 'Off the ramp above the rainforest, past the great face of Pedra da Gávea and down to the sand at São Conrado.',
    tip: 'A short flight unless you find lift along the rocks. Stay out over the water on final and let the sea breeze bring you in.',
    conditions: { windDir: 150, windSpeed: 11, thermals: 0.45, base: 1300, time: 11, day: 260 },
    coastal: true, look: 100, haze: 9, flora: 'tropical',
    peaks: [{ name: 'Pedra da Gávea', lat: -22.9978, lon: -43.2853, ele: 844 }, { name: 'Cristo Redentor', lat: -22.9519, lon: -43.2105, ele: 710 }, { name: 'Dois Irmãos', lat: -22.9878, lon: -43.2392, ele: 533 }],
  },
  {
    id: 'makapuu', name: 'Makapu‘u', place: 'O‘ahu, Hawai‘i', country: 'United States', cc: 'US', swiss: false,
    imagery: 'usgs', elevationMax: 16,
    launch: { name: 'Makapu‘u ridge', lat: 21.31065, lon: -157.66426, heading: 45, altitude: 205 },
    landing: { name: 'Makapu‘u beach', lat: 21.31135, lon: -157.66045, altitude: 5 },
    level: 2, kind: 'Ridge soaring',
    blurb: 'Trade wind against a green cliff, reef-blue water below and Rabbit Island offshore. Smooth, laminar ridge lift for miles.',
    tip: 'Lean into the band of lift in front of the edge. If the wind picks up, stay forward so you are never blown over the back.',
    conditions: { windDir: 60, windSpeed: 24, thermals: 0.1, base: 1200, time: 10, day: 150 },
    coastal: true, look: 30, haze: 6, flora: 'tropical', tint: [1.28, 1.02, 0.66],
    peaks: [{ name: 'Mānana (Rabbit Island)', lat: 21.3280, lon: -157.6560, ele: 110 }, { name: 'Koko Crater', lat: 21.2817, lon: -157.6868, ele: 368 }],
  },
  {
    id: 'lionshead', name: 'Lion’s Head', place: 'Cape Town', country: 'South Africa', cc: 'ZA', swiss: false,
    imagery: 'sentinel', elevationMax: 12,
    launch: { name: 'Lion’s Head', lat: -33.93805, lon: 18.38806, heading: 235, altitude: 404 },
    landing: { name: 'Glen field, Camps Bay', lat: -33.94445, lon: 18.37790, altitude: 40 },
    level: 2, kind: 'Ridge soaring',
    blurb: 'Between Table Mountain and the Atlantic. Launch with the Twelve Apostles on your left and white beaches at your feet.',
    tip: 'With the westerly sea breeze the whole slope works. Best an hour before sunset, when the rock glows.',
    conditions: { windDir: 250, windSpeed: 17, thermals: 0.2, base: 1200, time: 17.5, day: 20 },
    coastal: true, look: 186, leftHand: true, haze: 5, flora: 'shrub',
    peaks: [{ name: 'Table Mountain', lat: -33.9628, lon: 18.4098, ele: 1085 }, { name: 'Lion’s Head', lat: -33.9350, lon: 18.3890, ele: 669 }, { name: 'Twelve Apostles', lat: -33.9750, lon: 18.3850, ele: 800 }],
  },
];

export const siteById = (id: string) => SITES.find((s) => s.id === id) ?? SITES[0];
