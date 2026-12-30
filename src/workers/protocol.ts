/** Messages between the page and the terrain workers. */

export interface InitMsg {
  type: 'init';
  imageryUrl: string;
  imageryMax: number;
  /** Draw OpenStreetMap features over the pictures. */
  paint: boolean;
  elevationUrl: string;
  elevationMax: number;
  /** Cells along one side of a terrain node. */
  cells: number;
  /** Pixels along one side of the relief and cover pictures. */
  relief: number;
  /** Laser-measured vegetation heights exist here. */
  lidar: boolean;
  /** Saturation, contrast and brightness for the photos, and where the sun stood when they were taken. */
  grade: [number, number, number];
  photoSun: [number, number, number];
  /** Colour balance of the land. */
  tint: [number, number, number];
  /** Haze in the photos that is taken away, 0..255. */
  veil?: [number, number, number];
  /** Colours of the coarse satellite pictures, see ImagerySource. */
  space?: { upTo: number; colour: number[]; wet: number };
}

export interface NodeRequest {
  type: 'node';
  id: number;
  z: number;
  x: number;
  y: number;
  /** Metres per node side. */
  size: number;
}

export interface NodeResult {
  type: 'node';
  id: number;
  /** (cells+1)^2 heights in metres, row by row from the north-west corner. */
  heights: Float32Array;
  /** Per vertex: level ground, the sea; 0 or 127. */
  surface: Int8Array;
  min: number;
  max: number;
  image: ImageBitmap | null;
  /** 64x64 RGBA overview of the image for tinting roofs. */
  colors: Uint8Array | null;
  /** Relief: normal x, normal z, cavity (128 = even), vegetation height in 0.2 m. */
  geo: Uint8Array;
  /** Water, paved, gravel path, and how much of the photo here is a painted tree, house or shadow. */
  mask: Uint8Array;
  /** 128x128 sRGB colour of the bare ground, with those objects and the light of the photo removed; and a 64x64 copy as in the photo. */
  ground: Uint8Array;
  groundColors: Uint8Array;
}

export interface CancelMsg {
  type: 'cancel';
  id: number;
}

export interface NodeError {
  type: 'error';
  id: number;
  message: string;
}

/** A coarse height grid for the weather model. */
export interface GridRequest {
  type: 'grid';
  id: number;
  z: number;
  x0: number;
  y0: number;
  nx: number;
  ny: number;
}
export interface GridResult {
  type: 'grid';
  id: number;
  heights: Float32Array;
  nx: number;
  ny: number;
}

export type ToWorker = InitMsg | NodeRequest | CancelMsg | GridRequest;
export type FromWorker = NodeResult | NodeError | GridResult;
