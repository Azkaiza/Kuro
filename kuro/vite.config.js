import { defineConfig } from 'vite';

export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } },
  // Sin incrustar recursos como data: URL, que la política de seguridad bloquea.
  build: { target: 'chrome120', chunkSizeWarningLimit: 1500, assetsInlineLimit: 0 },
});
