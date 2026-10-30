import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { canonicalNativePng } from '../src/native-png.js';

function chunk(type: string, value: Buffer): Buffer {
  const result = Buffer.alloc(value.length + 12); result.writeUInt32BE(value.length); result.write(type, 4); result.set(value, 8);
  let crc = 0xffffffff;
  for (const byte of result.subarray(4, -4)) { crc ^= byte; for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0); }
  result.writeUInt32BE((crc ^ 0xffffffff) >>> 0, result.length - 4); return result;
}
const header = Buffer.alloc(13); header.writeUInt32BE(1, 0); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
const prefix = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('sRGB', Buffer.from([0])), chunk('IDAT', deflateSync(Buffer.from([0, 255, 128, 64, 255])))]);
const end = chunk('IEND', Buffer.alloc(0)), original = Buffer.concat([prefix, end]);

test('native PNG removes only varying Firefox debug metadata and preserves image/color bytes', () => {
  assert.equal(canonicalNativePng(original), original);
  for (const value of [1, 2]) assert.deepEqual(canonicalNativePng(Buffer.concat([prefix, chunk('deBG', Buffer.alloc(16, value)), end])), original);
});

test('native PNG rejects malformed chunk boundaries instead of returning a partial image', () => {
  assert.throws(() => canonicalNativePng(original.subarray(0, -1)), /truncated|bounds/);
  assert.throws(() => canonicalNativePng(prefix), /end marker is missing/);
  assert.throws(() => canonicalNativePng(Buffer.concat([original, Buffer.from([1])])), /end marker is invalid/);
  const corrupt = Buffer.from(original); corrupt.writeUInt32BE(0xffffffff, 8);
  assert.throws(() => canonicalNativePng(corrupt), /bounds/);
});
