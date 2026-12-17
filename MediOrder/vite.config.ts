import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

export default defineConfig({
  root: 'web',
  publicDir: 'public',
  plugins: [preact()],
  define: { __BUILD__: JSON.stringify(process.env.BUILD_ID || new Date().toISOString().slice(0, 16)) },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2020',
    chunkSizeWarningLimit: 900,
  },
});
