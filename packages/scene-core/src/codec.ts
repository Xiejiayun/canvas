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

const floatScratchBuf = new ArrayBuffer(9);
const floatScratchView = new DataView(floatScratchBuf, 1);
const floatScratchBytes = new Uint8Array(floatScratchBuf, 0);

function encodeFloat16BitsToScratch(inp: number): void {
  floatScratchView.setFloat32(0, inp, false);
  const valu32 = floatScratchView.getUint32(0, false);
  const exponent = (valu32 & 0x7f800000) >> 23;
  const mantissa = valu32 & 0x7fffff;
  if (exponent === 0xff) {
    floatScratchView.setUint16(0, 0x7c00, false);
  } else if (exponent === 0x00) {
    floatScratchView.setUint16(0, ((valu32 & 0x80000000) >> 16) | (mantissa >> 13), false);
  } else {
    const logicalExponent = exponent - 127;
    if (logicalExponent < -24) {
      floatScratchView.setUint16(0, 0, false);
    } else if (logicalExponent < -14) {
      floatScratchView.setUint16(0, ((valu32 & 0x80000000) >> 16) | (1 << (24 + logicalExponent)), false);
    } else {
      floatScratchView.setUint16(0, ((valu32 & 0x80000000) >> 16) | ((logicalExponent + 15) << 10) | (mantissa >> 13), false);
    }
  }
}

function readFloat16FromScratch(): number {
  const half = (floatScratchBytes[1]! << 8) + floatScratchBytes[2]!;
  if (half === 0x7c00) return Infinity;
  if (half === 0xfc00) return -Infinity;
  if (half === 0x7e00) return NaN;
  const exp = (half >> 10) & 0x1f;
  const mant = half & 0x3ff;
  let val: number;
  if (exp === 0) val = mant * (2 ** -24);
  else if (exp !== 31) val = (mant + 1024) * (2 ** (exp - 25));
  else val = mant === 0 ? Infinity : NaN;
  return (half & 0x8000) ? -val : val;
}

function cborFloatBytes(value: number): number {
  encodeFloat16BitsToScratch(value);
  if (value === readFloat16FromScratch()) return 3;
  floatScratchView.setFloat32(0, value, false);
  if (value === floatScratchView.getFloat32(0, false)) return 5;
  return 9;
}

