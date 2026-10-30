import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, writeFileSync, existsSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), source = process.argv[2];
if (!source) throw new Error('Provide the read-only Scene Git checkout');
const revision = 'a01b663a4083b8d2de67855de0c3e7cfb3182dc7';
const mappings = [
  ...['comment-layer.tsx', 'editor.tsx', 'object-tree.tsx', 'session.ts', 'styles.css', 'viewport.ts'].map(name => [`packages/view-scene/src/${name}`, `src/${name}`]),
  ...['object-tree.test.ts', 'viewport.test.ts'].map(name => [`tests/view-scene/${name}`, `test/${name}`]),
  ['tests/glb-fixtures.ts', 'test/glb-fixtures.ts'],
  ...['triangle.glb', 'hierarchy-box.glb', 'two-scenes.glb'].map(name => [`tests/fixtures/${name}`, `test/fixtures/${name}`]),
];
if (existsSync(resolve(root, 'provenance/source-manifest.json'))) throw new Error('Extraction already exists; preserve reviewed adaptations');
const files = mappings.map(([sourcePath, path]) => {
  const bytes = execFileSync('git', ['show', `${revision}:${sourcePath}`], {cwd: source, maxBuffer: 8 * 1024 * 1024});
  const originalPath = `provenance/upstream/${path}.source`;
  for (const target of [path, originalPath]) {mkdirSync(dirname(resolve(root, target)), {recursive: true}); writeFileSync(resolve(root, target), bytes);}
  return {sourcePath, path, originalPath, sourceSha256: createHash('sha256').update(bytes).digest('hex')};
});
writeFileSync(resolve(root, 'provenance/source-manifest.json'), JSON.stringify({source: 'https://github.com/Xiejiayun/scene', revision, files,
  excluded: ['interactive.ts', 'thumbnail.ts', 'view.ts (UniDocs bootstrap)', 'archive.ts (already in scene-core)', 'Operator/server/UniDocs protocols']}, null, 2) + '\n');
console.log(`Extracted ${files.length} byte-exact pinned sources and fixtures`);
