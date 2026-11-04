import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readLivingRoomExample } from '../src/examples.js';
import { importNative } from '@societas/scene-core';

const hashes = {
  "living-room": "aeaf93a2e7059ab9dccd265a94d3c68954bf38b5d35292de7565ef9d41d5d564",
  "living-room-sage": "ab5acba6ade8ee2eee8c7d7f88bdf0298eef9df808c199c124d326fd04769f37",
  "living-room-clay": "b9fb38d29d20647795ee72d7f580c584927e39f6bc4b9bd52da3f4e11de217cd"
};

describe('Bundled living-room examples', () => {
  it.each([['linen', 'living-room'], ['sage', 'living-room-sage'], ['clay', 'living-room-clay']] as const)('loads the exact validated %s archive without fetch', async (palette, name) => {
    const bytes = await readLivingRoomExample(palette);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(hashes[name]);
    const imported = await importNative(bytes);
    expect(imported.document.version).toBe(1);
    expect(Object.keys(imported.document.scene.views)).toHaveLength(3);
    expect(imported.assets.size).toBe(1);
    expect(Object.values(imported.document.scene.assets)[0]!.blob).toBeNull();
  });
});
