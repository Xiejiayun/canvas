import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Run manually with tsx --conditions=scene-source and the read-only source checkout.
const source = path.resolve(process.argv[2] ?? '');
const commit = execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (commit !== 'a01b663a4083b8d2de67855de0c3e7cfb3182dc7') throw new Error('Unexpected Scene source commit');
execFileSync('git', ['-C', source, 'diff', '--exit-code', 'HEAD', '--', 'packages/doctype-scene', 'packages/view-scene/src/archive.ts']);
const core = await import(pathToFileURL(path.join(source, 'packages/doctype-scene/src/index.ts')).href);
const archive = await import(pathToFileURL(path.join(source, 'packages/view-scene/src/archive.ts')).href);
const { createSBlob } = await import(pathToFileURL(path.join(source, 'node_modules/@unidocs/svalue-codec/dist/index.js')).href);
const bytes = new Uint8Array(await readFile(path.join(source, 'tests/fixtures/hierarchy-box.glb')));
const imported = await core.createAssetImport(bytes, 'upstream-hierarchy-box.glb');
let document = core.applyOperations(core.createDeskDocument(), [imported.operation]).document;
const selected = Object.entries(document.scene.nodes).find(([, node]) => node.kind === 'asset-node' && node.instanceId === imported.instanceId)?.[0];
document = core.applyOperations(document, [
  { type: 'setMaterial', ids: [selected], patch: { baseColor: '#2684ff', roughness: 0.3 } },
  { type: 'translate', id: imported.instanceId, delta: [0.2, 0, 0], space: 'world' },
]).document;
document.scene.assets[imported.assetId].blob = createSBlob('ab'.repeat(32));
const outputs = {
  'upstream.scene.zip': await archive.exportNative(document, async () => bytes),
  'upstream.scene.cbor': core.encodeSnapshot(document),
  'upstream.draft.zip': archive.encodeDraft(document, new Map()),
};
const directory = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const files = [];
for (const [file, content] of Object.entries(outputs)) {
  await writeFile(path.join(directory, file), content);
  files.push({ file, sha256: createHash('sha256').update(content).digest('hex'), byteLength: content.length });
}
await writeFile(path.join(directory, 'upstream-manifest.json'), JSON.stringify({
  commit, generator: 'test/generate-upstream-fixtures.mjs', instanceId: imported.instanceId,
  assetId: imported.assetId, selectedNodeId: selected, sourceGlb: 'hierarchy-box.glb', files,
}, null, 2) + '\n');
