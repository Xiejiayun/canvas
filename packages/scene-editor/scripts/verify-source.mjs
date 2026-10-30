import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync, readdirSync} from 'node:fs';
import {dirname, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const path = value => {const absolute = resolve(root, value); assert.ok(absolute.startsWith(root + sep)); return absolute;};
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = JSON.parse(readFileSync(path('provenance/source-manifest.json')));
assert.equal(manifest.revision, 'a01b663a4083b8d2de67855de0c3e7cfb3182dc7');
for (const file of manifest.files) {
  assert.equal(hash(readFileSync(path(file.originalPath))), file.sourceSha256, `Original source changed: ${file.originalPath}`);
  assert.equal(hash(readFileSync(path(file.path))), file.adaptedSha256, `Reviewed adaptation changed: ${file.path}`);
}
for (const file of readdirSync(path('src'))) {
  if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
  const source = readFileSync(path(`src/${file}`), 'utf8');
  assert.ok(!/from\s+['"](?:@unidocs\/(?:view-sdk|operator)|.*workspace[\\/]scene)/.test(source), `Forbidden runtime boundary: ${file}`);
}
console.log(`Verified ${manifest.files.length} byte-exact originals and reviewed Scene adaptations`);
