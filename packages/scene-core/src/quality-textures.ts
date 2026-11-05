import { zlibSync } from 'fflate';

export type SurfaceTexture = 'wood' | 'weave' | 'leather';
export interface QualityTextureSet { baseColor: Uint8Array; normal: Uint8Array; roughness: Uint8Array }
const SIZE = 256, TAU = Math.PI * 2;
const crcTable = Array.from({ length: 256 }, (_, n) => { for (let i = 0; i < 8; i++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n >>> 0; });
function crc32(bytes: Uint8Array): number { let value = 0xffffffff; for (const byte of bytes) value = crcTable[(value ^ byte) & 255]! ^ value >>> 8; return (value ^ 0xffffffff) >>> 0; }
function join(chunks: Uint8Array[]): Uint8Array { const result = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0)); let offset = 0; for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.length; } return result; }
function chunk(name: string, bytes: Uint8Array): Uint8Array {
  const result = new Uint8Array(bytes.length + 12), view = new DataView(result.buffer);
  view.setUint32(0, bytes.length); result.set(new TextEncoder().encode(name), 4); result.set(bytes, 8); view.setUint32(bytes.length + 8, crc32(result.subarray(4, bytes.length + 8))); return result;
}
function png(pixels: Uint8Array): Uint8Array {
  const header = new Uint8Array(13), view = new DataView(header.buffer); view.setUint32(0, SIZE); view.setUint32(4, SIZE); header[8] = 8; header[9] = 6;
  const rows = new Uint8Array((SIZE * 4 + 1) * SIZE);
  // Sub filtering substantially reduces deterministic grain/normal texture size.
  for (let y = 0; y < SIZE; y++) {
    const start = y * (SIZE * 4 + 1); rows[start] = 1;
    for (let x = 0; x < SIZE * 4; x++) rows[start + x + 1] = (pixels[y * SIZE * 4 + x]! - (x >= 4 ? pixels[y * SIZE * 4 + x - 4]! : 0)) & 255;
  }
  return join([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlibSync(rows, { level: 6 })), chunk('IEND', new Uint8Array())]);
}
function noise(x: number, y: number): number {
  let value = Math.imul((x + SIZE) % SIZE + 137, 374761393) ^ Math.imul((y + SIZE) % SIZE + 97, 668265263);
  value = Math.imul(value ^ value >>> 13, 1274126177); return ((value ^ value >>> 16) >>> 0) / 4294967296;
}
// Periodic, anisotropic value noise keeps grain continuous across repeats without
// concentrating the surface into one evenly spaced, corrugated stripe pattern.
function valueNoise(u: number, v: number, columns: number, rows: number): number {
  const x = u * columns, y = v * rows, ix = Math.floor(x), iy = Math.floor(y);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const fx = smooth(x - ix), fy = smooth(y - iy);
  const sample = (a: number, b: number) => noise((a % columns + columns) % columns, (b % rows + rows) % rows);
  const a = sample(ix, iy) * (1 - fx) + sample(ix + 1, iy) * fx;
  const b = sample(ix, iy + 1) * (1 - fx) + sample(ix + 1, iy + 1) * fx;
  return a * (1 - fy) + b * fy;
}
function height(kind: SurfaceTexture, x: number, y: number): number {
  const u = (x + SIZE) % SIZE / SIZE, v = (y + SIZE) % SIZE / SIZE;
  if (kind === 'wood') {
    const across = u + (valueNoise(u, v, 4, 4) - 0.5) * 0.035;
    return 0.5 + (valueNoise(across, v, 16, 2) - 0.5) * 0.12
      + (valueNoise(across, v, 64, 4) - 0.5) * 0.4
      + (valueNoise(across, v, 128, 8) - 0.5) * 0.12;
  }
  if (kind === 'weave') {
    // Alternate crossing threads and interstices. Albedo contrast must survive
    // mip filtering; normal-map detail alone disappears in fitted product views.
    const warp = Math.sin(Math.PI * (u * 16 % 1)), weft = Math.sin(Math.PI * (v * 16 % 1));
    const over = (Math.floor(u * 16) + Math.floor(v * 16)) % 2;
    return 0.12 + Math.max(over ? warp : weft, (over ? weft : warp) * 0.55) * 0.83 + (noise(x, y) - 0.5) * 0.025;
  }
  // Repeating irregular pores, with no baked directional light or object-specific artwork.
  const low = Math.sin(TAU * (19 * u + 0.3 * Math.sin(TAU * 7 * v))) * Math.sin(TAU * (21 * v + 0.2 * Math.sin(TAU * 5 * u)));
  return 0.5 + low * 0.15 + (noise(x, y) - 0.5) * 0.1;
}
const byte = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));

/** Small repeatable maps modulate the authored PBR color; no image service or network input. */
export function qualityTextures(kind: SurfaceTexture): QualityTextureSet {
  const color = new Uint8Array(SIZE * SIZE * 4), normal = new Uint8Array(color.length), roughness = new Uint8Array(color.length);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const offset = (y * SIZE + x) * 4, surface = height(kind, x, y), value = byte(kind === 'weave' ? 80 + surface * 175 : kind === 'wood' ? 233 + (surface - 0.5) * 140 : 244 + (surface - 0.5) * 36);
    color[offset] = color[offset + 1] = color[offset + 2] = value; color[offset + 3] = 255;
    // Finished wood has subtle relief; its visible grain primarily comes from
    // albedo, rather than broad normal-map ripples in the reflected highlights.
    const strength = kind === 'weave' ? 0.75 : kind === 'leather' ? 0.7 : 0.08;
    const dx = (height(kind, x + 1, y) - height(kind, x - 1, y)) * strength, dy = (height(kind, x, y + 1) - height(kind, x, y - 1)) * strength, magnitude = Math.hypot(dx, dy, 1);
    normal[offset] = byte(128 - dx / magnitude * 127); normal[offset + 1] = byte(128 - dy / magnitude * 127); normal[offset + 2] = byte(128 + 1 / magnitude * 127); normal[offset + 3] = 255;
    // glTF multiplies G roughness by the authored factor; B=255 retains metalness.
    roughness[offset] = 255; roughness[offset + 1] = byte(240 + 30 * (surface - 0.5)); roughness[offset + 2] = 255; roughness[offset + 3] = 255;
  }
  return { baseColor: png(color), normal: png(normal), roughness: png(roughness) };
}
