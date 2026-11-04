import { SceneError, type Material } from './types.js';

export type AppearanceTexture = 'none' | 'wood' | 'weave' | 'leather';
export interface AppearancePreset {
  readonly name: string;
  readonly baseColor: string;
  readonly roughness: number;
  readonly metalness: number;
  readonly texture: AppearanceTexture;
  /** Metres represented by one texture repeat in a generated asset's UVs. */
  readonly textureScale: number;
}

/** Shared creation defaults. These are authored values, not renderer name heuristics. */
export const APPEARANCE_PRESETS = Object.freeze({
  ceramic: Object.freeze({ name: '细釉陶瓷', baseColor: '#e9e5db', roughness: 0.24, metalness: 0, texture: 'none', textureScale: 1 }),
  plastic: Object.freeze({ name: '哑光塑料', baseColor: '#ece8e0', roughness: 0.46, metalness: 0, texture: 'none', textureScale: 1 }),
  rubber: Object.freeze({ name: '软质橡胶', baseColor: '#25282b', roughness: 0.85, metalness: 0, texture: 'none', textureScale: 1 }),
  'powder-coat': Object.freeze({ name: '粉末涂层', baseColor: '#476b75', roughness: 0.52, metalness: 0, texture: 'none', textureScale: 1 }),
  steel: Object.freeze({ name: '缎面钢', baseColor: '#bac1c6', roughness: 0.28, metalness: 1, texture: 'none', textureScale: 1 }),
  brass: Object.freeze({ name: '黄铜', baseColor: '#b89953', roughness: 0.3, metalness: 1, texture: 'none', textureScale: 1 }),
  walnut: Object.freeze({ name: '胡桃木', baseColor: '#6f4630', roughness: 0.42, metalness: 0, texture: 'wood', textureScale: 0.3 }),
  oak: Object.freeze({ name: '浅橡木', baseColor: '#a88558', roughness: 0.45, metalness: 0, texture: 'wood', textureScale: 0.3 }),
  linen: Object.freeze({ name: '亚麻织物', baseColor: '#cfc5b2', roughness: 0.92, metalness: 0, texture: 'weave', textureScale: 0.08 }),
  leather: Object.freeze({ name: '皮革', baseColor: '#6a4637', roughness: 0.62, metalness: 0, texture: 'leather', textureScale: 0.12 }),
} satisfies Record<string, AppearancePreset>);

export type AppearancePresetId = keyof typeof APPEARANCE_PRESETS;
export interface AppearanceMaterialInput {
  preset: AppearancePresetId;
  baseColor?: string;
  roughness?: number;
  metalness?: number;
}
export type ResolvedAppearanceMaterial = Material & Pick<AppearancePreset, 'texture' | 'textureScale'>;

/** Resolve finite, bounded inputs before any geometry or texture allocation. */
export function resolveAppearanceMaterial(input: unknown): ResolvedAppearanceMaterial {
  const invalid = (message: string): never => { throw new SceneError('invalid_appearance', message); };
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Surface material must be an object');
  const value = input as Record<string, unknown>;
  for (const key of Object.keys(value)) if (!['preset', 'baseColor', 'roughness', 'metalness'].includes(key)) invalid(`Unknown surface field: ${key}`);
  if (typeof value.preset !== 'string' || !Object.hasOwn(APPEARANCE_PRESETS, value.preset)) invalid('Unknown surface preset');
  const preset = APPEARANCE_PRESETS[value.preset as AppearancePresetId];
  const baseColor = value.baseColor === undefined ? preset.baseColor : value.baseColor;
  if (typeof baseColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(baseColor)) invalid('Surface baseColor must be a six-digit hex colour');
  const scalar = (name: 'roughness' | 'metalness'): number => {
    const number = value[name] === undefined ? preset[name] : value[name];
    if (typeof number !== 'number' || !Number.isFinite(number) || number < 0 || number > 1) invalid(`Surface ${name} must be from 0 to 1`);
    return number as number;
  };
  // Texture descriptors belong to generated GLB assets, never to Material in a
  // persisted Scene snapshot. Scalar-only callers must select the known fields.
  return { name: preset.name, type: 'standard', baseColor: baseColor as string, roughness: scalar('roughness'), metalness: scalar('metalness'), texture: preset.texture, textureScale: preset.textureScale };
}
