import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { compileProfileSolid, previewSketchExtrusion } from '@societas/scene-core';
import { axisPlane, drawingGuide, drawingTrace, footprint, planePoint, solidPreview, surfacePlane, workplaneGrid, worldPoint } from '../src/solid-drawing.js';

describe('workplane drawing', () => {
  it.each([
    ['xz', [2, 0, -3], [0, 1, 0]], ['xy', [2, 3, 0], [0, 0, 1]], ['yz', [0, 3, -2], [1, 0, 0]],
  ] as const)('orients sketch axes and positive extrusion height on %s', (axis, expected, normal) => {
    const frame = axisPlane(axis), rotation = new THREE.Quaternion(...frame.rotation);
    expect(new THREE.Vector3(...worldPoint(frame, [2, 3])).distanceTo(new THREE.Vector3(...expected))).toBeLessThan(1e-9);
    const reverse = new THREE.Vector3(...worldPoint(frame, [2, 3], -0.25));
    expect(reverse.addScaledVector(new THREE.Vector3(...normal), 0.25).distanceTo(new THREE.Vector3(...expected))).toBeLessThan(1e-9);
    expect(new THREE.Vector3(0, 1, 0).applyQuaternion(rotation).distanceTo(new THREE.Vector3(...normal))).toBeLessThan(1e-9);
    const grid = workplaneGrid(frame, 0.1);
    expect(grid.quaternion.angleTo(rotation)).toBeLessThan(1e-7); grid.dispose();
  });

  it('projects and snaps relative to the picked point on a tilted surface', () => {
    const normal = new THREE.Vector3(-1, 2, 3).normalize();
    const frame = surfacePlane(new THREE.Vector3(1.16, -3.77, 2.43), normal);
    const position = new THREE.Vector3(...worldPoint(frame, [-1.13, 2.04]));
    const ray = new THREE.Ray(position.addScaledVector(normal, 2), normal.clone().negate());
    expect(planePoint(ray, frame, null)).toEqual([expect.closeTo(-1.13, 9), expect.closeTo(2.04, 9)]);
    expect(planePoint(ray, frame, 0.1)).toEqual([-1.1, 2]);
    expect(planePoint(new THREE.Ray(ray.origin, normal), frame, null)).toBeNull();
    expect(planePoint(new THREE.Ray(position, new THREE.Vector3(1, 0, 0)), axisPlane('xz'), null)).toBeNull();
    expect(() => surfacePlane(position, new THREE.Vector3())).toThrow();
  });

  it('uses opposite corners or a center and rim, reusing the same trace buffer as the pointer moves', () => {
    expect(footprint([4, 1], [1, 5], false)).toEqual({ width: 3, depth: 4, center: [2.5, 3], radius: 5 });
    expect(footprint([4, 1], [1, 5], true).center).toEqual([4, 1]);
    const trace = drawingTrace(axisPlane('xz'), [4, 1], 'rectangle');
    const attribute = trace.line.geometry.getAttribute('position');
    trace.update([1, 5]); expect(trace.line.visible).toBe(true);
    expect([...attribute.array].slice(0, 15)).toEqual([4, 0, -1, 1, 0, -1, 1, 0, -5, 4, 0, -5, 4, 0, -1]);
    trace.update([2, 6]); expect(trace.line.geometry.getAttribute('position')).toBe(attribute);
    trace.update(null); expect(trace.line.visible).toBe(false); trace.dispose();
  });

  it('previews an open bore, and releases guide and preview resources exactly once', () => {
    const { sketch } = compileProfileSolid({ name: 'Ring', height: 1, profile: { type: 'ring', radius: 1, boreRadius: 0.5 } }, 0);
    const preview = solidPreview(previewSketchExtrusion(sketch, 1), '#225588');
    const guide = drawingGuide(axisPlane('xz'), [[0, 1], [1, 0], [1, 1]], true);
    const ray = new THREE.Raycaster(new THREE.Vector3(0, 2, 0), new THREE.Vector3(0, -1, 0));
    expect(ray.intersectObject(preview.body, false)).toHaveLength(0);
    ray.ray.origin.x = 0.7; expect(ray.intersectObject(preview.body, false).length).toBeGreaterThan(0);
    const disposals = new Map<THREE.BufferGeometry | THREE.Material, ReturnType<typeof vi.fn>>();
    for (const root of [guide.group, preview.body]) root.traverse(object => {
      if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points) {
        for (const resource of [object.geometry, object.material]) {
          if (disposals.has(resource)) continue;
          const disposed = vi.fn(); resource.addEventListener('dispose', disposed); disposals.set(resource, disposed);
        }
      }
    });
    preview.dispose(); guide.dispose(); expect(disposals.size).toBe(7);
    for (const disposed of disposals.values()) expect(disposed).toHaveBeenCalledTimes(1);
  });
});
