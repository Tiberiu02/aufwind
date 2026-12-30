/** Colours of the photos, before anything is made of them. */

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

let pad: OffscreenCanvasRenderingContext2D | null = null;
/** A satellite picture in the colours the same survey's aerial photos have. */
export function down(b: ImageBitmap, { colour: c, wet }: { colour: number[]; wet: number }): OffscreenCanvas {
  const n = b.width;
  if (pad?.canvas.width !== n) pad = new OffscreenCanvas(n, n).getContext('2d', { willReadFrequently: true })!;
  pad.drawImage(b, 0, 0);
  const d = pad.getImageData(0, 0, n, n), p = d.data;
  for (let o = 0; o < p.length; o += 4) {
    const r = p[o], g = p[o + 1], b = p[o + 2], w = Math.min(1, Math.max(0, (b / (g + 1) - wet) * 5 + 0.5)), l = 1 - w;
    p[o] = r * w + (r * c[0] + g * c[1] + b * c[2] + c[3]) * l;
    p[o + 1] = g * w + (r * c[4] + g * c[5] + b * c[6] + c[7]) * l;
    p[o + 2] = b * w + (r * c[8] + g * c[9] + b * c[10] + c[11]) * l;
  }
  pad.putImageData(d, 0, 0);
  return pad.canvas;
}
