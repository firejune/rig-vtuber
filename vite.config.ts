import { defineConfig } from 'vite';

// Relative base so the same build loads from the Electron app:// origin or any static host.
export default defineConfig({
  base: './',
  build: { target: 'es2022', outDir: 'dist', emptyOutDir: true },
});
