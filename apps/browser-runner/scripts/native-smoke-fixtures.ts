import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { instantiateTemplate, type PosterContent } from '@societas/poster-core';
import { createTextEngine } from '@societas/poster-core/text-layout';
import { createDeskDocument, createAssetImport, applyOperations } from '@societas/scene-core';
import { collectArtifactResourceRefs, type NativeArtifactDocument } from '@societas/editable-artifact-contracts';
import { canonicalNativeExportJson, type NativeExportSelection } from '@societas/editable-artifact-contracts/native-exports';
import { parseNativeRenderRequest, type NativeRenderRequest, type NativeRenderResource } from '@societas/browser-protocol';

export const digest = (value: Uint8Array | string): string => `sha256:${createHash('sha256').update(value).digest('hex')}`;
export const digestJson = (value: unknown): string => digest(canonicalNativeExportJson(value));
const now = '2026-10-30T00:00:00.000Z';
export function posterDocument(): NativeArtifactDocument & { kind: 'poster' } {
  let sequence = 0;
  const scene = instantiateTemplate('autumn-market', { idFactory: prefix => `${prefix}-${++sequence}` });
  const content: PosterContent = { format: 'canvas-poster/1', scene, resources: {} };
  return { schemaVersion: 1, kind: 'poster', prototypeId: 'native-poster', name: 'Poster export fixture', createdAt: now, updatedAt: now, content };
}
export function sceneDocument(): NativeArtifactDocument & { kind: 'scene' } {
  return { schemaVersion: 1, kind: 'scene', prototypeId: 'native-scene', name: 'Scene export fixture', createdAt: now, updatedAt: now, content: createDeskDocument() };
}
export function nativeRequest(document: NativeArtifactDocument, selection: NativeExportSelection, resources: NativeRenderResource[] = []): NativeRenderRequest {
  return parseNativeRenderRequest({ schemaVersion: 1, renderId: `native-${selection.kind}-${selection.format}`, ...selection,
    document, sourceContentHash: digestJson(document), resourceManifestHash: digestJson(collectArtifactResourceRefs(document)),
    optionsHash: digestJson(selection), resources, maxOutputBytes: 16 * 1024 * 1024 });
}

/** Use installed, pinned bytes so the packaged test also exercises deployment assets. */
export async function posterWithFont() {
  const require = createRequire(import.meta.url);
  const manifest = JSON.parse(await readFile(require.resolve('@societas/poster-core/assets/text-runtime/manifest.json'), 'utf8')) as { identity: string; modules: { id: string; file: string; byteLength: number; sha256: string }[] };
  const modules: Record<string, WebAssembly.Module> = {};
  for (const item of manifest.modules) {
    const bytes = await readFile(require.resolve(`@societas/poster-core/assets/text-runtime/${item.file}`));
    if (bytes.length !== item.byteLength || digest(bytes) !== `sha256:${item.sha256}`) throw new Error('Smoke runtime byte identity mismatch.');
    modules[item.id] = await WebAssembly.compile(bytes);
  }
  const engine = await createTextEngine({ hb: modules['harfbuzz']!, codec: modules['codec']!, callbacks: modules, identity: manifest.identity });
  try {
    const bytes = new Uint8Array(await readFile(require.resolve('@societas/poster-core/assets/fonts/DMSans-Regular.ttf')));
    const prepared = await engine.prepareFontSource(bytes), document = posterDocument(), scene = document.content.scene;
    if (scene.schemaVersion !== 4) throw new Error('Smoke fixture requires v4.');
    scene.fontSources['smoke-font'] = prepared.metadata;
    scene.fonts['smoke-font-face'] = { ...prepared.instance, sourceId: 'smoke-font' };
    const text = Object.values(scene.elements).find(element => element.type === 'text');
    if (text?.type !== 'text') throw new Error('Smoke text fixture is missing.');
    text.text = 'Canvas'; text.defaultStyle.fontId = 'smoke-font-face';
    text.runs = [{ start: 0, end: text.text.length, style: { ...text.defaultStyle } }];
    const reference = { kind: 'canvas-resource' as const, hash: digest(bytes), mediaType: prepared.metadata.mediaType, sizeBytes: bytes.length };
    document.content.resources['smoke-font'] = reference;
    return { document, resources: [{ reference, base64: Buffer.from(bytes).toString('base64') }] };
  } finally { engine.dispose(); }
}

export async function sceneWithGlb() {
  const binary = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ name: 'Verified triangle', mesh: 0 }], meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }], accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] }], bufferViews: [{ buffer: 0, byteLength: binary.length }], buffers: [{ byteLength: binary.length }] }));
  const jsonLength = Math.ceil(json.length / 4) * 4, bytes = Buffer.alloc(12 + 8 + jsonLength + 8 + binary.length);
  bytes.write('glTF'); bytes.writeUInt32LE(2, 4); bytes.writeUInt32LE(bytes.length, 8);
  bytes.writeUInt32LE(jsonLength, 12); bytes.writeUInt32LE(0x4e4f534a, 16); bytes.fill(32, 20, 20 + jsonLength); bytes.set(json, 20);
  bytes.writeUInt32LE(binary.length, 20 + jsonLength); bytes.writeUInt32LE(0x004e4942, 24 + jsonLength); bytes.set(binary, 28 + jsonLength);
  const imported = await createAssetImport(bytes, 'Verified model');
  const reference = { kind: 'canvas-resource' as const, hash: digest(bytes), mediaType: 'model/gltf-binary', sizeBytes: bytes.length };
  imported.operation.asset.blob = reference;
  const document = sceneDocument(); document.content = applyOperations(document.content, [imported.operation]).document;
  return { document, resources: [{ reference, base64: bytes.toString('base64') }] };
}
