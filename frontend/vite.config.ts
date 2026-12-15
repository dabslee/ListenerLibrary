import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Django serves the built bundles through collectstatic at /static/, and
// returns dist/index.html for every SPA route (see player/spa.py).
const DJANGO = process.env.DJANGO_URL || 'http://127.0.0.1:8000';
const proxied = ['/api', '/track', '/media', '/static', '/accounts', '/admin', '/sw.js', '/manifest.webmanifest'];

export default defineConfig(({ command }) => ({
  base: command === 'build' ? '/static/' : '/',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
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
