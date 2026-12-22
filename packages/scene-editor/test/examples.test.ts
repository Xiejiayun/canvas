import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { readLivingRoomExample } from '../src/examples.js';
import { importNative, SCENE_LIMITS, type SceneDocument } from '@societas/scene-core';

const hashes = {
  "living-room": "bcf14b265ab582431873c03d53abb159bf4e15affd577c641d61922845e6d2f6",
  "living-room-sage": "ea5634cbdd9575afb20c5a33a05488eaec208319ba7c53429f5b0ff24ca1c211",
  "living-room-clay": "8da3e77da57c124428484b1301c24ca030da3674ecdd9eee9e60395427512fe7"
};

describe('Bundled living-room examples', () => {
  it.each([['linen', 'living-room'], ['sage', 'living-room-sage'], ['clay', 'living-room-clay']] as const)('loads the exact validated %s scene and assets from the shared archive', async (palette, name) => {
    const example = await readLivingRoomExample(palette);
    expect(createHash('sha256').update(example.archive).digest('hex')).toBe('aeaf93a2e7059ab9dccd265a94d3c68954bf38b5d35292de7565ef9d41d5d564');
    const sceneJson = example.sceneJson ?? unzipSync(example.archive)['scene.json']!;
    // Digests are from the three scene.json entries in the pinned upstream ZIPs.
    expect(createHash('sha256').update(sceneJson).digest('hex')).toBe(hashes[name]);
    const imported = await importNative(example), shared = await importNative(example.archive);
    const expected = JSON.parse(new TextDecoder().decode(sceneJson)) as SceneDocument;
    for (const asset of Object.values(expected.scene.assets)) asset.blob = null;
    expect(imported.document).toEqual(expected);
    expect([...imported.assets.keys()]).toEqual([...shared.assets.keys()]);
    for (const [hash, bytes] of imported.assets) expect(Buffer.from(bytes).equals(shared.assets.get(hash)!)).toBe(true);
    expect(imported.document.version).toBe(1);
    expect(Object.keys(imported.document.scene.views)).toHaveLength(3);
    expect(imported.assets.size).toBe(1);
    expect(Object.values(imported.document.scene.assets)[0]!.blob).toBeNull();
  });

  it('reads the same archive and palette without native base64 support or Buffer', async () => {
    const expected = await readLivingRoomExample('sage');
    class LegacyBytes extends Uint8Array {}
    Object.defineProperty(LegacyBytes, 'fromBase64', { value: undefined });
    vi.stubGlobal('Uint8Array', LegacyBytes);
    vi.stubGlobal('Buffer', undefined);
    let result;
    try {
      result = await readLivingRoomExample('sage');
    } finally {
      vi.unstubAllGlobals();
    }
    expect(Buffer.from(result.archive).equals(expected.archive)).toBe(true);
    expect(Buffer.from(result.sceneJson!).equals(expected.sceneJson!)).toBe(true);
  });

  it.each([
    ['linen', '../resources/examples/living-room.js'],
    ['sage', '../resources/examples/living-room-sage.js'],
  ] as const)('offers recovery without showing the failed %s module URL', async (palette, path) => {
    vi.doMock(path, () => { throw new TypeError('Failed to fetch dynamically imported module: https://example.test/chunk.js'); });
    try {
      await expect(readLivingRoomExample(palette)).rejects.toMatchObject({
        message: '无法载入日光客厅。可改用桌面样例。如需重试，请先备份未保存的内容，再联网刷新页面。',
        cause: expect.any(Error),
      });
    } finally {
      vi.doUnmock(path);
    }
  });

  it('keeps archive size errors distinct from download failures', async () => {
    const path = '../resources/examples/living-room.js';
    vi.doMock(path, () => ({ default: 'A'.repeat(Math.ceil(SCENE_LIMITS.downloadBytes / 3) * 4 + 4) }));
    try {
      await expect(readLivingRoomExample()).rejects.toThrow('日光客厅样例包超过大小上限');
    } finally {
      vi.doUnmock(path);
    }
  });
});
