import { defineConfig } from 'vite';

export default defineConfig({
  // Pre-bundle the SDK so the first visitor never hits Vite's "new dependency, reloading" refresh.
  optimizeDeps: { include: ['@flagsmith/flagsmith'] },
  server: {
    port: 5173,
    strictPort: true,
    // No hot reload: saving a file mid-run must not change the page under a persona.
    hmr: false,
    watch: { ignored: ['**/out/**'] },
  },
});
