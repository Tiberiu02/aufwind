/** Public map services the game reads from. All of them allow direct use from a web page. */
import { download } from '../core/net';

export interface ImagerySource {
  id: string;
  /** {z} {x} {y} template for 256 px Web Mercator tiles. */
  url: string;
  maxZoom: number;
  credit: string;
  link: string;
  /** Colour treatment so that different surveys sit together: [saturation, contrast, brightness]. */
  grade: [number, number, number];
  /** Haze between the ground and the camera of the survey, sRGB 0..255: this is how dark black is in the photos. */
  veil?: [number, number, number];
  /**
   * Up to this zoom level the survey shows satellite pictures in other colours. The rows of the matrix
   * give red, green and blue as in its aerial photos; what has more than `wet` times as much blue as green is water, and stays.
   */
  space?: { upTo: number; colour: number[]; wet: number };
  /** Coarse pictures get roads, roofs and land cover painted on from map data. */
  paint?: boolean;
}

export const IMAGERY = {
  swisstopo: {
    id: 'swisstopo',
    url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg',
    maxZoom: 20, credit: '© swisstopo (SWISSIMAGE)', link: 'https://www.swisstopo.admin.ch/en/orthoimage-swissimage-10',
    grade: [1.22, 1.08, 1.04],
  },
  ign: {
    id: 'ign',
    url: 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image/jpeg&TILEMATRIXSET=PM_0_19&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
    maxZoom: 19, credit: '© IGN France (BD ORTHO)', link: 'https://geoservices.ign.fr/bdortho',
    grade: [1.12, 1.05, 1.02], veil: [18, 17, 26],
    space: { upTo: 12, colour: [0.7, 0.18, 0.06, 23, 0.18, 0.76, 0.01, 20, 0.06, 0.01, 0.77, 38], wet: 1.28 },
  },
  pnoa: {
    id: 'pnoa',
    url: 'https://www.ign.es/wmts/pnoa-ma?service=WMTS&request=GetTile&version=1.0.0&layer=OI.OrthoimageCoverage&style=default&format=image/jpeg&tilematrixset=GoogleMapsCompatible&tilematrix={z}&tilerow={y}&tilecol={x}',
    maxZoom: 19, credit: 'PNOA © Instituto Geográfico Nacional de España (CC BY 4.0)', link: 'https://pnoa.ign.es',
    grade: [1.12, 1.05, 1.02], veil: [7, 8, 13],
    space: { upTo: 13, colour: [0.73, 0.43, 0.04, -75, 0.13, 1.03, 0.04, -73, 0.13, 0.43, 0.64, -65], wet: 1.4 },
  },
  gsi: {
    id: 'gsi',
    url: 'https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg',
    maxZoom: 18, credit: 'GSI Tiles, Geospatial Information Authority of Japan', link: 'https://maps.gsi.go.jp/development/ichiran.html',
    grade: [1.12, 1.05, 1.04],
    space: { upTo: 13, colour: [0.69, 0.19, 0.03, 43, 0.19, 0.85, -0.1, 30, 0.03, -0.1, 1.19, -12], wet: 1.85 },
  },
  usgs: {
    id: 'usgs',
    url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}',
    maxZoom: 16, credit: 'USGS The National Map', link: 'https://basemap.nationalmap.gov',
    grade: [1.1, 1.04, 1.04],
  },
  sentinel: {
    id: 'sentinel',
    url: 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg',
    maxZoom: 14, credit: 'Sentinel-2 cloudless by EOX IT Services GmbH (contains modified Copernicus Sentinel data 2020), CC BY-NC-SA 4.0', link: 'https://s2maps.eu',
    grade: [1.0, 0.92, 1.45], paint: true,
  },
} satisfies Record<string, ImagerySource>;

export type ImageryId = keyof typeof IMAGERY;

/** The survey offices' own topographic maps; where there is none, the game draws one. */
export const MAPS: Record<ImageryId, { url: string; maxZoom: number } | null> = {
  swisstopo: { url: 'https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg', maxZoom: 16 },
  ign: { url: 'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&FORMAT=image/png&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}', maxZoom: 16 },
  pnoa: { url: 'https://www.ign.es/wmts/mapa-raster?layer=MTN&style=default&tilematrixset=GoogleMapsCompatible&Service=WMTS&Request=GetTile&Version=1.0.0&Format=image/jpeg&TileMatrix={z}&TileCol={x}&TileRow={y}', maxZoom: 16 },
  gsi: { url: 'https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png', maxZoom: 16 },
  usgs: { url: 'https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}', maxZoom: 16 },
  sentinel: null,
};

export const ELEVATION = {
  url: 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp',
  credit: '© Mapterhorn (swissALTI3D, IGN, Copernicus DEM and others)',
  link: 'https://mapterhorn.com/attribution',
};

/** Swiss sites: laser-measured vegetation heights and the share of conifers. */
export const FOREST = {
  credit: '© BAFU, Swiss National Forest Inventory (vegetation height, forest mix)',
  link: 'https://opendata.swiss/en/dataset/vegetationshohenmodell-lidar-lfi1',
};

export const VECTOR = {
  tilejson: 'https://tiles.openfreemap.org/planet',
  credit: '© OpenStreetMap contributors, OpenMapTiles, OpenFreeMap',
  link: 'https://www.openstreetmap.org/copyright', // houses, roads, railways, streams, forests, cableways and names
};
let tiles: Promise<string> | null = null;
/** Where the map tiles are at the moment: the address changes with every new edition of the map. */
export const vectorUrl = (): Promise<string> => (tiles ??= download(VECTOR.tilejson, (r) => r.json() as Promise<{ tiles: string[] }>, undefined, 5, true).then((j) => {
  if (!j?.tiles?.[0]) throw new Error('no map');
  return j.tiles[0];
}).catch((e) => { tiles = null; throw e; }));

/** Short line shown over the view; the full credits are in the About panel. */
export const attribution = (id: ImageryId) => `© ${{ swisstopo: 'swisstopo, BAFU', ign: 'IGN France', pnoa: 'IGN España', gsi: 'GSI Japan', usgs: 'USGS', sentinel: 'EOX, Copernicus Sentinel 2020' }[id]}, Mapterhorn, OpenStreetMap contributors`;

export const fill = (t: string, z: number, x: number, y: number) =>
  t.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
