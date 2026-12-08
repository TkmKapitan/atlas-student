import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const require = createRequire(import.meta.url);

/**
 * The heading font (Bricolage Grotesque) is bundled as woff2 files; the SIL Open Font License 1.1
 * asks that its text travel with every copy, so it goes into the build beside them.
 */
function fontLicence(): Plugin {
  return {
    name: 'atlas-font-licence',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'licenses/BricolageGrotesque-OFL.txt',
        source: readFileSync(require.resolve('@fontsource-variable/bricolage-grotesque/LICENSE'), 'utf8'),
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), fontLicence()],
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
