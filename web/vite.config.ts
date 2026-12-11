import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

// The editor build for the Tauri app (shell-tauri/app/tauri.conf.json, frontendDist).
const outDir = fileURLToPath(new URL('./dist/', import.meta.url));

// The UI catalogs and the release notes (What's new) live in publishing/, outside web/.
const webRoot = fileURLToPath(new URL('./', import.meta.url));
const catalogs = fileURLToPath(new URL('../publishing/copy/i18n/', import.meta.url));
const releaseNotes = fileURLToPath(new URL('../publishing/release-notes/', import.meta.url));

export default defineConfig({
  base: './',
  server: {
    fs: { allow: [webRoot, catalogs, releaseNotes] },
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    rollupOptions: {
      // The production build has only the editor page. The harness runs in dev only.
      input: { index: fileURLToPath(new URL('./index.html', import.meta.url)) },
    },
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
