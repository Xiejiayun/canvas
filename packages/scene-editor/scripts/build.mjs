import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'tsup';
const root = fileURLToPath(new URL('../', import.meta.url)), require = createRequire(import.meta.url);
process.chdir(root);
await import('./verify-source.mjs');
execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '--noEmit', '-p', 'tsconfig.json'], {cwd: root, stdio: 'inherit'});
// Inline React 19's pure `createPortal` descriptor (which only builds a `Symbol.for('react.portal')`
// object) so lazy-loading `@societas/scene-editor` in Vite dev never introduces a bare `react-dom`
// dependency mid-session after `react-dom/client`, which would trigger Vite dep re-optimization and
// split React into two module instances on subsequent lazy imports.
const reactDomPortalShimPlugin = {
  name: 'scene-editor-react-dom-portal-shim',
  setup(esbuildPlugin) {
    esbuildPlugin.onResolve({filter: /^react-dom$/}, () => ({path: 'react-dom-portal-shim', namespace: 'scene-react-dom-shim'}));
    esbuildPlugin.onLoad({filter: /^react-dom-portal-shim$/, namespace: 'scene-react-dom-shim'}, () => ({
      contents: `const REACT_PORTAL_TYPE = Symbol.for('react.portal');
export function createPortal(children, container, key = null) {
  if (!container || (container.nodeType !== 1 && container.nodeType !== 9 && container.nodeType !== 11)) {
    throw new Error('Target container is not a DOM element.');
  }
  return { $$typeof: REACT_PORTAL_TYPE, key: key == null ? null : String(key), children, containerInfo: container, implementation: null };
}\n`,
      loader: 'js',
    }));
  },
};
await build({entry: {
  index: fileURLToPath(new URL('../src/index.ts', import.meta.url)),
  'snapshot-entry': fileURLToPath(new URL('../src/snapshot-entry.ts', import.meta.url)),
  'preview-entry': fileURLToPath(new URL('../src/preview-entry.tsx', import.meta.url)),
}, outDir: fileURLToPath(new URL('../dist/', import.meta.url)),
  tsconfig: fileURLToPath(new URL('../tsconfig.json', import.meta.url)), format: ['esm'], platform: 'browser', target: 'es2023', dts: true, sourcemap: true, splitting: true, clean: true,
  noExternal: [/^react-dom$/],
  esbuildPlugins: [reactDomPortalShimPlugin],
  outExtension: () => ({js: '.js'}), external: [/^@societas\//, /^react(?:\/|$)/, /^react-dom\//, /^three(?:\/|$)/, 'lucide-react']});
writeFileSync(new URL('../dist/entry.js', import.meta.url), "import './index.css';\nexport * from './index.js';\n");
const previewEntryPath = new URL('../dist/preview-entry.js', import.meta.url);
const previewEntryCode = (await import('node:fs')).readFileSync(previewEntryPath, 'utf8');
if ((await import('node:fs')).existsSync(new URL('../dist/preview-entry.css', import.meta.url)) && !previewEntryCode.includes('./preview-entry.css')) {
  writeFileSync(previewEntryPath, `import './preview-entry.css';\n${previewEntryCode}`);
}
