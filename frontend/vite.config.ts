import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Django serves the built bundles through collectstatic at /static/, and
// returns dist/index.html for every SPA route (see player/spa.py).
const DJANGO = process.env.DJANGO_URL || 'http://127.0.0.1:8000';
// '/track' is a pattern because /tracks/ and /track/<id>/edit/ are SPA pages.
const proxied = [
  '/api',
  '^/track/\\d+/(stream|download|transcript/export)',
  '^/ebook/\\d+/download',
  '/media',
  '/static',
  '/accounts',
  '/admin',
  '/sw.js',
  '/manifest.webmanifest',
];

export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/static/' : '/',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // No source maps by default: dist/ is collected into /static/ and served
    // publicly, one 2.7 MB map per deploy. BUILD_SOURCEMAP=1 npm run build
    // writes them for a local debugging build.
    sourcemap: process.env.BUILD_SOURCEMAP === '1',
  },
  server: {
    port: 5173,
    proxy: Object.fromEntries(proxied.map((p) => [p, { target: DJANGO, changeOrigin: false }])),
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
  },
}));
