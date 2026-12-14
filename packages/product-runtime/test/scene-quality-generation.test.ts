import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyOperations, compileQualityAsset, createAssetImport, createEmptyDocument, createEmptySpaceDocument,
  encodeSnapshot, identityTransform, inspectGlb, verifyAssetBytes,
} from '@societas/scene-core';
import type { ArtifactResourceRef } from '@societas/blob-store-contracts';
import type { NativeArtifactEditScope, SceneArtifactDocument } from '@societas/editable-artifact-contracts';
import { hasSceneQualityOperations, prepareSceneModelOperations, sceneQualityOperationsPrompt } from '../src/scene-quality-generation.js';

const now = '2026-11-04T08:00:00.000Z', groupId = 'c0000000-0000-4000-8000-000000000001';
const whole: NativeArtifactEditScope = { scope: 'document', pageId: '', objectIds: [] };
function document(advanced = false): SceneArtifactDocument {
  return { schemaVersion: 1, kind: 'scene', prototypeId: 'quality-scene', name: 'Product', createdAt: now, updatedAt: now, content: advanced ? createEmptySpaceDocument() : createEmptyDocument() };
}
function quality(alias = 'product') {
  return { type: 'createQualityObject', alias, name: 'Speaker', parts: [{ key: 'body', geometry: { type: 'rounded-box', size: [0.12, 0.2, 0.08], radius: 0.006 }, material: { preset: 'walnut' } }], position: [0, 0.1, 0] };
}
function uploader() {
  const uploads: { resource: ArtifactResourceRef; bytes: Uint8Array }[] = [];
  return { uploads, stageResource: async (resource: ArtifactResourceRef, bytes: Uint8Array) => {
    uploads.push({ resource, bytes }); return { hash: resource.hash, source: { kind: 'upload' as const, uploadId: `quality-upload-${uploads.length}` } };
  } };
}

test('quality creation compiles real texture-bearing GLB, edits a named part and stages the captured product', async () => {
  const source = document(true), before = structuredClone(source), host = uploader();
  const result = await prepareSceneModelOperations({ document: source, scope: whole, now, stageResource: host.stageResource,
    operations: [quality(), { type: 'setMaterial', ids: ['$product.body'], patch: { roughness: 0.4 } }, { type: 'createProductStage', objectIds: ['$product'] }] });
  assert.deepEqual(source, before); assert.equal(result.document.content.version, 10); assert.equal(host.uploads.length, 1);
  const uploaded = host.uploads[0]!, metadata = inspectGlb(uploaded.bytes);
  assert.ok(metadata.textureBytes > 0); assert.ok(metadata.triangleCount > 12);
  const asset = Object.values(result.document.content.scene.assets)[0]!;
  assert.deepEqual(asset.blob, uploaded.resource); await verifyAssetBytes(asset, uploaded.bytes);
  assert.deepEqual(result.generatedResources, [{ resource: uploaded.resource, binding: { hash: uploaded.resource.hash, source: { kind: 'upload', uploadId: 'quality-upload-1' } } }]);
  const nodes = Object.values(result.document.content.scene.nodes), lights = nodes.filter(node => node.kind === 'light');
  assert.equal(lights.length, 3); assert.equal(lights.filter(node => node.kind === 'light' && node.light.castShadow).length, 1);
  assert.ok(nodes.some(node => node.kind === 'asset-node' && node.materialOverride?.roughness === 0.4));
  assert.equal(result.document.content.scene.views.default?.projection, 'perspective'); assert.ok(result.document.content.scene.views.detail);
  assert.ok(encodeSnapshot(result.document.content).length > 0);
});

test('identical compiled content shares one upload while preserving two independent object identities', async () => {
  const host = uploader(), result = await prepareSceneModelOperations({ document: document(), scope: whole, now, stageResource: host.stageResource, operations: [quality('left'), quality('right')] });
  assert.equal(host.uploads.length, 1); assert.equal(result.generatedResources.length, 1);
  assert.equal(Object.keys(result.document.content.scene.assets).length, 2);
  assert.equal(Object.values(result.document.content.scene.nodes).filter(node => node.kind === 'asset-instance').length, 2);
});

