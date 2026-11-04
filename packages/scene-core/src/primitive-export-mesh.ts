import { boxMesh } from './interference-mesh.js';
import { GEOMETRY_SEGMENTS, type Geometry } from './types.js';

export interface ExportMeshData { positions: number[]; indices: number[]; normals?: number[] }

/** Canonical polygon boundaries: shared exact seams/poles, never epsilon welding. */
export function primitiveExportMesh(shape: Exclude<Geometry, { type: 'plane' }>): ExportMeshData {
  if (shape.type === 'box') return boxMesh({ min: [-shape.width / 2, -shape.height / 2, -shape.depth / 2], max: [shape.width / 2, shape.height / 2, shape.depth / 2] });
  const positions: number[] = [], indices: number[] = [], normals: number[] = [];
  const vertex = (x: number, y: number, z: number, nx: number, ny: number, nz: number): number => { const index = positions.length / 3; positions.push(x, y, z); normals.push(nx, ny, nz); return index; };
  if (shape.type === 'sphere') {
    const width = GEOMETRY_SEGMENTS.sphereWidth, height = GEOMETRY_SEGMENTS.sphereHeight, r = shape.radius;
    const top = vertex(0, r, 0, 0, 1, 0);
    for (let row = 1; row < height; row++) for (let column = 0; column < width; column++) {
      const theta = row * Math.PI / height, phi = column * 2 * Math.PI / width;
      const x = -Math.cos(phi) * Math.sin(theta), y = Math.cos(theta), z = Math.sin(phi) * Math.sin(theta);
      vertex(r * x, r * y, r * z, x, y, z);
    }
    const bottom = vertex(0, -r, 0, 0, -1, 0), ring = (row: number, column: number): number => 1 + row * width + column % width;
    for (let column = 0; column < width; column++) {
      indices.push(top, ring(0, column), ring(0, column + 1));
      for (let row = 0; row < height - 2; row++) indices.push(ring(row, column + 1), ring(row, column), ring(row + 1, column + 1), ring(row, column), ring(row + 1, column), ring(row + 1, column + 1));
      indices.push(ring(height - 2, column + 1), ring(height - 2, column), bottom);
    }
  } else {
    const count = GEOMETRY_SEGMENTS.cylinderRadial, half = shape.height / 2, slope = (shape.radiusBottom - shape.radiusTop) / shape.height, normalLength = Math.hypot(1, slope);
    for (const [radius, y] of [[shape.radiusTop, half], [shape.radiusBottom, -half]]) for (let column = 0; column < count; column++) {
      const theta = column * 2 * Math.PI / count, sin = Math.sin(theta), cos = Math.cos(theta);
      vertex(radius! * sin, y!, radius! * cos, sin / normalLength, slope / normalLength, cos / normalLength);
    }
    for (let column = 0; column < count; column++) {
      const next = (column + 1) % count;
      if (shape.radiusTop > 0) indices.push(column, count + column, next);
      if (shape.radiusBottom > 0) indices.push(count + column, count + next, next);
    }
    for (const [radius, y, sign, offset] of [[shape.radiusTop, half, 1, 0], [shape.radiusBottom, -half, -1, count]]) {
      if (radius === 0) continue;
      const center = vertex(0, y!, 0, 0, sign!, 0), rim = positions.length / 3;
      for (let column = 0; column < count; column++) { const index = (offset! + column) * 3; vertex(positions[index]!, positions[index + 1]!, positions[index + 2]!, 0, sign!, 0); }
      for (let column = 0; column < count; column++) { const next = (column + 1) % count; if (sign === 1) indices.push(rim + column, rim + next, center); else indices.push(rim + next, rim + column, center); }
    }
  }
  return { positions, indices, normals };
}
