import { SCENE_SKETCH_LIMITS, SceneError, type Vec3 } from './types.js';
const EPS = SCENE_SKETCH_LIMITS.tolerance;
function failure(code: string, message: string): never { throw new SceneError(code, message); }
export const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const subtract3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export type Edge = { count: number; direction: number };
export function addEdge(edges: Map<string, Edge>, a: number, b: number): void {
  const key = `${Math.min(a, b)}:${Math.max(a, b)}`, edge = edges.get(key) ?? { count: 0, direction: 0 };
  edge.count++; edge.direction += a < b ? 1 : -1; edges.set(key, edge);
}
export function point3(positions: number[], index: number): Vec3 { return [positions[index * 3]!, positions[index * 3 + 1]!, positions[index * 3 + 2]!]; }
export function meshMetrics(positions: number[], indices: number[], capIndices: number, reference?: number[]): { volume: number; area: number } {
  const origin = point3(positions, 0); let volume = 0, area = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const a = point3(positions, indices[i]!), b = point3(positions, indices[i + 1]!), c = point3(positions, indices[i + 2]!);
    const normal = cross3(subtract3(b, a), subtract3(c, a)), length = Math.hypot(...normal);
    if (!Number.isFinite(length) || length <= EPS * EPS) failure('geometry_precision', 'Derived mesh contains an unrepresentable or degenerate face');
    if (reference) {
      const ra = point3(reference, indices[i]!), rb = point3(reference, indices[i + 1]!), rc = point3(reference, indices[i + 2]!);
      if (dot3(normal, cross3(subtract3(rb, ra), subtract3(rc, ra))) <= 0) failure('geometry_precision', 'Float32 rendering reverses a derived face');
    }
    volume += dot3(subtract3(a, origin), cross3(subtract3(b, origin), subtract3(c, origin))) / 6;
    if (i < capIndices) area += length / 2;
  }
  if (!Number.isFinite(volume) || volume <= 0) failure('invalid_tessellation', 'Derived mesh has no positive signed volume');
  return { volume, area };
}