test('profile operations enforce selection, schema, locks, alias and expanded operation budgets before uploading', async () => {
  const source = document(true), host = uploader();
  source.content = applyOperations(source.content, [{ type: 'createNode', id: groupId, node: { kind: 'group', name: 'Selection', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() } }]).document;
  const scope: NativeArtifactEditScope = { scope: 'selection', pageId: '', objectIds: [groupId] };
  const frame = { type: 'createProfileSolid', alias: 'frame', name: 'Frame', height: 0.2, profile: { type: 'frame', width: 1, depth: 0.5, wall: 0.1 } };
  const prepare = (operations: unknown[], editScope = scope) => prepareSceneModelOperations({ document: source, scope: editScope, now, stageResource: host.stageResource, operations });
  const child = { ...frame, parentId: groupId };
  const result = await prepare([child]);
  assert.equal(Object.values(result.document.content.scene.nodes).find(node => node.kind === 'extrusion')?.parentId, groupId);
  await assert.rejects(prepare([frame]));
  await assert.rejects(prepare([child, { ...child, alias: 'other', blob: {} }]));
  await assert.rejects(prepare([quality('frame'), frame], whole), /aliases/);
  await assert.rejects(prepare(Array.from({ length: 65 }, (_, index) => ({ ...frame, alias: `solid${index}` })), whole), /128/);
  source.content.scene.nodes[groupId]!.locked = true;
  await assert.rejects(prepare([child]));
  assert.deepEqual(host.uploads, []); assert.deepEqual(Object.keys(source.content.scene.nodes), [groupId]);
});

test('selected-subtree quality creation keeps unrelated state and admits only compiler-generated resources', async () => {
  const source = document(); source.content = applyOperations(source.content, [{ type: 'createNode', id: groupId, node: { kind: 'group', name: 'Selection', parentId: null, order: 0, visible: true, locked: false, transform: identityTransform() } }]).document;
  const scope: NativeArtifactEditScope = { scope: 'selection', pageId: '', objectIds: [groupId] }, host = uploader();
  const result = await prepareSceneModelOperations({ document: source, scope, now, stageResource: host.stageResource, operations: [{ ...quality(), parentId: groupId }] });
  assert.equal(host.uploads.length, 1); assert.deepEqual(result.document.content.scene.nodes[groupId], source.content.scene.nodes[groupId]);
  assert.equal(Object.values(result.document.content.scene.nodes).find(node => node.kind === 'asset-instance')?.parentId, groupId);
  assert.deepEqual(result.document.content.scene.environment, source.content.scene.environment);
});

test('the entire operation batch is validated before any resource upload', async () => {
  for (const tail of [{ type: 'executeCode', source: 'not executable' }, { type: 'setTransform', id: groupId, transform: { position: [0, 0, 0] } }, { type: 'createProductStage', objectIds: ['$future'] }]) {
    const source = document(), before = structuredClone(source), host = uploader();
    await assert.rejects(prepareSceneModelOperations({ document: source, scope: whole, now, stageResource: host.stageResource, operations: [quality(), tail] }));
    assert.equal(host.uploads.length, 0); assert.deepEqual(source, before);
  }
});

test('scope, locks, duplicate aliases and malformed rotations reject before upload', async () => {
  const source = document(); source.content = applyOperations(source.content, [{ type: 'createNode', id: groupId, node: { kind: 'group', name: 'Protected', parentId: null, order: 0, visible: true, locked: true, transform: identityTransform() } }]).document;
  const selected: NativeArtifactEditScope = { scope: 'selection', pageId: '', objectIds: [groupId] };
  for (const [scope, operations] of [[whole, [{ ...quality(), parentId: groupId }]], [selected, [quality()]], [selected, [{ type: 'createProductStage', objectIds: [groupId] }]], [whole, [quality(), quality()]], [whole, [{ ...quality(), rotation: [0, 0, 0, 0] }]]] as const) {
    const host = uploader(); await assert.rejects(prepareSceneModelOperations({ document: source, scope, now, stageResource: host.stageResource, operations: [...operations] })); assert.equal(host.uploads.length, 0);
  }
});

