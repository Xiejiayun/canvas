import { SCENE_LIMITS, type NativeArchiveSource } from '@societas/scene-core';
import { decodeValidatedBase64Bytes } from './draft-envelope.js';

export const LIVING_ROOM_PALETTES = { linen: '亚麻与胡桃木', sage: '鼠尾草绿', clay: '温暖赤陶' } as const;
export type LivingRoomPalette = keyof typeof LIVING_ROOM_PALETTES;
declare const __SCENE_PROFILE__: string;
// Other document profiles do not expose this v1 template. Drop its lazy chunks
// from those bundles as well, instead of shipping unused model bytes ten times.
const archives = typeof __SCENE_PROFILE__ === 'undefined' || __SCENE_PROFILE__ === 'legacy' ? {
  linen: () => import('../resources/examples/living-room.js'),
  sage: () => import('../resources/examples/living-room-sage.js'),
  clay: () => import('../resources/examples/living-room-clay.js'),
} : null;

async function readExampleBytes(load: () => Promise<{ default: string }>): Promise<Uint8Array> {
  const { default: base64 } = await load().catch((cause: unknown) => {
    throw new Error('无法载入日光客厅。可改用桌面样例。如需重试，请先备份未保存的内容，再联网刷新页面。', { cause });
  });
  if (base64.length > Math.ceil(SCENE_LIMITS.downloadBytes / 3) * 4) throw new Error('日光客厅样例包超过大小上限');
  return decodeValidatedBase64Bytes(base64);
}

/** Host CSP allows bundled scripts but forbids fetch, including same-origin ZIPs. */
export async function readLivingRoomExample(palette: LivingRoomPalette = 'linen'): Promise<NativeArchiveSource> {
  if (!archives) throw new Error('日光客厅需要普通 Scene 类型');
  const archive = await readExampleBytes(archives.linen);
  if (palette === 'linen') return { archive };
  // Palette documents share the same model bytes. Shipping the GLB once keeps
  // the View bundle within the Host's 8 MiB archive budget.
  return { archive, sceneJson: await readExampleBytes(archives[palette]) };
}
