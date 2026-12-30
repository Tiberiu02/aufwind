import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 900,
  },
  worker: { format: 'es' },
  test: { testTimeout: 40000 },
  server: { host: '127.0.0.1', port: 5173 },
});
