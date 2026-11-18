import { decode, encode, rfc8949EncodeOptions, Tokenizer, Type, type DecodeOptions } from "cborg";

/** Limits bound the plain-data codec independently of the Scene domain schema. */
const MAX_DEPTH = 100;
const MAX_VALUES = 1_000_000;
export const SCENE_SNAPSHOT_MEDIA_TYPE = "application/vnd.canvas.scene+cbor;version=1";
export const SCENE_SNAPSHOT_FORMAT = "canvas-scene-snapshot";

function wellFormed(value: string): boolean {
  for (const character of value) {
    const point = character.codePointAt(0)!;
    if (point >= 0xd800 && point <= 0xdfff) return false;
  }
  return true;
}

function plainValue(value: unknown, ancestors: Set<object>, depth: number, count: { value: number }): unknown {
  if (++count.value > MAX_VALUES || depth > MAX_DEPTH) throw new TypeError("Scene value exceeds codec complexity limits");
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Number.isInteger(value) && !Number.isSafeInteger(value)) throw new TypeError("Scene value must contain finite, safely represented numbers");
    return value;
  }
  if (typeof value === "string") {
    if (!wellFormed(value)) throw new TypeError("Scene strings must contain well-formed Unicode");
    return value;
  }
  if (typeof value !== "object") throw new TypeError("Scene value must be plain JSON data");
  if (ancestors.has(value)) throw new TypeError("Scene value cannot contain a cycle");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      if (value.length > 100_000) throw new TypeError("Scene array exceeds codec limit");
      if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== value.length + 1) {
        throw new TypeError("Scene arrays must be dense JSON arrays without extra fields");
      }
      const result: unknown[] = [];
      for (let index = 0; index < value.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
        if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
          throw new TypeError("Scene arrays cannot contain holes, accessors or hidden properties");
        }
        result.push(plainValue(descriptor.value, ancestors, depth + 1, count));
      }
      return result;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Scene value must contain plain objects");
    const entries = Object.entries(Object.getOwnPropertyDescriptors(value));
    if (entries.length > 100_000 || Object.getOwnPropertySymbols(value).length) throw new TypeError("Scene object exceeds codec limits or contains symbols");
    return Object.fromEntries(entries.map(([key, descriptor]) => {
      if (!descriptor.enumerable || !("value" in descriptor)) throw new TypeError("Scene value cannot contain accessors or hidden properties");
      if (!wellFormed(key)) throw new TypeError("Scene object keys must contain well-formed Unicode");
      return [key, plainValue(descriptor.value, ancestors, depth + 1, count)];
    }));
  } finally {
    ancestors.delete(value);
  }
}

/** Canonical CBOR preserves the upstream byte-budget behavior for Unicode names. */
export function encodeSceneValue(value: unknown): Uint8Array {
  return Uint8Array.from(encode(plainValue(value, new Set(), 0, { value: 0 }), rfc8949EncodeOptions));
}

function decodedValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new TypeError("Scene encoding exceeds codec depth limit");
  if (value instanceof Map) {
    const entries = [...value.entries()];
    if (entries.some(([key]) => typeof key !== "string")) throw new TypeError("Scene map keys must be strings");
    return Object.fromEntries(entries.map(([key, child]) => [key, decodedValue(child, depth + 1)]));
  }
  if (Array.isArray(value)) return value.map(child => decodedValue(child, depth + 1));
  return value;
}

/** Inspect container counts before the decoder allocates their arrays or maps. */
function inspectEncoding(bytes: Uint8Array, options: DecodeOptions): void {
  const tokenizer = new Tokenizer(bytes, options);
  const pending = [1];
  let values = 0;
  while (!tokenizer.done()) {
    while (pending.at(-1) === 0) pending.pop();
    if (!pending.length || ++values > MAX_VALUES) throw new TypeError("Scene encoding contains trailing data or too many values");
    pending[pending.length - 1] = pending[pending.length - 1]! - 1;
    const token = tokenizer.next();
    if (Type.equals(token.type, Type.tag) || Type.equals(token.type, Type.bytes)) throw new TypeError("Scene encoding cannot contain binary values or UniDocs tags");
    if (Type.equals(token.type, Type.array) || Type.equals(token.type, Type.map)) {
      const length: unknown = token.value;
      if (typeof length !== "number" || !Number.isSafeInteger(length) || length < 0 || length > 100_000) throw new TypeError("Scene encoding exceeds container limits");
      pending.push(length * (Type.equals(token.type, Type.map) ? 2 : 1));
      if (pending.length > MAX_DEPTH + 1) throw new TypeError("Scene encoding exceeds codec depth limit");
    }
  }
  if (pending.some(remaining => remaining !== 0)) throw new TypeError("Scene encoding is incomplete");
}

export function decodeSceneValue(bytes: Uint8Array, maxBytes: number): unknown {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxBytes) throw new TypeError("Scene encoding exceeds byte limit");
  const options: DecodeOptions = {
    allowBigInt: false, allowIndefinite: false, allowInfinity: false, allowNaN: false,
    allowUndefined: false, rejectDuplicateMapKeys: true, strict: true, useMaps: true,
  };
  inspectEncoding(bytes, options);
  const value = decodedValue(decode(bytes, options));
  const canonical = encodeSceneValue(value);
  if (canonical.length !== bytes.length || canonical.some((byte, index) => byte !== bytes[index])) throw new TypeError("Scene snapshot must use canonical CBOR");
  return value;
}