function measurePlainSceneCbor(value: unknown, ancestors: Set<object>, depth: number, count: { value: number }): number {
  if (++count.value > MAX_VALUES || depth > MAX_DEPTH) throw new TypeError("Scene value exceeds codec complexity limits");
  if (value === null || typeof value === "boolean") return 1;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new TypeError("Scene value must contain finite, safely represented numbers");
    }
    if (Number.isInteger(value)) {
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
    if (Number.isInteger(value)) {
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

const textEncoder = new TextEncoder();

function writeCborHeader(out: Uint8Array, pos: number, majorEncoded: number, value: number): number {
  if (value < 24) {
    out[pos] = majorEncoded | value;
    return pos + 1;
  }
  if (value < 0x100) {
    out[pos] = majorEncoded | 24;
    out[pos + 1] = value;
    return pos + 2;
  }
  if (value < 0x10000) {
    out[pos] = majorEncoded | 25;
    out[pos + 1] = value >>> 8;
    out[pos + 2] = value & 0xff;
    return pos + 3;
  }
  if (value < 0x100000000) {
    out[pos] = majorEncoded | 26;
    out[pos + 1] = (value >>> 24) & 0xff;
    out[pos + 2] = (value >>> 16) & 0xff;
    out[pos + 3] = (value >>> 8) & 0xff;
    out[pos + 4] = value & 0xff;
    return pos + 5;
  }
  const hi = Math.floor(value / 0x100000000);
  const lo = value >>> 0;
  out[pos] = majorEncoded | 27;
  out[pos + 1] = (hi >>> 24) & 0xff;
  out[pos + 2] = (hi >>> 16) & 0xff;
  out[pos + 3] = (hi >>> 8) & 0xff;
  out[pos + 4] = hi & 0xff;
  out[pos + 5] = (lo >>> 24) & 0xff;
  out[pos + 6] = (lo >>> 16) & 0xff;
  out[pos + 7] = (lo >>> 8) & 0xff;
  out[pos + 8] = lo & 0xff;
  return pos + 9;
}

function writeUtf8String(out: Uint8Array, pos: number, str: string, byteLen: number): number {
  pos = writeCborHeader(out, pos, 0x60, byteLen);
  if (byteLen === str.length) {
    for (let i = 0; i < byteLen; i++) {
      out[pos + i] = str.charCodeAt(i);
    }
    return pos + byteLen;
  }
  const { written } = textEncoder.encodeInto(str, out.subarray(pos, pos + byteLen));
  return pos + written;
}

function compareAsciiOrUtf8CanonicalKeys(aKey: string, aByteLen: number, bKey: string, bByteLen: number): number {
  if (aByteLen !== bByteLen) return aByteLen - bByteLen;
  if (aKey === bKey) return 0;
  // Note: UTF-8 preserves code point order, and for strings without unpaired surrogates
  // (already verified by `utf8ByteLength`), UTF-16 code-unit order only differs from UTF-8 byte order
  // when comparing BMP chars in U+E000..U+FFFF against Astral supplementary chars (surrogate pairs U+D800..U+DBFF).
  // Handle full code-point comparison so RFC 8949 UTF-8 bytewise sort is 100% exact on all Unicode!
  let ia = 0, ib = 0;
  const la = aKey.length, lb = bKey.length;
  while (ia < la && ib < lb) {
    const ca = aKey.charCodeAt(ia);
    const cb = bKey.charCodeAt(ib);
    if (ca === cb) {
      ia++;
      ib++;
      continue;
    }
    const cpa = ca >= 0xd800 && ca <= 0xdbff ? 0x10000 + ((ca - 0xd800) << 10) + (aKey.charCodeAt(ia + 1) - 0xdc00) : ca;
    const cpb = cb >= 0xd800 && cb <= 0xdbff ? 0x10000 + ((cb - 0xd800) << 10) + (bKey.charCodeAt(ib + 1) - 0xdc00) : cb;
    return cpa - cpb;
  }
  return (la - ia) - (lb - ib);
}

function writeCanonicalSceneValue(out: Uint8Array, pos: number, value: unknown): number {
  if (value === null) {
    out[pos] = 0xf6;
    return pos + 1;
  }
  if (typeof value === "boolean") {
    out[pos] = value ? 0xf5 : 0xf4;
    return pos + 1;
  }
  if (typeof value === "number") {
    if (Number.isInteger(value)) {
      return value >= 0
        ? writeCborHeader(out, pos, 0x00, value)
        : writeCborHeader(out, pos, 0x20, -1 - value);
    }
    encodeFloat16BitsToScratch(value);
    if (value === readFloat16FromScratch()) {
      out[pos] = 0xf9;
      out[pos + 1] = floatScratchBytes[1]!;
      out[pos + 2] = floatScratchBytes[2]!;
      return pos + 3;
    }
    floatScratchView.setFloat32(0, value, false);
    if (value === floatScratchView.getFloat32(0, false)) {
      out[pos] = 0xfa;
      out[pos + 1] = floatScratchBytes[1]!;
      out[pos + 2] = floatScratchBytes[2]!;
      out[pos + 3] = floatScratchBytes[3]!;
      out[pos + 4] = floatScratchBytes[4]!;
      return pos + 5;
    }
    floatScratchView.setFloat64(0, value, false);
    out[pos] = 0xfb;
    for (let i = 1; i <= 8; i++) out[pos + i] = floatScratchBytes[i]!;
    return pos + 9;
  }
  if (typeof value === "string") {
    return writeUtf8String(out, pos, value, utf8ByteLength(value));
  }
  if (Array.isArray(value)) {
    const len = value.length;
    pos = writeCborHeader(out, pos, 0x80, len);
    for (let i = 0; i < len; i++) {
      pos = writeCanonicalSceneValue(out, pos, value[i]);
    }
    return pos;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj);
  const keyCount = keys.length;
  pos = writeCborHeader(out, pos, 0xa0, keyCount);
  if (keyCount === 0) return pos;
  if (keyCount === 1) {
    const k = keys[0]!;
    pos = writeUtf8String(out, pos, k, utf8ByteLength(k));
    return writeCanonicalSceneValue(out, pos, obj[k]);
  }
  const keyEntries = new Array<{ key: string; byteLen: number }>(keyCount);
  for (let i = 0; i < keyCount; i++) {
    const k = keys[i]!;
    keyEntries[i] = { key: k, byteLen: utf8ByteLength(k) };
  }
  keyEntries.sort((a, b) => compareAsciiOrUtf8CanonicalKeys(a.key, a.byteLen, b.key, b.byteLen));
  for (let i = 0; i < keyCount; i++) {
    const entry = keyEntries[i]!;
    pos = writeUtf8String(out, pos, entry.key, entry.byteLen);
    pos = writeCanonicalSceneValue(out, pos, obj[entry.key]);
  }
  return pos;
}

/** Canonical CBOR preserves the upstream byte-budget behavior for Unicode names. */
export function encodeSceneValue(value: unknown): Uint8Array {
  const totalBytes = measurePlainSceneCbor(value, new Set(), 0, { value: 0 });
  const out = new Uint8Array(totalBytes);
  const written = writeCanonicalSceneValue(out, 0, value);
  if (written !== totalBytes) {
    throw new Error(`Internal canonical CBOR length mismatch: expected ${totalBytes}, wrote ${written}`);
  }
  return out;
}

const fatalUtf8Decoder = new TextDecoder("utf-8", { fatal: true });

function decodeCanonicalUtf8(bytes: Uint8Array, start: number, byteLen: number, errMsg: string): string {
  if (byteLen === 0) return "";
  if (byteLen <= 48) {
    let ascii = "";
    let isAscii = true;
    for (let i = 0; i < byteLen; i++) {
      const b = bytes[start + i]!;
      if (b >= 0x80) {
        isAscii = false;
        break;
      }
      ascii += String.fromCharCode(b);
    }
    if (isAscii) return ascii;
  }
  try {
    return fatalUtf8Decoder.decode(bytes.subarray(start, start + byteLen));
  } catch {
    throw new TypeError(errMsg);
  }
}

function verifyCanonicalFloatEncoding(bytes: Uint8Array, tokenStart: number, encodedLength: number, numValue: number): void {
  const initialByte = bytes[tokenStart]!;
  // Simple values: false (0xf4), true (0xf5), null (0xf6)
  if (initialByte === 0xf4 || initialByte === 0xf5 || initialByte === 0xf6) return;
  if (!Number.isFinite(numValue)) {
    throw new TypeError("Scene snapshot must use canonical CBOR");
  }
  // In RFC 8949 + JS numbers: any integer value (including -0.0 because JS Number.isInteger(-0) === true)
  // encodes as CBOR integer (major 0), NEVER as CBOR float!
  if (Number.isInteger(numValue)) {
    throw new TypeError("Scene snapshot must use canonical CBOR");
  }
  const expectedBytes = cborFloatBytes(numValue);
  if (encodedLength !== expectedBytes) {
    throw new TypeError("Scene snapshot must use canonical CBOR");
  }
}

function verifyCanonicalByteOrdering(bytes: Uint8Array, prevStart: number, prevEnd: number, curStart: number, curEnd: number): void {
  const prevLen = prevEnd - prevStart;
  const curLen = curEnd - curStart;
  const minLen = prevLen < curLen ? prevLen : curLen;
  for (let i = 0; i < minLen; i++) {
    const a = bytes[prevStart + i]!;
    const b = bytes[curStart + i]!;
    if (a < b) return;
    if (a > b) throw new TypeError("Scene snapshot must use canonical CBOR");
  }
  if (prevLen < curLen) return;
  if (prevLen === curLen) throw new Error("Duplicate CBOR map key");
  throw new TypeError("Scene snapshot must use canonical CBOR");
}

function decodeCanonicalItem(
  bytes: Uint8Array,
  len: number,
  state: { pos: number; values: number },
  depth: number,
): unknown {
  if (depth > MAX_DEPTH) throw new TypeError("Scene encoding exceeds codec depth limit");
  if (++state.values > MAX_VALUES) throw new TypeError("Scene encoding contains trailing data or too many values");
  const pos = state.pos;
  if (pos >= len) throw new TypeError("Scene encoding is incomplete");

  const initial = bytes[pos]!;
  const major = initial >>> 5;
  const info = initial & 0x1f;

  // Indefinite-length items (info === 31) are non-canonical / forbidden
  if (info === 31) throw new TypeError("Scene snapshot must use canonical CBOR");

  // Major 2 (byte string) or Major 6 (tag)
  if (major === 2 || major === 6) {
    throw new TypeError("Scene encoding cannot contain binary values or UniDocs tags");
  }

  // Major 7: simple values & IEEE 754 floats
  if (major === 7) {
    if (initial === 0xf4) { state.pos = pos + 1; return false; }
    if (initial === 0xf5) { state.pos = pos + 1; return true; }
    if (initial === 0xf6) { state.pos = pos + 1; return null; }
    if (initial === 0xf9) {
      if (pos + 3 > len) throw new TypeError("Scene encoding is incomplete");
      floatScratchBytes[1] = bytes[pos + 1]!;
      floatScratchBytes[2] = bytes[pos + 2]!;
      const val = readFloat16FromScratch();
      state.pos = pos + 3;
      verifyCanonicalFloatEncoding(bytes, pos, 3, val);
      return val;
    }
    if (initial === 0xfa) {
      if (pos + 5 > len) throw new TypeError("Scene encoding is incomplete");
      floatScratchBytes[1] = bytes[pos + 1]!;
      floatScratchBytes[2] = bytes[pos + 2]!;
      floatScratchBytes[3] = bytes[pos + 3]!;
      floatScratchBytes[4] = bytes[pos + 4]!;
      const val = floatScratchView.getFloat32(0, false);
      state.pos = pos + 5;
      verifyCanonicalFloatEncoding(bytes, pos, 5, val);
      return val;
    }
    if (initial === 0xfb) {
      if (pos + 9 > len) throw new TypeError("Scene encoding is incomplete");
      for (let i = 1; i <= 8; i++) floatScratchBytes[i] = bytes[pos + i]!;
      const val = floatScratchView.getFloat64(0, false);
      state.pos = pos + 9;
      verifyCanonicalFloatEncoding(bytes, pos, 9, val);
      return val;
    }
    throw new TypeError("Scene snapshot must use canonical CBOR");
  }

  // Read canonical unsigned argument for major types 0, 1, 3, 4, 5
  let arg: number;
  let bodyPos: number;
  if (info < 24) {
    arg = info;
    bodyPos = pos + 1;
  } else if (info === 24) {
    if (pos + 2 > len) throw new TypeError("Scene encoding is incomplete");
    arg = bytes[pos + 1]!;
    if (arg < 24) throw new TypeError("Scene snapshot must use canonical CBOR");
    bodyPos = pos + 2;
  } else if (info === 25) {
    if (pos + 3 > len) throw new TypeError("Scene encoding is incomplete");
    arg = (bytes[pos + 1]! << 8) | bytes[pos + 2]!;
    if (arg < 0x100) throw new TypeError("Scene snapshot must use canonical CBOR");
    bodyPos = pos + 3;
  } else if (info === 26) {
    if (pos + 5 > len) throw new TypeError("Scene encoding is incomplete");
    arg = ((bytes[pos + 1]! * 0x1000000) + ((bytes[pos + 2]! << 16) | (bytes[pos + 3]! << 8) | bytes[pos + 4]!));
    if (arg < 0x10000) throw new TypeError("Scene snapshot must use canonical CBOR");
    bodyPos = pos + 5;
  } else if (info === 27) {
    if (pos + 9 > len) throw new TypeError("Scene encoding is incomplete");
    const hi = (bytes[pos + 1]! * 0x1000000) + ((bytes[pos + 2]! << 16) | (bytes[pos + 3]! << 8) | bytes[pos + 4]!);
    const lo = (bytes[pos + 5]! * 0x1000000) + ((bytes[pos + 6]! << 16) | (bytes[pos + 7]! << 8) | bytes[pos + 8]!);
    if (hi === 0) throw new TypeError("Scene snapshot must use canonical CBOR");
    if (hi > 0x1fffff) {
      throw new TypeError(major === 4 || major === 5 ? "Scene encoding exceeds container limits" : "Scene value must contain finite, safely represented numbers");
    }
    arg = hi * 0x100000000 + lo;
    bodyPos = pos + 9;
  } else {
    throw new TypeError("Scene snapshot must use canonical CBOR");
  }

  // Major 0: unsigned integer
  if (major === 0) {
    state.pos = bodyPos;
    return arg;
  }

  // Major 1: negative integer (-1 - arg)
  if (major === 1) {
    const val = -1 - arg;
    if (!Number.isSafeInteger(val)) throw new TypeError("Scene value must contain finite, safely represented numbers");
    state.pos = bodyPos;
    return val;
  }

  // Major 3: UTF-8 text string
  if (major === 3) {
    const end = bodyPos + arg;
    if (end > len) throw new TypeError("Scene encoding is incomplete");
    state.pos = end;
    return decodeCanonicalUtf8(bytes, bodyPos, arg, "Scene strings must contain well-formed Unicode");
  }

  // Major 4: Array
  if (major === 4) {
    if (arg > 100_000) throw new TypeError("Scene encoding exceeds container limits");
    if (depth + 1 > MAX_DEPTH && arg > 0) throw new TypeError("Scene encoding exceeds codec depth limit");
    if (arg > len - bodyPos) throw new TypeError("Scene encoding is incomplete");
    state.pos = bodyPos;
    const arr = new Array<unknown>(arg);
    for (let i = 0; i < arg; i++) {
      arr[i] = decodeCanonicalItem(bytes, len, state, depth + 1);
    }
    return arr;
  }

  // Major 5: Map
  if (arg > 100_000) throw new TypeError("Scene encoding exceeds container limits");
  if (depth + 1 > MAX_DEPTH && arg > 0) throw new TypeError("Scene encoding exceeds codec depth limit");
  if (arg * 2 > len - bodyPos) throw new TypeError("Scene encoding is incomplete");
  state.pos = bodyPos;
  const obj: Record<string, unknown> = {};
  let prevKeyStart = -1;
  let prevKeyEnd = -1;

  for (let i = 0; i < arg; i++) {
    if (++state.values > MAX_VALUES) throw new TypeError("Scene encoding contains trailing data or too many values");
    const keyStart = state.pos;
    if (keyStart >= len) throw new TypeError("Scene encoding is incomplete");
    const keyInit = bytes[keyStart]!;
    const keyMajor = keyInit >>> 5;
    const keyInfo = keyInit & 0x1f;
    if (keyInfo === 31) throw new TypeError("Scene snapshot must use canonical CBOR");
    if (keyMajor !== 3) {
      if (keyMajor === 2 || keyMajor === 6) {
        throw new TypeError("Scene encoding cannot contain binary values or UniDocs tags");
      }
      throw new TypeError("Scene map keys must be strings");
    }
    let keyByteLen: number;
    let keyBodyPos: number;
    if (keyInfo < 24) {
      keyByteLen = keyInfo;
      keyBodyPos = keyStart + 1;
    } else if (keyInfo === 24) {
      if (keyStart + 2 > len) throw new TypeError("Scene encoding is incomplete");
      keyByteLen = bytes[keyStart + 1]!;
      if (keyByteLen < 24) throw new TypeError("Scene snapshot must use canonical CBOR");
      keyBodyPos = keyStart + 2;
    } else if (keyInfo === 25) {
      if (keyStart + 3 > len) throw new TypeError("Scene encoding is incomplete");
      keyByteLen = (bytes[keyStart + 1]! << 8) | bytes[keyStart + 2]!;
      if (keyByteLen < 0x100) throw new TypeError("Scene snapshot must use canonical CBOR");
      keyBodyPos = keyStart + 3;
    } else if (keyInfo === 26) {
      if (keyStart + 5 > len) throw new TypeError("Scene encoding is incomplete");
      keyByteLen = (bytes[keyStart + 1]! * 0x1000000) + ((bytes[keyStart + 2]! << 16) | (bytes[keyStart + 3]! << 8) | bytes[keyStart + 4]!);
      if (keyByteLen < 0x10000) throw new TypeError("Scene snapshot must use canonical CBOR");
      keyBodyPos = keyStart + 5;
    } else {
      throw new TypeError("Scene snapshot must use canonical CBOR");
    }
    const keyEnd = keyBodyPos + keyByteLen;
    if (keyEnd > len) throw new TypeError("Scene encoding is incomplete");
    if (prevKeyStart >= 0) {
      verifyCanonicalByteOrdering(bytes, prevKeyStart, prevKeyEnd, keyStart, keyEnd);
    }
    prevKeyStart = keyStart;
    prevKeyEnd = keyEnd;
    const key = decodeCanonicalUtf8(bytes, keyBodyPos, keyByteLen, "Scene object keys must contain well-formed Unicode");
    state.pos = keyEnd;
    const child = decodeCanonicalItem(bytes, len, state, depth + 1);
    if (key === "__proto__") {
      Object.defineProperty(obj, key, { value: child, enumerable: true, configurable: true, writable: true });
    } else {
      obj[key] = child;
    }
  }
  return obj;
}

export function decodeSceneValue(bytes: Uint8Array, maxBytes: number): unknown {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > maxBytes) throw new TypeError("Scene encoding exceeds byte limit");
  const len = bytes.byteLength;
  if (len === 0) throw new TypeError("Scene encoding is incomplete");
  const state = { pos: 0, values: 0 };
  const value = decodeCanonicalItem(bytes, len, state, 0);
  if (state.pos !== len) {
    throw new TypeError("Scene encoding contains trailing data or too many values");
  }
  return value;
}
