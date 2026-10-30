import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
await build({ root, configFile: false, publicDir: false, logLevel: 'warn',
  build: { target: 'es2023', outDir: fileURLToPath(new URL('../dist/native-renderer/', import.meta.url)), emptyOutDir: true,
    assetsInlineLimit: 0, sourcemap: false,
    rollupOptions: { input: fileURLToPath(new URL('../src/native-render-entry.ts', import.meta.url)), output: { entryFileNames: 'entry.js' } },
  },
});
