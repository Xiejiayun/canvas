import { nodeBounds, type SceneDocument, type Vec3 } from '@societas/scene-core';

/** Local measurement references follow edits without becoming document state. */
export type MeasurementPoint = { kind: 'world'; position: Vec3 } | { kind: 'bounds'; nodeId: string; fraction: Vec3 };

export function resolveMeasurementPoint(document: SceneDocument, point: MeasurementPoint | null): Vec3 | null {
  if (!point) return null;
  if (point.kind === 'world') return point.position.every(Number.isFinite) ? point.position : null;
  const bounds = nodeBounds(document, point.nodeId);
  if (!bounds) return null;
  const position = bounds.min.map((min, axis) => min + (bounds.max[axis]! - min) * point.fraction[axis]!) as Vec3;
  return position.every(Number.isFinite) ? position : null;
}

export function measurePoints(a: Vec3, b: Vec3): { delta: Vec3; distance: number } | null {
  const delta = b.map((value, axis) => value - a[axis]!) as Vec3;
  const distance = Math.hypot(...delta);
  return delta.every(Number.isFinite) && Number.isFinite(distance) ? { delta, distance } : null;
}

export function boundsMeasurement(nodeId: string, axis: 0 | 1 | 2): [MeasurementPoint, MeasurementPoint] {
  const start: Vec3 = [0.5, 0.5, 0.5], end: Vec3 = [0.5, 0.5, 0.5];
  start[axis] = 0; end[axis] = 1;
  return [{ kind: 'bounds', nodeId, fraction: start }, { kind: 'bounds', nodeId, fraction: end }];
}

export const measurementNumber = (value: number): string => String(Number(value.toFixed(6)));
