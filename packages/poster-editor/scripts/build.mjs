import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'tsup';
const root = fileURLToPath(new URL('../', import.meta.url)), require = createRequire(import.meta.url);
process.chdir(root);
await import('./verify-source.mjs');
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '-p', 'tsconfig.json'], {cwd: root, stdio: 'inherit'});
await build({entry: {index: fileURLToPath(new URL('../src/index.ts', import.meta.url))}, outDir: fileURLToPath(new URL('../dist/', import.meta.url)),
  tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)), format: ['esm'], platform: 'browser', target: 'es2023', dts: true, sourcemap: true, clean: false,
  outExtension: () => ({js: '.js'}), external: [/^@societas\//, /^react(?:\/|$)/, /^react-dom(?:\/|$)/, 'fflate', 'konva']});
// Package consumers receive declarations, not the upstream compilation unit.
// Keep CSS as an explicit side effect and retain core ?url imports for Vite.
writeFileSync(new URL('../dist/entry.js', import.meta.url), "import './index.css';\nexport * from './index.js';\n");
