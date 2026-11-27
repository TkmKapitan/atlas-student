import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The client is served from the same origin as the API and loaded from disk, so a
    // sourcemap costs nothing at runtime and makes a production bug diagnosable.
    sourcemap: true,
  },
  server: {
    port: 5317,
    strictPort: true,
    // During `pnpm ui:dev` the client runs on its own port; proxying keeps it same-origin
    // from the browser's point of view, so the security model matches production exactly.
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4317',
        changeOrigin: false,
      },
    },
  },
});
