import { decode, encode, rfc8949EncodeOptions, Tokenizer, Type, type DecodeOptions } from "cborg";

/** Limits bound the plain-data codec independently of the Scene domain schema. */
const MAX_DEPTH = 100;
const MAX_VALUES = 1_000_000;
export const SCENE_SNAPSHOT_MEDIA_TYPE = "application/vnd.societas.scene+cbor;version=1";
export const SCENE_SNAPSHOT_FORMAT = "canvas-scene-snapshot";

function wellFormed(value: string): boolean {
  const len = value.length;
  for (let i = 0; i < len; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdfff) {
      if (code <= 0xdbff && i + 1 < len) {
        const next = value.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { i++; continue; }
      }
      return false;
    }
  }
  return true;
}

export function clonePlainSceneValue(value: unknown): unknown {
  return plainValue(value, new Set(), 0, { value: 0 });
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
      const len = value.length;
      if (len > 100_000) throw new TypeError("Scene array exceeds codec limit");
      if (Object.getPrototypeOf(value) !== Array.prototype || Reflect.ownKeys(value).length !== len + 1) {
        throw new TypeError("Scene arrays must be dense JSON arrays without extra fields");
      }
      const result = new Array<unknown>(len);
      for (let index = 0; index < len; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, index);
        if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
          throw new TypeError("Scene arrays cannot contain holes, accessors or hidden properties");
        }
        result[index] = plainValue(descriptor.value, ancestors, depth + 1, count);
      }
      return result;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Scene value must contain plain objects");
    if (Object.getOwnPropertySymbols(value).length) throw new TypeError("Scene object exceeds codec limits or contains symbols");
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > 100_000) throw new TypeError("Scene object exceeds codec limits or contains symbols");
    const result: Record<string, unknown> = {};
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("Scene value cannot contain accessors or hidden properties");
      }
      if (!wellFormed(key)) throw new TypeError("Scene object keys must contain well-formed Unicode");
      result[key] = plainValue(descriptor.value, ancestors, depth + 1, count);
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function cborUintHeaderBytes(value: number): number {
  if (value < 24) return 1;
  if (value < 0x100) return 2;
  if (value < 0x10000) return 3;
  if (value < 0x100000000) return 5;
  return 9;
}

function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        throw new TypeError("Scene strings must contain well-formed Unicode");
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      throw new TypeError("Scene strings must contain well-formed Unicode");
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

const f32View = new Float32Array(1);
const f64View = new Float64Array(1);
const u32View = new Uint32Array(f32View.buffer);

function cborFloatBytes(value: number): number {
  // RFC 8949 Section 4.2.1 preferred serialization: shortest IEEE 754 float (16/32/64-bit)
  // that preserves exact value.
  // Check float16 first (only 3 bytes: 0xf9 + 2 bytes)
  if (value === 0) return 3; // +0.0 and -0.0 encode as float16
  f32View[0] = value;
  if (f32View[0] === value) {
    // Check if float32 is exact as float16
    const bits = u32View[0]!;
    const exp = ((bits >>> 23) & 0xff) - 127;
    const mant = bits & 0x7fffff;
    if (exp >= -14 && exp <= 15 && (mant & 0x1fff) === 0) return 3;
    if (exp < -14 && exp >= -24) {
      const shift = -14 - exp;
      const mask = (1 << (13 + shift)) - 1;
      if ((mant & mask) === 0) return 3;
    }
    return 5; // float32
  }
  f64View[0] = value;
  void f64View[0];
  return 9; // float64
}

