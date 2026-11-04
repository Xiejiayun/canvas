import { SCENE_LIMITS } from '@societas/scene-core';
import { unzipSync, zipSync } from 'fflate';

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

/** Host CSP allows bundled scripts but forbids fetch, including same-origin ZIPs. */
export async function readLivingRoomExample(palette: LivingRoomPalette = 'linen'): Promise<Uint8Array> {
  if (!archives) throw new Error('日光客厅需要普通 Scene 类型');
  const decode = (base64: string) => {
    if (base64.length > Math.ceil(SCENE_LIMITS.downloadBytes / 3) * 4) throw new Error('日光客厅样例包超过大小上限');
    return Uint8Array.from(atob(base64), character => character.charCodeAt(0));
  };
  const base = decode((await archives.linen()).default);
  if (palette === 'linen') return base;
  // Palette documents share the same model bytes. Shipping the GLB once keeps
  // the View bundle within the Host's 8 MiB archive budget.
  const files = unzipSync(base);
  files['scene.json'] = decode((await archives[palette]()).default);
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, [bytes, { mtime: new Date('2026-11-04T00:00:00Z') }]])), { level: 6 });
}