test('model-provided hashes, URLs, upload bindings and copied import operations never obtain compiler authority', async () => {
  const compiled = compileQualityAsset({ name: 'Tiny', parts: [{ key: 'body', geometry: { type: 'sphere', radius: 0.02 }, material: { preset: 'steel' } }] });
  const imported = await createAssetImport(compiled.bytes, 'Tiny');
  for (const operations of [[{ ...quality(), hash: `sha256:${'a'.repeat(64)}` }], [{ ...quality(), url: 'https://invalid.example/model.glb' }], [{ ...quality(), binding: { source: 'model' } }], [imported.operation], [quality(), structuredClone(imported.operation)]]) {
    const host = uploader(); await assert.rejects(prepareSceneModelOperations({ document: document(), scope: whole, now, stageResource: host.stageResource, operations })); assert.equal(host.uploads.length, 0);
  }
});

test('upload identity mismatch and cancellation cannot produce a publishable candidate', async () => {
  const source = document(), before = structuredClone(source);
  await assert.rejects(prepareSceneModelOperations({ document: source, scope: whole, now, operations: [quality()], stageResource: async () => ({ hash: `sha256:${'0'.repeat(64)}`, source: { kind: 'upload', uploadId: 'wrong-upload' } }) }), /exact actor-scoped binding/);
  const controller = new AbortController();
  await assert.rejects(prepareSceneModelOperations({ document: source, scope: whole, now, signal: controller.signal, operations: [quality()], stageResource: async resource => { controller.abort(new Error('Cancelled during upload')); return { hash: resource.hash, source: { kind: 'upload', uploadId: 'cancelled-upload' } }; } }), /Cancelled during upload/);
  assert.deepEqual(source, before);
});

test('complete node and light budgets reject before uploading compiled product bytes', async () => {
  const crowded = document();
  for (let index = 1; index < 500; index++) crowded.content.scene.nodes[`c1000000-0000-4000-8000-${String(index).padStart(12, '0')}`] = {
    kind: 'group', name: 'Existing', parentId: null, order: index, visible: true, locked: false, transform: identityTransform(),
  };
  const host = uploader();
  await assert.rejects(prepareSceneModelOperations({ document: crowded, scope: whole, now, stageResource: host.stageResource, operations: [quality()] }), /500|nodes/);
  assert.equal(host.uploads.length, 0);
  const lit = document();
  for (let index = 1; index <= 2; index++) lit.content.scene.nodes[`c2000000-0000-4000-8000-${String(index).padStart(12, '0')}`] = {
    kind: 'light', name: 'Existing light', parentId: null, order: index, visible: true, locked: false, transform: identityTransform(), light: { type: 'point', color: '#ffffff', intensityCandela: 1, distance: 0 },
  };
  await assert.rejects(prepareSceneModelOperations({ document: lit, scope: whole, now, stageResource: host.stageResource, operations: [quality(), { type: 'createProductStage', objectIds: ['$product'] }] }), /lights/);
  assert.equal(host.uploads.length, 0);
});

test('staging a rotated sphere uses true support rather than its inflated world bounding box', async () => {
  const source = document(), materialId = 'c3000000-0000-4000-8000-000000000001';
  source.content = applyOperations(source.content, [{ type: 'createNode', id: groupId, node: {
    kind: 'primitive', name: 'Sphere', parentId: null, order: 0, visible: true, locked: false, materialId, geometry: { type: 'sphere', radius: 0.1 },
    transform: { position: [0, 0.1, 0], rotation: [Math.sin(Math.PI / 8), 0, 0, Math.cos(Math.PI / 8)], scale: [1, 1, 1] },
  }, material: { name: 'Ceramic', type: 'standard', baseColor: '#ffffff', roughness: 0.25, metalness: 0 } }]).document;
  const result = await prepareSceneModelOperations({ document: source, scope: whole, now, operations: [{ type: 'createProductStage', objectIds: [groupId] }] });
  const floor = Object.values(result.document.content.scene.nodes).find(node => node.kind === 'primitive' && node.geometry.type === 'box');
  assert.ok(floor?.kind === 'primitive' && floor.geometry.type === 'box');
  assert.ok(Math.abs(floor.transform.position[1] + floor.geometry.height / 2) < 1e-12);
  assert.deepEqual(result.generatedResources, []);
});

