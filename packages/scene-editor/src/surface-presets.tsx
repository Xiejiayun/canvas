import { APPEARANCE_PRESETS, resolveAppearanceMaterial, type MaterialPatch } from '@societas/scene-core';

export const SURFACE_PRESET_IDS = ['ceramic', 'plastic', 'rubber', 'powder-coat', 'steel', 'brass'] as const;
type SurfacePresetId = typeof SURFACE_PRESET_IDS[number];

/** Native material patches deliberately exclude recipe texture fields. */
export function surfacePresetPatch(preset: SurfacePresetId): MaterialPatch {
  const { baseColor, roughness, metalness } = resolveAppearanceMaterial({ preset });
  return { baseColor, roughness, metalness };
}

export function SurfacePresets({ onApply }: { onApply(patch: MaterialPatch): void }) {
  return <div className="surface-presets"><label className="full-field"><span>表面参数预设</span><select aria-label="表面参数预设" value="" onChange={event => {
    const preset = event.target.value as SurfacePresetId;
    if (SURFACE_PRESET_IDS.includes(preset)) onApply(surfacePresetPatch(preset));
  }}><option value="">选择表面参数…</option>{SURFACE_PRESET_IDS.map(id => <option key={id} value={id}>{APPEARANCE_PRESETS[id].name}</option>)}</select></label><p className="muted">应用颜色、粗糙度与金属度，保留原模型贴图。</p></div>;
}
