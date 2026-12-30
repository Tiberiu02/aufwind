/**
 * Takes the blue haze between the ground and the survey's camera out of a photo: what is black in it
 * becomes black, and the rest is spread out again.
 */
export function unveil(g: OffscreenCanvasRenderingContext2D, size: number, veil: readonly number[]) {
  for (const [how, c] of [['difference', veil], ['color-dodge', veil.map((v) => Math.round(v * 1.1 + 8))]] as const) {
    g.globalCompositeOperation = how; g.fillStyle = `rgb(${c.join()})`; g.fillRect(0, 0, size, size);
  }
  g.globalCompositeOperation = 'source-over';
}
