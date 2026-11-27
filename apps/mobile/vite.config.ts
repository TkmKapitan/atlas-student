import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

/**
 * The phone client.
 *
 * Served by the desktop under `/mobile/`, which is why the base path is set: the same bundle is
 * loaded over the home network the first time and from the phone's own storage afterwards, and a
 * bundle that assumed it lived at the root would ask for its assets in the wrong place.
 */
export default defineConfig({
  base: '/mobile/',
  plugins: [react()],
  // The PDF reader uses the desktop's pdf.js: one copy and one version for both clients.
  resolve: {
    alias: { 'pdfjs-dist': fileURLToPath(new URL('../desktop/node_modules/pdfjs-dist', import.meta.url)) },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
  },
  server: {
    port: 5318,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:4317', changeOrigin: false },
    },
  },
});