test('staging a saved asset requires verified host bytes and never trusts a hash as read permission', async () => {
  const bytes = compileQualityAsset({ name: 'Saved', parts: [{ key: 'body', geometry: { type: 'sphere', radius: 0.1 }, material: { preset: 'ceramic' } }] }).bytes;
  const imported = await createAssetImport(bytes, 'Saved'), source = document();
  const resource: ArtifactResourceRef = { kind: 'canvas-resource', hash: `sha256:${imported.operation.asset.sha256}`, mediaType: 'model/gltf-binary', sizeBytes: bytes.length };
  imported.operation.asset.blob = resource; source.content = applyOperations(source.content, [imported.operation]).document;
  const operations = [{ type: 'createProductStage', objectIds: [imported.instanceId] }], before = structuredClone(source);
  await assert.rejects(prepareSceneModelOperations({ document: source, scope: whole, now, operations }), /Verified resource access/);
  await assert.rejects(prepareSceneModelOperations({ document: source, scope: whole, now, operations, readResource: async () => new Uint8Array(bytes.length) }), /bytes do not match/);
  let reads = 0;
  const result = await prepareSceneModelOperations({ document: source, scope: whole, now, operations, readResource: async actual => { reads++; assert.deepEqual(actual, resource); return bytes; } });
  assert.equal(reads, 1); assert.deepEqual(result.generatedResources, []); assert.deepEqual(source, before);
});

test('input and uploaded buffers cannot mutate the captured candidate across awaited upload', async () => {
  const source = document(), operations = [quality()];
  const result = await prepareSceneModelOperations({ document: source, scope: whole, now, operations, stageResource: async (resource, bytes) => {
    const hash = resource.hash; source.name = 'External edit'; operations[0]!.name = 'External recipe edit'; bytes.fill(0); resource.hash = `sha256:${'f'.repeat(64)}`;
    return { hash, source: { kind: 'upload', uploadId: 'captured-upload' } };
  } });
  assert.equal(source.name, 'External edit'); assert.equal(result.document.name, 'Product');
  assert.equal(Object.values(result.document.content.scene.assets)[0]!.name, 'Speaker');
  assert.equal(result.generatedResources[0]!.resource.hash, result.generatedResources[0]!.binding.hash);
});

test('quality prompt explains backward aliases, trusted compilation and preservation of editable sources', () => {
  assert.equal(hasSceneQualityOperations([quality()]), true); assert.equal(hasSceneQualityOperations([{ type: 'setEnvironment' }]), false);
  const prompt = sceneQualityOperationsPrompt(); assert.match(prompt, /createQualityObject/); assert.match(prompt, /createProductStage/); assert.match(prompt, /never emit importAsset/); assert.match(prompt, /editable CAD source/);
});

test('quality authoring guidance accounts for the rounded-box allocation limit before the part limit', () => {
  const parts = Array.from({ length: 25 }, (_, index) => ({
    key: `part${index}`, geometry: { type: 'rounded-box', size: [1, 1, 1], radius: 0.1 }, material: { preset: 'plastic' },
  }));
  assert.throws(() => compileQualityAsset({ name: 'Furniture', parts }), /triangle allocation budget/);
  const allowed = compileQualityAsset({ name: 'Furniture', parts: parts.slice(0, 24) });
  assert.equal(inspectGlb(allowed.bytes).triangleCount, 24 * 2028);
  const prompt = sceneQualityOperationsPrompt();
  assert.match(prompt, /rounded-box reserves 2028 triangles/);
  assert.match(prompt, /at most 24 rounded-box parts/);
  assert.match(prompt, /whole scene.*200000 triangles/);
});
