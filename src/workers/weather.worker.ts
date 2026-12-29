/// <reference lib="webworker" />
import { analyse, solveFlow, sunVisibility, type TerrainMaps } from '../sim/flow';

export type WeatherJob =
  | { type: 'flow'; id: number; heights: Float32Array; n: number; cell: number; maps: boolean }
  | { type: 'shade'; id: number; heights: Float32Array; n: number; cell: number; sun: [number, number, number] };
export type WeatherReply =
  | { type: 'flow'; id: number; fields: Float32Array; maps: TerrainMaps | null }
  | { type: 'shade'; id: number; shade: Uint8Array };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (e: MessageEvent<WeatherJob>) => {
  const m = e.data;
  if (m.type === 'flow') {
    const fields = solveFlow(m.heights, m.n, m.cell);
    const maps = m.maps ? analyse(m.heights, m.n, m.cell) : null;
    ctx.postMessage({ type: 'flow', id: m.id, fields, maps } satisfies WeatherReply, [fields.buffer]);
  } else {
    const shade = sunVisibility(m.heights, m.n, m.cell, m.sun);
    ctx.postMessage({ type: 'shade', id: m.id, shade } satisfies WeatherReply, [shade.buffer]);
  }
};