function measurePlainSceneCbor(value: unknown, ancestors: Set<object>, depth: number, count: { value: number }): number {
  if (++count.value > MAX_VALUES || depth > MAX_DEPTH) throw new TypeError("Scene value exceeds codec complexity limits");
  if (value === null || typeof value === "boolean") return 1;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new TypeError("Scene value must contain finite, safely represented numbers");
    }
    if (Number.isInteger(value) && !Object.is(value, -0)) {
      return cborUintHeaderBytes(value >= 0 ? value : -1 - value);
    }
    return cborFloatBytes(value);
  }
  if (typeof value === "string") {
    const byteLen = utf8ByteLength(value);
    return cborUintHeaderBytes(byteLen) + byteLen;
  }
  if (typeof value !== "object") throw new TypeError("Scene value must be plain JSON data");
  if (ancestors.has(value)) throw new TypeError("Scene value cannot contain a cycle");
  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      const len = value.length;
      if (len > 100_000) throw new TypeError("Scene array exceeds codec limit");
      if (Object.getPrototypeOf(value) !== Array.prototype) {
        throw new TypeError("Scene arrays must be dense JSON arrays without extra fields");
      }
      const ownNames = Object.getOwnPropertyNames(value);
      if (ownNames.length !== len + 1 || Object.getOwnPropertySymbols(value).length !== 0) {
        throw new TypeError("Scene arrays must be dense JSON arrays without extra fields");
      }
      let total = cborUintHeaderBytes(len);
      for (let index = 0; index < len; index++) {
        const desc = Object.getOwnPropertyDescriptor(value, index);
        if (desc === undefined || !desc.enumerable || !("value" in desc)) {
          throw new TypeError("Scene arrays cannot contain holes, accessors or hidden properties");
        }
        total += measurePlainSceneCbor(desc.value, ancestors, depth + 1, count);
      }
      return total;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Scene value must contain plain objects");
    if (Object.getOwnPropertySymbols(value).length) throw new TypeError("Scene object exceeds codec limits or contains symbols");
    const keys = Object.getOwnPropertyNames(value);
    if (keys.length > 100_000) throw new TypeError("Scene object exceeds codec limits or contains symbols");
    let total = cborUintHeaderBytes(keys.length);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor === undefined || !descriptor.enumerable || !("value" in descriptor)) {
        throw new TypeError("Scene value cannot contain accessors or hidden properties");
      }
      const keyBytes = utf8ByteLength(key);
      total += cborUintHeaderBytes(keyBytes) + keyBytes;
      total += measurePlainSceneCbor(descriptor.value, ancestors, depth + 1, count);
    }
    return total;
  } finally {
    ancestors.delete(value);
  }
}

/** Fast byte-length measurement for already-schema-validated plain scene data (skips redundant getter/descriptor reflection on hot paths while keeping exact numeric/Unicode safety checks). */
function measureValidatedSceneCbor(value: unknown): number {
  if (value === null || typeof value === "boolean") return 1;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new TypeError("Scene value must contain finite, safely represented numbers");
    }
    if (Number.isInteger(value) && !Object.is(value, -0)) {
      return cborUintHeaderBytes(value >= 0 ? value : -1 - value);
    }
    return cborFloatBytes(value);
  }
  if (typeof value === "string") {
    const byteLen = utf8ByteLength(value);
    return cborUintHeaderBytes(byteLen) + byteLen;
  }
  if (Array.isArray(value)) {
    const len = value.length;
    let total = cborUintHeaderBytes(len);
    for (let i = 0; i < len; i++) total += measureValidatedSceneCbor(value[i]);
    return total;
  }
  const obj = value as Record<string, unknown>;
  let keyCount = 0;
  let total = 0;
  for (const key in obj) {
    if (!Object.hasOwn(obj, key)) continue;
    keyCount++;
    const keyBytes = utf8ByteLength(key);
    total += cborUintHeaderBytes(keyBytes) + keyBytes + measureValidatedSceneCbor(obj[key]);
  }
  return total + cborUintHeaderBytes(keyCount);
}

/** Computes exact canonical RFC 8949 CBOR byte length without allocating an encoded buffer. */
export function encodedSceneByteLength(value: unknown, alreadyValidated = false): number {
  if (alreadyValidated) return measureValidatedSceneCbor(value);
  return measurePlainSceneCbor(value, new Set(), 0, { value: 0 });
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
