import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFileSync, writeFileSync} from 'node:fs';
import {dirname, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), source = process.argv[2];
if (!source || process.argv[3] !== '--record-reviewed-adaptations') throw new Error('Provide upstream path and --record-reviewed-adaptations after reviewing the diff');
const path = value => {const absolute = resolve(root, value); assert.ok(absolute.startsWith(root + sep)); return absolute;};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const manifestPath = path('provenance/source-manifest.json'), manifest = JSON.parse(readFileSync(manifestPath));
assert.equal(manifest.revision, 'a01b663a4083b8d2de67855de0c3e7cfb3182dc7');
for (const file of manifest.files) {
  const bytes = execFileSync('git', ['-C', source, 'show', `${manifest.revision}:${file.sourcePath}`], {maxBuffer: 8 * 1024 * 1024});
  assert.equal(hash(bytes), file.sourceSha256, `Pinned original differs: ${file.sourcePath}`);
  assert.equal(hash(readFileSync(path(file.originalPath))), file.sourceSha256, `Retained original differs: ${file.originalPath}`);
  file.adaptedSha256 = hash(readFileSync(path(file.path)));
}
writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(`Recorded ${manifest.files.length} reviewed Scene adaptations; retained originals unchanged`);
