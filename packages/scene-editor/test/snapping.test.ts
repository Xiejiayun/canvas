import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { createEmptyDocument, identityTransform, type SceneNode } from '@societas/scene-core';
import { DEFAULT_SNAP_SETTINGS, collectSnapTargets, excludedSnapNodes, gridDisplayStep, snapTargetVisible, snapTranslation, type SnapSettings, type SnapTarget } from '../src/snapping.js';

const vector = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const base = (name: string, parentId: string | null = null) => ({ name, parentId, order: 0, visible: true, locked: false, transform: identityTransform() });
const box = (name: string, parentId: string | null = null): SceneNode => ({ ...base(name, parentId), kind: 'primitive', geometry: { type: 'box', width: 2, height: 2, depth: 2 }, materialId: 'material' });
function camera(): THREE.OrthographicCamera { const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 100); camera.position.set(0, 0, 5); camera.lookAt(0, 0, 0); camera.updateMatrixWorld(true); return camera; }
function snap(raw: THREE.Vector3, start: THREE.Vector3, settings: Partial<SnapSettings>, active = 'XYZ', targets: SnapTarget[] = [], visible: (target: SnapTarget) => boolean = () => true) {
  return snapTranslation(raw, start, { ...DEFAULT_SNAP_SETTINGS, ...settings }, active, camera(), { width: 400, height: 400 }, targets, visible);
}

describe('Primitive AABB snap targets', () => {
  it('excludes the selected subtree, hidden ancestors, lights and groups', () => {
    const document = createEmptyDocument(); document.scene.nodes = {
      selected: { ...base('selected'), kind: 'group' }, child: box('child', 'selected'),
      hidden: { ...base('hidden'), kind: 'group', visible: false }, hiddenChild: box('hidden child', 'hidden'),
      visible: box('visible'), light: { ...base('light'), kind: 'light', light: { type: 'point', color: '#ffffff', intensityCandela: 1, distance: 0 } },
    };
    const before = structuredClone(document), excluded = excludedSnapNodes(document, ['selected']);
    expect([...excluded].sort()).toEqual(['child', 'selected']);
    const points = collectSnapTargets(document, excluded);
    expect(points).toHaveLength(8); expect(new Set(points.map(point => point.nodeId))).toEqual(new Set(['visible']));
    expect(document).toEqual(before);
  });
  it('uses the primitive own bounds, including world transforms, rather than its child subtree', () => {
    const document = createEmptyDocument(), parent = box('parent'), child = box('child', 'parent');
    parent.transform.position = [2, 3, 4]; parent.transform.rotation = new THREE.Quaternion().setFromAxisAngle(vector(0, 0, 1), Math.PI / 4).toArray();
    child.transform.position = [100, 0, 0]; document.scene.nodes = { parent, child };
    const targets = collectSnapTargets(document, new Set()), points = targets.filter(target => target.nodeId === 'parent').map(target => target.position);
    const bounds = new THREE.Box3().setFromPoints(points);
    expect(bounds.min.x).toBeCloseTo(2 - Math.SQRT2); expect(bounds.max.y).toBeCloseTo(3 + Math.SQRT2); expect(bounds.min.z).toBe(3); expect(bounds.max.z).toBe(5);
    expect(points).toHaveLength(8); expect(targets.filter(target => target.nodeId === 'child')).toHaveLength(8);
  });
  it('deduplicates planar corners and explicitly keeps sphere box corners outside the curved surface', () => {
    const document = createEmptyDocument(); document.scene.nodes = {
      plane: { ...base('plane'), kind: 'primitive', geometry: { type: 'plane', width: 2, height: 4 }, materialId: 'material' },
      sphere: { ...base('sphere'), kind: 'primitive', geometry: { type: 'sphere', radius: 2 }, materialId: 'material' },
    };
    const points = collectSnapTargets(document, new Set());
    expect(points.filter(point => point.nodeId === 'plane')).toHaveLength(4);
    expect(points.filter(point => point.nodeId === 'sphere')).toHaveLength(8);
    for (const point of points.filter(point => point.nodeId === 'sphere')) expect(point.position.length()).toBeCloseTo(2 * Math.sqrt(3));
  });
});

