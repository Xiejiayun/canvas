import {SCENE_LIMITS} from '@societas/scene-core';
import type {SceneEditorDraft} from './host.js';

type Base64CapableUint8Array = Uint8Array & { toBase64?: () => string };
type Base64CapableUint8ArrayConstructor = Uint8ArrayConstructor & {
  fromBase64?: (b64: string, options?: { alphabet?: 'base64'; lastChunkHandling?: 'loose' | 'strict' }) => Uint8Array<ArrayBuffer>;
};
const ASCII_WS_RE = /[\t\n\f\r ]/;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

export function bytesBase64(bytes: Uint8Array): string {
  const maybeNative = (bytes as Base64CapableUint8Array).toBase64;
  if (typeof maybeNative === 'function') return maybeNative.call(bytes);
  const globalBuf = (globalThis as { Buffer?: { from(input: Uint8Array): { toString(enc: 'base64'): string } } }).Buffer;
  if (globalBuf !== undefined) return globalBuf.from(bytes).toString('base64');
  let value = '';
  for (let offset = 0; offset < bytes.length; offset += 32768) {
    value += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
  }
  return btoa(value);
}

export function decodeValidatedBase64Bytes(base64Str: string): Uint8Array<ArrayBuffer> {
  const maybeFromBase64 = (Uint8Array as Base64CapableUint8ArrayConstructor).fromBase64;
  if (typeof maybeFromBase64 === 'function') {
    if (ASCII_WS_RE.test(base64Str)) throw new SyntaxError('Invalid base64 whitespace');
    return maybeFromBase64(base64Str, { alphabet: 'base64', lastChunkHandling: 'loose' });
  }
  if (!STRICT_BASE64_RE.test(base64Str)) throw new SyntaxError('Invalid base64');
  const globalBuf = (globalThis as { Buffer?: { from(input: string, enc: 'base64'): Uint8Array } }).Buffer;
  if (globalBuf !== undefined) {
    const buf = globalBuf.from(base64Str, 'base64');
    const out = new Uint8Array(buf.byteLength);
    out.set(buf);
    return out;
  }
  const binary = atob(base64Str);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

export function readEnvelope(draft: SceneEditorDraft, placementId: string): Uint8Array {
  if (draft.format !== 'canvas-scene-editor-draft/1' || draft.placementId !== placementId || typeof draft.baseRevisionId !== 'string' || !draft.baseRevisionId
    || !Number.isSafeInteger(draft.editSequence) || draft.editSequence < 0 || typeof draft.bytesBase64 !== 'string'
    || draft.bytesBase64.length > Math.ceil(SCENE_LIMITS.draftBytes / 3) * 4 || draft.bytesBase64.length % 4 !== 0) {
    throw new Error('Scene 草稿封装无效，原始数据仍由宿主保留。');
  }
  let bytes: Uint8Array;
  try {
    bytes = decodeValidatedBase64Bytes(draft.bytesBase64);
  } catch {
    throw new Error('Scene 草稿封装无效，原始数据仍由宿主保留。');
  }
  if (bytes.length > SCENE_LIMITS.draftBytes) throw new Error('Scene 草稿超过 8 MiB 上限');
  return bytes;
}
