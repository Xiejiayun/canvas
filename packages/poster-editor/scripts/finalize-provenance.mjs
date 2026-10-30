import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), source = process.argv[2];
if (!source || process.argv[3] !== '--record-reviewed-adaptations') throw new Error('Pass upstream path and --record-reviewed-adaptations after reviewing the diff');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const path = resolve(root, 'provenance/source-manifest.json'), manifest = JSON.parse(readFileSync(path));
for (const file of manifest.files) {
  const original = execFileSync('git', ['-C', source, 'show', `${manifest.revision}:${file.sourcePath}`], {maxBuffer: 8 * 1024 * 1024});
  if (hash(original) !== file.sourceSha256) throw new Error(`Upstream hash mismatch: ${file.sourcePath}`);
  file.originalPath = `provenance/upstream/${file.path}.source`;
  const originalPath = resolve(root, file.originalPath); mkdirSync(dirname(originalPath), {recursive: true}); writeFileSync(originalPath, original);
  file.adaptedSha256 = hash(readFileSync(resolve(root, file.path)));
}
manifest.generated = ['src/builtin-asset-urls.ts', 'src/builtin-font-coverage.json', 'provenance/font-coverage.json'].map(path => ({path, sha256: hash(readFileSync(resolve(root, path)))}));
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n');
writeFileSync(resolve(root, 'LICENSE'), execFileSync('git', ['-C', source, 'show', `${manifest.revision}:LICENSE`]));
console.log(`Recorded ${manifest.files.length} reviewed adaptations with byte-exact originals`);
