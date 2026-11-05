import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { cloneDocument, validateDocument } from './document.js';
import { verifyAssetBytes } from './glb.js';
import { SCENE_LIMITS, type SceneAsset, type SceneDocument } from './types.js';

export const ownBuffer = (bytes: Uint8Array): ArrayBuffer => Uint8Array.from(bytes).buffer;
export const digest = async (bytes: Uint8Array): Promise<string> => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', ownBuffer(bytes))), value => value.toString(16).padStart(2, '0')).join('');
const encoder = new TextEncoder();
// JSON escaping can expand a valid 1 MiB CBOR snapshot substantially. Keep the
// portable representation bounded separately; validateDocument still checks CBOR.
const packageJsonBytes = 8 * 1024 * 1024, manifestBytes = 256 * 1024;

function checkPackageStructure(scene: Uint8Array, manifest: Uint8Array): void {
  if (scene.length > packageJsonBytes || manifest.length > manifestBytes) throw new Error('项目包结构超出预算');
}

/** fflate's filter receives the central-directory size before allocating a file. */
function unpack(bytes: Uint8Array, maxBytes: number): Record<string, Uint8Array> {
  if (bytes.length > SCENE_LIMITS.downloadBytes) throw new Error('项目包超过 16 MiB 上限');
  let total = 0, count = 0; const names = new Set<string>();
  return unzipSync(bytes, { filter: entry => {
    if (++count > 1024 || names.has(entry.name) || !/^(manifest\.json|scene\.json|assets\/[a-f0-9]{64}\.glb)$/.test(entry.name)) throw new Error('项目包包含不支持或重复的路径');
    names.add(entry.name);
    // fflate copies stored entries by size, but bounds DEFLATE output by
    // originalSize. Both paths must fit the budget before any output allocation.
    if (entry.compression === 0 && entry.size !== entry.originalSize) throw new Error('项目包条目大小不一致');
    const limit = entry.name === 'scene.json' ? packageJsonBytes : entry.name === 'manifest.json' ? manifestBytes : SCENE_LIMITS.glbBytes;
    if (entry.originalSize > limit) throw new Error('项目包结构超出预算');
    total += entry.originalSize;
    if (!Number.isSafeInteger(entry.originalSize) || entry.originalSize < 0 || total > maxBytes) throw new Error('项目包解压体积超出预算');
    return true;
  } });
}

interface Manifest { format: 'scene-package' | 'canvas-scene-draft'; version: 1; assets: { assetId: string; file: string; sha256: string; byteLength: number }[] }
/** Bundled palette variants reuse one archive and supply only their scene JSON. */
export interface NativeArchiveSource { archive: Uint8Array; sceneJson?: Uint8Array }
type PortableAsset = Omit<SceneAsset, 'blob'> & { blob: { file: string } | null };
type PortableDocument = Omit<SceneDocument, 'scene'> & { scene: Omit<SceneDocument['scene'], 'assets'> & { assets: Record<string, PortableAsset> } };

export async function exportNative(doc: SceneDocument, read: (hash: string) => Promise<Uint8Array>): Promise<Uint8Array> {
  // Capture before the first host callback so edits during an asynchronous read
  // cannot change the manifest or its relationship with the portable document.
  const snapshot = cloneDocument(doc);
  validateDocument(snapshot);
  const files: Record<string, Uint8Array> = {};
  const manifest: Manifest = { format: 'scene-package', version: 1, assets: [] };
  const portable = JSON.parse(JSON.stringify(snapshot)) as PortableDocument;
  for (const [assetId, asset] of Object.entries(snapshot.scene.assets)) {
    const bytes = await read(asset.sha256);
    await verifyAssetBytes(asset, bytes);
    const file = `assets/${asset.sha256}.glb`;
    files[file] = bytes;
    manifest.assets.push({ assetId, file, sha256: asset.sha256, byteLength: bytes.length });
    portable.scene.assets[assetId]!.blob = { file };
  }
  files['manifest.json'] = strToU8(JSON.stringify(manifest));
  files['scene.json'] = strToU8(JSON.stringify(portable));
  checkPackageStructure(files['scene.json'], files['manifest.json']);
  const result = zipSync(files, { level: 6 });
  if (result.length > SCENE_LIMITS.downloadBytes) throw new Error('项目包超过宿主 16 MiB 下载上限');
  return result;
}