describe('World translation snapping', () => {
  it('snaps absolute coordinates in 10 mm increments without moving inactive axes', () => {
    const start = vector(0.003, 0.017, -0.023), raw = vector(0.016, 0.017, -0.023), before = raw.clone();
    const result = snap(raw, start, { grid: true }, 'X');
    expect(result.kind).toBe('grid'); expect(result.position.toArray()).toEqual([0.02, 0.017, -0.023]); expect(raw).toEqual(before);
    expect(snap(vector(-0.016, 9, 8), start, { grid: true }, 'X').position.toArray()).toEqual([-0.02, 0.017, -0.023]);
  });
  it.each(['x', 'y', 'z'] as const)('locks world %s while keeping the other coordinates exactly at the baseline', axis => {
    const start = vector(0.003, 0.017, -0.023), raw = vector(0.016, 0.036, 0.046), expected = start.clone(); expected[axis] = raw[axis];
    expect(snap(raw, start, { axis }).position).toEqual(expected);
    expected[axis] = Math.round(raw[axis] / 0.01) * 0.01;
    expect(snap(raw, start, { axis, grid: true }).position).toEqual(expected);
  });
  it('does not snap a zero-motion gesture or an axis forbidden by the lock', () => {
    const start = vector(0.003, 0.017, -0.023);
    expect(snap(start.clone(), start, { grid: true })).toEqual({ position: start, kind: null });
    expect(snap(vector(9, 2, 3), start, { grid: true, axis: 'x' }, 'YZ')).toEqual({ position: start, kind: null });
  });
  it('gives a reachable boundary point priority over the grid within 10 CSS pixels', () => {
    const start = vector(0.013, 0.15, 0.017), target = { nodeId: 'target', position: vector(0.313, 0.15, 0.017) }, visible = vi.fn(() => true);
    const result = snap(vector(0.3, 0.15, 0.017), start, { grid: true, bounds: true }, 'X', [target], visible);
    expect(result.kind).toBe('bounds'); expect(result.position.toArray()).toEqual([0.313, 0.15, 0.017]); expect(visible).toHaveBeenCalledWith(target);
  });
  it('rejects targets beyond the screen threshold, outside the frustum, occluded or unreachable on the active axes', () => {
    const start = vector(0.013, 0.15, 0.017), raw = vector(0.3, 0.15, 0.017);
    for (const point of [vector(0.37, 0.15, 0.017), vector(2, 0.15, 0.017), vector(0.313, 0.15, 6), vector(0.313, 0.16, 0.017), vector(0.313, 0.15, 0.018)]) {
      const visible = vi.fn(() => true), result = snap(raw, start, { grid: true, bounds: true }, 'X', [{ nodeId: 'target', position: point }], visible);
      expect(result.kind).toBe('grid'); expect(result.position.toArray()).toEqual([0.3, 0.15, 0.017]); expect(visible).not.toHaveBeenCalled();
    }
    expect(snap(raw, start, { bounds: true }, 'X', [{ nodeId: 'target', position: vector(0.313, 0.15, 0.017) }], () => false).kind).toBeNull();
  });
  it('chooses the closest visible target and keeps a locked coordinate even within numerical reach tolerance', () => {
    const start = vector(0.013, 0.15, 0.017), raw = vector(0.3, 8, 9);
    const targets = [0.32, 0.305, 0.313].map((x, index) => ({ nodeId: String(index), position: vector(x, 0.15000001, 0.017) }));
    const result = snap(raw, start, { grid: true, bounds: true, axis: 'x' }, 'XYZ', targets, target => target.nodeId !== '1');
    expect(result.kind).toBe('bounds'); expect(result.target?.nodeId).toBe('2'); expect(result.position.toArray()).toEqual([0.313, 0.15, 0.017]);
  });
  it('keeps visible grid lines at exact integer multiples of the selected snapping interval', () => {
    for (const step of [0.001, 0.01, 0.012, 0.5, 0.7, 2]) {
      const displayed = gridDisplayStep(step); expect(displayed).toBeGreaterThanOrEqual(0.5); expect(displayed / step).toBeCloseTo(Math.round(displayed / step));
    }
    expect(gridDisplayStep(0.01)).toBe(0.5);
  });
  it('accepts inclusive UI step limits and rejects values that could overflow or create an unusable grid', () => {
    expect(gridDisplayStep(0.00001)).toBeCloseTo(0.5); expect(gridDisplayStep(10000)).toBe(10000);
    for (const step of [0, -0.01, 0.000009, 1e-320, 10000.001, 1e308, NaN, Infinity, -Infinity]) expect(() => gridDisplayStep(step)).toThrow('网格步长必须在');
  });
});

describe('Boundary target visibility', () => {
  it('uses parallel orthographic rays and ignores selected, own and hidden geometry', () => {
    const root = new THREE.Group(), geometry = new THREE.BoxGeometry(0.2, 0.2, 0.2), material = new THREE.MeshBasicMaterial();
    const target = { nodeId: 'target', position: vector(0.5, 0, 0) }, view = camera();
    const own = new THREE.Mesh(geometry, material); own.userData['nodeId'] = 'target'; own.position.copy(target.position); root.add(own);
    const blocker = new THREE.Mesh(geometry, material); blocker.userData['nodeId'] = 'blocker'; blocker.position.set(0.5, 0, 2); root.add(blocker); root.updateMatrixWorld(true);
    expect(snapTargetVisible(target, root, view, new Set())).toBe(false);
    expect(snapTargetVisible(target, root, view, new Set(['blocker']))).toBe(true);
    blocker.visible = false; expect(snapTargetVisible(target, root, view, new Set())).toBe(true);
    blocker.visible = true; blocker.position.x = 0.25; root.updateMatrixWorld(true);
    expect(snapTargetVisible(target, root, view, new Set())).toBe(true);
    geometry.dispose(); material.dispose();
  });
});
