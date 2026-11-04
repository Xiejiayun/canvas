import { describe, expect, it } from 'vitest';
import { APPEARANCE_PRESETS, resolveAppearanceMaterial } from '../../src/appearance.js';

describe('Shared PBR surface defaults', () => {
  it('distinguishes conductive surfaces, dielectric finishes and actual texture requirements', () => {
    expect(resolveAppearanceMaterial({ preset: 'steel' }).metalness).toBe(1);
    expect(resolveAppearanceMaterial({ preset: 'ceramic' }).metalness).toBe(0);
    expect(resolveAppearanceMaterial({ preset: 'rubber' }).roughness).toBeGreaterThan(resolveAppearanceMaterial({ preset: 'ceramic' }).roughness);
    expect(resolveAppearanceMaterial({ preset: 'walnut' })).toMatchObject({ texture: 'wood', textureScale: 0.3 });
    expect(resolveAppearanceMaterial({ preset: 'linen' })).toMatchObject({ texture: 'weave', textureScale: 0.08 });
  });

  it('keeps explicit colours and scalar edits without mutating shared defaults', () => {
    const before = JSON.stringify(APPEARANCE_PRESETS);
    expect(resolveAppearanceMaterial({ preset: 'plastic', baseColor: '#2A475D', roughness: 0, metalness: 0.2 })).toMatchObject({ baseColor: '#2A475D', roughness: 0, metalness: 0.2 });
    expect(JSON.stringify(APPEARANCE_PRESETS)).toBe(before);
  });

  it.each([null, [], { preset: 'constructor' }, { preset: '__proto__' }, { preset: 'unknown' }, { preset: 'steel', url: 'https://example.com/image.png' }, { preset: 'steel', roughness: null }, { preset: 'steel', baseColor: null }, { preset: 'steel', roughness: NaN }, { preset: 'steel', roughness: -0.1 }, { preset: 'steel', metalness: 2 }, { preset: 'steel', baseColor: 'white' }])('rejects unsupported or unbounded input %j', input => {
    expect(() => resolveAppearanceMaterial(input)).toThrow();
  });
});
