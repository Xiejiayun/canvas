import { fontAssets, photoAssets, runtimeAssets } from './builtin-asset-urls.js';

interface Asset { url: string; byteLength: number; sha256: string }
/** Fixed reviewed assets only. Document data cannot supply a URL to this loader. */
async function readAsset(catalog: Record<string, Asset>, id: string): Promise<Uint8Array<ArrayBuffer>> {
  const record = catalog[id];
  if (!record) throw new Error(`未知内置资源：${id}`);
  const response = await fetch(record.url);
  if (!response.ok) throw new Error(`内置资源加载失败：${id} (${response.status})`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== record.byteLength) throw new Error(`内置资源长度不符：${id}`);
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  if (digest !== record.sha256) throw new Error(`内置资源摘要不符：${id}`);
  return bytes;
}
export const readBuiltinFont = (id: string) => readAsset(fontAssets, id);
export const readBuiltinPhoto = (id: string) => readAsset(photoAssets, id);
export const readBuiltinRuntime = (id: string) => readAsset(runtimeAssets, id);
export function bytesBase64(bytes: Uint8Array): string {
  const maybeNative = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (typeof maybeNative === 'function') return maybeNative.call(bytes);
  const globalBuf = (globalThis as { Buffer?: { from(input: Uint8Array): { toString(enc: 'base64'): string } } }).Buffer;
  if (globalBuf !== undefined) return globalBuf.from(bytes).toString('base64');
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  return btoa(binary);
}