export async function importNative(source: Uint8Array | NativeArchiveSource): Promise<{ document: SceneDocument; assets: Map<string, Uint8Array> }> {
  const bytes = source instanceof Uint8Array ? source : source.archive;
  const files = unpack(bytes, SCENE_LIMITS.assetBytes + packageJsonBytes + manifestBytes);
  if (!files['manifest.json'] || !files['scene.json']) throw new Error('项目包缺少 manifest.json 或 scene.json');
  // The replacement follows the same size, manifest, hash and metadata checks
  // as an archived scene; it never grants trust to the shared asset bytes.
  if (!(source instanceof Uint8Array) && source.sceneJson) files['scene.json'] = source.sceneJson;
  checkPackageStructure(files['scene.json'], files['manifest.json']);
  const manifest = JSON.parse(strFromU8(files['manifest.json'])) as Manifest;
  if (manifest.format !== 'scene-package' || manifest.version !== 1 || !Array.isArray(manifest.assets)) throw new Error('不支持的项目包格式');
  const doc = JSON.parse(strFromU8(files['scene.json'])) as PortableDocument;
  if (!doc?.scene?.assets || typeof doc.scene.assets !== 'object') throw new Error('无效的场景结构');
  const assets = new Map<string, Uint8Array>();
  const ids = new Set<string>(), paths = new Set(['manifest.json', 'scene.json']);
  for (const item of manifest.assets) {
    if (typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256) || item.file !== `assets/${item.sha256}.glb` || ids.has(item.assetId)) throw new Error('无效或重复的资产清单');
    ids.add(item.assetId); paths.add(item.file);
    const asset = doc.scene.assets[item.assetId];
    const content = files[item.file];
    if (!asset || asset.sha256 !== item.sha256 || asset.blob?.file !== item.file || !content || content.length !== item.byteLength || asset.byteLength !== content.length || await digest(content) !== item.sha256) throw new Error('项目包资产丢失或哈希不匹配');
    // Portable assets must be uploaded and authorized by the destination Host.
    // A package never imports the previous Host's storage/read capabilities.
    asset.blob = null;
    assets.set(item.sha256, content);
  }
  if (Object.keys(doc.scene.assets).some(id => !ids.has(id)) || Object.keys(files).some(file => !paths.has(file))) throw new Error('项目包含未声明资产');
  const document = validateDocument(doc);
  for (const asset of Object.values(document.scene.assets)) await verifyAssetBytes(asset, assets.get(asset.sha256)!);
  return { document, assets };
}

/** Draft stores a portable snapshot plus only bytes not yet safely in a committed version. */
export function encodeDraft(doc: SceneDocument, pending: ReadonlyMap<string, Uint8Array>): Uint8Array {
  validateDocument(doc);
  const portable = cloneDocument(doc);
  const files: Record<string, Uint8Array> = {};
  const manifest: Manifest = { format: 'canvas-scene-draft', version: 1, assets: [] };
  for (const [assetId, asset] of Object.entries(doc.scene.assets)) {
    const bytes = pending.get(asset.sha256);
    if (bytes) {
      const file = `assets/${asset.sha256}.glb`;
      files[file] = bytes;
      manifest.assets.push({ assetId, file, sha256: asset.sha256, byteLength: bytes.length });
    }
  }
  files['scene.json'] = encoder.encode(JSON.stringify(portable));
  files['manifest.json'] = encoder.encode(JSON.stringify(manifest));
  // No compression makes the 8 MiB promise reflect recoverable local bytes.
  // Capture time is not draft content. Use ZIP's local-time epoch so unchanged
  // drafts retain identical bytes across retries, timezones and clock changes.
  const result = zipSync(files, { level: 0, mtime: new Date(1980, 0, 1) });
  if (result.length > SCENE_LIMITS.draftBytes) throw new Error('此导入尚不能完整备份（草稿上限 8 MiB），请先保存文档');
  return result;
}

export async function decodeDraft(bytes: Uint8Array): Promise<{ document: SceneDocument; assets: Map<string, Uint8Array>; missingAssets: string[] }> {
  if (bytes.length > SCENE_LIMITS.draftBytes) throw new Error('草稿超出 8 MiB 上限');
  const files = unpack(bytes, SCENE_LIMITS.draftBytes);
  if (!files['scene.json'] || !files['manifest.json']) throw new Error('草稿结构不完整');
  const doc: unknown = JSON.parse(strFromU8(files['scene.json']));
  const manifest = JSON.parse(strFromU8(files['manifest.json'])) as Manifest;
  if (manifest.format !== 'canvas-scene-draft' || manifest.version !== 1 || !Array.isArray(manifest.assets)) throw new Error('草稿格式无效；UniDocs 草稿请先导出原生 Scene 项目包再导入');
  const assets = new Map<string, Uint8Array>();
  const document = validateDocument(doc);
  const listedIds = new Set<string>(), missingAssets = new Set<string>();
  for (const item of manifest.assets) {
    const asset = document.scene.assets[item.assetId], content = files[item.file];
    if (listedIds.has(item.assetId) || item.file !== `assets/${item.sha256}.glb` || !asset || asset.sha256 !== item.sha256 || asset.byteLength !== item.byteLength) throw new Error('草稿资产清单无效');
    listedIds.add(item.assetId);
    if (!content) {
      // Keep the validated descriptor and object identities so the user can
      // select the original file. Never manufacture bytes or a committed ref.
      missingAssets.add(item.assetId); asset.blob = null; continue;
    }
    if (content.length !== item.byteLength || await digest(content) !== item.sha256) throw new Error('草稿模型哈希不匹配，无法恢复损坏的文件');
    await verifyAssetBytes(asset, content);
    assets.set(item.sha256, content);
  }
  for (const [assetId, asset] of Object.entries(document.scene.assets)) {
    if (!asset.blob && !assets.has(asset.sha256)) missingAssets.add(assetId);
    else missingAssets.delete(assetId);
  }
  return { document: cloneDocument(document), assets, missingAssets: [...missingAssets] };
}
