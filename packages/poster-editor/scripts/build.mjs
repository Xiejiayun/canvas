import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {readdirSync, readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'tsup';
const root = fileURLToPath(new URL('../', import.meta.url)), require = createRequire(import.meta.url);
process.chdir(root);
await import('./verify-source.mjs');
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '-p', 'tsconfig.json'], {cwd: root, stdio: 'inherit'});
// Rewrite Konva internal subpath imports (`konva/lib/Util.js`, `konva/lib/shapes/Text.js`)
// through the single `konva` package entry (plus a pure copy of `stringToArray` from Konva 10.3.1)
// so Vite dev server never loads a second Konva/React graph when lazy-loading `@societas/poster-editor`
// after `@societas/poster-editor/snapshot`.
const konvaSubpathShimPlugin = {
  name: 'poster-editor-konva-single-entry',
  setup(esbuildPlugin) {
    esbuildPlugin.onResolve({filter: /^konva\/lib\/Util\.js$/}, () => ({path: 'konva-util-shim', namespace: 'poster-konva-shim'}));
    esbuildPlugin.onResolve({filter: /^konva\/lib\/shapes\/Text\.js$/}, () => ({path: 'konva-text-shim', namespace: 'poster-konva-shim'}));
    esbuildPlugin.onLoad({filter: /^konva-util-shim$/, namespace: 'poster-konva-shim'}, () => ({
      contents: "import Konva from 'konva';\nexport const Transform = Konva.Transform;\nexport const Util = Konva.Util;\n",
      loader: 'js',
    }));
    esbuildPlugin.onLoad({filter: /^konva-text-shim$/, namespace: 'poster-konva-shim'}, () => ({
      contents: `export function stringToArray(string) {
  return [...string].reduce((acc, char, index, array) => {
    if (/\\p{Emoji}/u.test(char)) {
      const nextChar = array[index + 1];
      if (nextChar && /\\p{Emoji_Modifier}|\\u200D/u.test(nextChar)) {
        acc.push(char + nextChar);
        array[index + 1] = '';
      } else {
        acc.push(char);
      }
    } else if (/\\p{Regional_Indicator}{2}/u.test(char + (array[index + 1] || ''))) {
      acc.push(char + array[index + 1]);
    } else if (index > 0 && /\\p{Mn}|\\p{Me}|\\p{Mc}/u.test(char)) {
      acc[acc.length - 1] += char;
    } else if (char) {
      acc.push(char);
    }
    return acc;
  }, []);
}\n`,
      loader: 'js',
    }));
  },
};
const outDir = fileURLToPath(new URL('../dist/', import.meta.url));
await build({entry: {
  index: fileURLToPath(new URL('../src/index.ts', import.meta.url)),
  'snapshot-entry': fileURLToPath(new URL('../src/snapshot-entry.ts', import.meta.url)),
  'preview-entry': fileURLToPath(new URL('../src/preview-entry.tsx', import.meta.url)),
}, outDir,
  tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)), format: ['esm'], platform: 'browser', target: 'es2023', dts: true, sourcemap: true, splitting: true, clean: true,
  noExternal: [/^konva\/lib\//],
  esbuildPlugins: [konvaSubpathShimPlugin],
  outExtension: () => ({js: '.js'}), external: [/^@societas\//, /^react(?:\/|$)/, /^react-dom(?:\/|$)/, /^konva$/, /^fflate$/]});
// esbuild strips `with { type: 'json' }` on external JSON module imports.
// Restore it so downstream Rollup/Vite/Node consumers match `@societas/poster-core/assets/text-runtime/manifest.json`
// with zero import-attribute mismatch warnings.
const jsonImportRe = /(import\s+[^;\n]+?\s+from\s+["']@societas\/poster-core\/assets\/text-runtime\/manifest\.json["'])(?!\s*with\s*\{)/g;
for (const name of readdirSync(outDir)) {
  if (!name.endsWith('.js')) continue;
  const filePath = new URL(`../dist/${name}`, import.meta.url);
  const source = readFileSync(filePath, 'utf8');
  const updated = source.replace(jsonImportRe, '$1 with { type: "json" }');
  if (updated !== source) writeFileSync(filePath, updated, 'utf8');
}
// Package consumers receive declarations, not the upstream compilation unit.
// Keep CSS as an explicit side effect and retain core ?url imports for Vite.
writeFileSync(new URL('../dist/entry.js', import.meta.url), "import './index.css';\nexport * from './index.js';\n");
