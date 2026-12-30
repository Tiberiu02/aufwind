import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

/** Writes the service worker, which has to know all parts of this edition of the program. */
const keeper: Plugin = {
  name: 'keeper',
  apply: 'build',
  writeBundle({ dir }) {
    const parts = readdirSync(`${dir}/assets`).map((f) => `assets/${f}`);
    writeFileSync(`${dir}/sw.js`, readFileSync(new URL('./src/sw.js', import.meta.url), 'utf8').replace('PARTS = []', `PARTS = ${JSON.stringify(parts)}`));
  },
};

export default defineConfig({
  base: './',
  plugins: [keeper],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
  worker: { format: 'es' },
  server: { host: '127.0.0.1', port: 5173 },
});
