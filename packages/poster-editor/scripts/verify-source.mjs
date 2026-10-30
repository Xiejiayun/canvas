import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const path = value => {const absolute = resolve(root, value); assert.ok(absolute.startsWith(root + sep), 'Manifest path must stay in the package'); return absolute;};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = JSON.parse(readFileSync(path('provenance/source-manifest.json')));
assert.equal(manifest.revision, '8627c60533f3f093eb3e5f4409a0fa9f902db9ac');
for (const file of manifest.files) {
  assert.equal(hash(readFileSync(path(file.originalPath))), file.sourceSha256, `Original source changed: ${file.sourcePath}`);
  assert.equal(hash(readFileSync(path(file.path))), file.adaptedSha256, `Reviewed adaptation changed: ${file.path}`);
}
for (const file of manifest.generated) assert.equal(hash(readFileSync(path(file.path))), file.sha256, `Generated asset catalog changed: ${file.path}`);
const fonts = JSON.parse(readFileSync(path('provenance/font-coverage.json'))).fonts;
for (const font of fonts) {
  const bytes = readFileSync(resolve(root, '../poster-core/assets/fonts', font.file));
  assert.equal(bytes.length, font.byteLength); assert.equal(hash(bytes), font.sha256);
}
console.log(`Verified ${manifest.files.length} original sources and reviewed adaptations, ${fonts.length} font identities`);
