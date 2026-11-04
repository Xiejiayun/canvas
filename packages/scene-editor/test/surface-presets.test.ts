import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { APPEARANCE_PRESETS, applyOperations, createDeskDocument, validateOperations } from '@societas/scene-core';
import { SURFACE_PRESET_IDS, surfacePresetPatch } from '../src/surface-presets.js';
import { cloneAssetMesh } from '../src/viewport.js';

describe('Surface parameter presets', () => {
  it.each(SURFACE_PRESET_IDS)('%s compiles only scalar fields accepted by the existing material operation', id => {
    const patch = surfacePresetPatch(id), document = createDeskDocument();
    const target = Object.keys(document.scene.nodes).find(key => document.scene.nodes[key]!.kind === 'primitive')!;
    expect(Object.keys(patch).sort()).toEqual(['baseColor', 'metalness', 'roughness']);
    expect(APPEARANCE_PRESETS[id].texture).toBe('none');
    const operations = validateOperations([{ type: 'setMaterial', ids: [target], patch }]);
    const changed = applyOperations(document, operations).document;
    const node = changed.scene.nodes[target];
    if (node?.kind !== 'primitive') throw new Error('Expected a primitive');
    expect(changed.scene.materials[node.materialId]).toMatchObject(patch);
    for (const [key, before] of Object.entries(document.scene.nodes)) if (key !== target) expect(changed.scene.nodes[key]).toEqual(before);
  });

  it('keeps a GLB texture and the other instance material when applying a preset', () => {
    const map = new THREE.Texture(), source = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({ color: '#ffffff', map }));
    const original = source.material.clone(), patch = surfacePresetPatch('brass');
    const edited = cloneAssetMesh(source, patch, new Set()) as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(edited.material.map).toBe(map); expect(edited.material.roughness).toBe(patch.roughness); expect(edited.material.metalness).toBe(1);
    expect(source.material.color).toEqual(original.color); expect(source.material.metalness).toBe(original.metalness);
    edited.material.dispose(); original.dispose(); source.material.dispose(); source.geometry.dispose(); map.dispose();
  });
});
