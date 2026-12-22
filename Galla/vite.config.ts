import fs from 'node:fs';
import { defineConfig, type Plugin } from 'vite';

const BUILD = process.env.BUILD_ID || new Date().toISOString().slice(0, 16);
import preact from '@preact/preset-vite';

/** Lists every built file in precache.json, so the service worker can keep them all (PDF, Excel, scanner) for offline use. */
function precacheList(): Plugin {
  return {
    name: 'galla-precache',
    generateBundle(_opts, bundle) {
      const files = Object.keys(bundle).filter((f) => f.startsWith('assets/')).map((f) => '/' + f);
      this.emitFile({ type: 'asset', fileName: 'precache.json', source: JSON.stringify(files) });
    },
    closeBundle() {
      // A new build gets a new cache name in the service worker.
      const sw = 'dist/sw.js';
      if (fs.existsSync(sw)) fs.writeFileSync(sw, fs.readFileSync(sw, 'utf8').replaceAll('__BUILD__', BUILD.replace(/[^\w-]/g, '')));
    },
  };
}

export default defineConfig({
  root: 'web',
  publicDir: 'public',
  plugins: [preact(), precacheList()],
  define: { __BUILD__: JSON.stringify(BUILD) },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'es2020',
    chunkSizeWarningLimit: 900,
  },
});
