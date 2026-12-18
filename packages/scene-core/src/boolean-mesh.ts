import { SceneError, type Vec3 } from './types.js';

/** Native convex BSP fragments in millimetres. Derived only, never persisted. */
export type BooleanPolygons = Vec3[][];
export type BooleanCharge = (kind: 'work' | 'nodes' | 'fragments' | 'vertices' | 'slots', amount: number) => void;
export interface BooleanTriangulation {
  positions: number[]; indices: number[];
  /** Existing vertices are never moved; these bound the added edge/face points. */
  edgeDeviation: number; planeDeviation: number;
}
const fail = (message: string): never => { throw new SceneError('boolean_precision', message); };

function lowerBoundFloat64(sorted: Float64Array, target: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid]! < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

const hashCoordScratchF64 = new Float64Array(3);
const hashCoordScratchI32 = new Int32Array(hashCoordScratchF64.buffer);

function hashCoords(x: number, y: number, z: number): number {
  hashCoordScratchF64[0] = x;
  hashCoordScratchF64[1] = y;
  hashCoordScratchF64[2] = z;
  let h = 2166136261;
  h = Math.imul(h ^ hashCoordScratchI32[0]!, 16777619);
  h = Math.imul(h ^ hashCoordScratchI32[1]!, 16777619);
  h = Math.imul(h ^ hashCoordScratchI32[2]!, 16777619);
  h = Math.imul(h ^ hashCoordScratchI32[3]!, 16777619);
  h = Math.imul(h ^ hashCoordScratchI32[4]!, 16777619);
  h = Math.imul(h ^ hashCoordScratchI32[5]!, 16777619);
  return h >>> 0;
}

/**
 * Conform T-junctions by reusing existing exact coordinates, then triangulate
 * each subdivided face about its unsnapped interior mean. Intact triangles stay
 * triangles. No weld, retessellation,
 * projection, grid snapping or display triangle is fed back to the BSP.
 */
export function triangulateBooleanPolygons(polygons: BooleanPolygons, charge: BooleanCharge): BooleanTriangulation {
  if (!polygons.length) throw new SceneError('boolean_empty', 'Boolean result is empty');
  charge('work', polygons.length); charge('slots', polygons.length);
  const vertices: Vec3[] = [];
  const faces = new Array<number[]>(polygons.length);

  let hashCap = 256;
  while (hashCap < polygons.length * 2 && hashCap < (1 << 20)) hashCap <<= 1;
  let hashMask = hashCap - 1;
  let hashTable = new Int32Array(hashCap).fill(-1);

  let coordinate = 1, edgeDeviation = 0, planeDeviation = 0;
  let sceneMinX = Infinity, sceneMaxX = -Infinity;
  let sceneMinY = Infinity, sceneMaxY = -Infinity;
  let sceneMinZ = Infinity, sceneMaxZ = -Infinity;

  for (let pIdx = 0; pIdx < polygons.length; pIdx++) {
    const polygon = polygons[pIdx]!;
    const polyLen = polygon.length;
    if (polyLen < 3 || polyLen > 512) fail('Boolean face vertex count is unsupported');
    charge('work', polyLen); charge('slots', polyLen);
    const face = new Array<number>(polyLen);
    for (let vIdx = 0; vIdx < polyLen; vIdx++) {
      const point = polygon[vIdx]!;
      charge('work', 1);
      const px0 = point[0]!, py0 = point[1]!, pz0 = point[2]!;
      const ax = Math.abs(px0), ay = Math.abs(py0), az = Math.abs(pz0);
      if (!Number.isFinite(px0) || !Number.isFinite(py0) || !Number.isFinite(pz0) || ax > 1e6 || ay > 1e6 || az > 1e6) {
        fail('Boolean coordinates must be finite and within ±1,000,000 mm');
      }
      if (ax > coordinate) coordinate = ax;
      if (ay > coordinate) coordinate = ay;
      if (az > coordinate) coordinate = az;
      // Canonicalize -0 to +0 to match string template `${point[0]},${point[1]},${point[2]}`
      const kx = px0 === 0 ? 0 : px0;
      const ky = py0 === 0 ? 0 : py0;
      const kz = pz0 === 0 ? 0 : pz0;

      let slot = hashCoords(kx, ky, kz) & hashMask;
      let index = -1;
      while (true) {
        const candidate = hashTable[slot]!;
        if (candidate === -1) break;
        const cv = vertices[candidate]!;
        if (cv[0] === kx && cv[1] === ky && cv[2] === kz) {
          index = candidate;
          break;
        }
        slot = (slot + 1) & hashMask;
      }

      if (index === -1) {
        charge('vertices', 1); charge('slots', 5);
        index = vertices.length;
        vertices.push(point);
        hashTable[slot] = index;
        if (kx < sceneMinX) sceneMinX = kx;
        if (kx > sceneMaxX) sceneMaxX = kx;
        if (ky < sceneMinY) sceneMinY = ky;
        if (ky > sceneMaxY) sceneMaxY = ky;
        if (kz < sceneMinZ) sceneMinZ = kz;
        if (kz > sceneMaxZ) sceneMaxZ = kz;
        if (vertices.length * 2 >= hashCap) {
          hashCap <<= 1;
          hashMask = hashCap - 1;
          hashTable = new Int32Array(hashCap).fill(-1);
          for (let vi = 0; vi < vertices.length; vi++) {
            const vp = vertices[vi]!;
            const vx = vp[0] === 0 ? 0 : vp[0];
            const vy = vp[1] === 0 ? 0 : vp[1];
            const vz = vp[2] === 0 ? 0 : vp[2];
            let s = hashCoords(vx, vy, vz) & hashMask;
            while (hashTable[s] !== -1) s = (s + 1) & hashMask;
            hashTable[s] = vi;
          }
        }
      }
      face[vIdx] = index;
    }
    faces[pIdx] = face;
  }

  const tolerance = 128 * Number.EPSILON * coordinate;
  const vertexCount = vertices.length;
  charge('slots', vertexCount * 3);
  const positions = new Array<number>(vertexCount * 3);
  const indices: number[] = [];
  const vxArr = new Float64Array(vertexCount);
  const vyArr = new Float64Array(vertexCount);
  const vzArr = new Float64Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) {
    charge('work', 1);
    const point = vertices[i]!;
    const base = i * 3;
    const x = point[0], y = point[1], z = point[2];
    positions[base] = x;
    positions[base + 1] = y;
    positions[base + 2] = z;
    vxArr[i] = x;
    vyArr[i] = y;
    vzArr[i] = z;
  }

  // 3D spatial voxel grid (32x32x32 = 32,768 buckets) for O(1) expected T-junction
  // edge-AABB queries, with sorted-X binary-search fallback for long scene-spanning edges.
  // Preserves exact budget accounting (`charge('work', vertexCount)` per edge).
  const GRID_BITS = 5;
  const GRID_DIM = 1 << GRID_BITS;
  const GRID_MAX = GRID_DIM - 1;
  const useGrid = vertexCount >= 64;
  let gridHead: Int32Array | undefined;
  let gridNext: Int32Array | undefined;
  let invCellX = 0, invCellY = 0, invCellZ = 0;

  let orderByX: Int32Array | undefined;
  let sortedX: Float64Array | undefined;
  let sortedY: Float64Array | undefined;
  let sortedZ: Float64Array | undefined;

  const ensureSortedSweep = () => {
    if (orderByX !== undefined) return;
    orderByX = new Int32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) orderByX[i] = i;
    orderByX.sort((a, b) => vxArr[a]! - vxArr[b]!);
    sortedX = new Float64Array(vertexCount);
    sortedY = new Float64Array(vertexCount);
    sortedZ = new Float64Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) {
      const idx = orderByX[i]!;
      sortedX[i] = vxArr[idx]!;
      sortedY[i] = vyArr[idx]!;
      sortedZ[i] = vzArr[idx]!;
    }
  };

  if (useGrid) {
    const minSpan = Math.max(tolerance * 16, 1e-6);
    invCellX = GRID_DIM / Math.max(minSpan, (sceneMaxX - sceneMinX) + tolerance * 4);
    invCellY = GRID_DIM / Math.max(minSpan, (sceneMaxY - sceneMinY) + tolerance * 4);
    invCellZ = GRID_DIM / Math.max(minSpan, (sceneMaxZ - sceneMinZ) + tolerance * 4);
    gridHead = new Int32Array(GRID_DIM * GRID_DIM * GRID_DIM).fill(-1);
    gridNext = new Int32Array(vertexCount);
    for (let i = 0; i < vertexCount; i++) {
      let cx = ((vxArr[i]! - sceneMinX) * invCellX) | 0;
      let cy = ((vyArr[i]! - sceneMinY) * invCellY) | 0;
      let cz = ((vzArr[i]! - sceneMinZ) * invCellZ) | 0;
      if (cx < 0) cx = 0; else if (cx > GRID_MAX) cx = GRID_MAX;
      if (cy < 0) cy = 0; else if (cy > GRID_MAX) cy = GRID_MAX;
      if (cz < 0) cz = 0; else if (cz > GRID_MAX) cz = GRID_MAX;
      const bucket = (cx << (GRID_BITS * 2)) | (cy << GRID_BITS) | cz;
      gridNext[i] = gridHead[bucket]!;
      gridHead[bucket] = i;
    }
  } else {
    ensureSortedSweep();
  }

  let candIndices = new Int32Array(64);
  let candTs = new Float64Array(64);
  let boundaryBuf = new Int32Array(64);

  const pushCandidate = (count: number, idx: number, t: number): number => {
    if (count === candIndices.length) {
      const nextIdx = new Int32Array(count * 2);
      nextIdx.set(candIndices);
      candIndices = nextIdx;
      const nextTs = new Float64Array(count * 2);
      nextTs.set(candTs);
      candTs = nextTs;
    }
    candIndices[count] = idx;
    candTs[count] = t;
    return count + 1;
  };

  const tolSq = tolerance * tolerance;

  for (let fIdx = 0; fIdx < faces.length; fIdx++) {
    const face = faces[fIdx]!;
    const faceLen = face.length;
    charge('work', 1); charge('slots', 12);
    const ancIdx = face[0]!;
    const ancX = vxArr[ancIdx]!, ancY = vyArr[ancIdx]!, ancZ = vzArr[ancIdx]!;
    let sumX = 0, sumY = 0, sumZ = 0;
    let meanX = ancX, meanY = ancY, meanZ = ancZ;
    // Area normal about a local anchor remains stable for translated operands.
    for (let i = 0; i < faceLen; i++) {
      charge('work', 1); charge('slots', 9);
      const ia = face[i]!, ib = face[i + 1 === faceLen ? 0 : i + 1]!;
      const ax = vxArr[ia]! - ancX, ay = vyArr[ia]! - ancY, az = vzArr[ia]! - ancZ;
      const bx = vxArr[ib]! - ancX, by = vyArr[ib]! - ancY, bz = vzArr[ib]! - ancZ;
      sumX += ay * bz - az * by;
      sumY += az * bx - ax * bz;
      sumZ += ax * by - ay * bx;
      meanX += ax / faceLen;
      meanY += ay / faceLen;
      meanZ += az / faceLen;
    }
    const magnitude = Math.hypot(sumX, sumY, sumZ);
    if (!Number.isFinite(magnitude) || magnitude <= tolSq) fail('Boolean contains a degenerate face');
    charge('slots', 3);
    const nx = sumX / magnitude, ny = sumY / magnitude, nz = sumZ / magnitude;

    for (let i = 0; i < faceLen; i++) {
      charge('work', 1); charge('slots', 6);
      const ia = face[i]!, ib = face[i + 1 === faceLen ? 0 : i + 1]!;
      const vax = vxArr[ia]!, vay = vyArr[ia]!, vaz = vzArr[ia]!;
      const ex = vxArr[ib]! - vax, ey = vyArr[ib]! - vay, ez = vzArr[ib]! - vaz;
      const edgeLength = Math.hypot(ex, ey, ez);
      if (edgeLength <= 1e-5) fail('Boolean contains a short or duplicate face edge');
      const negTolEdge = -tolerance * edgeLength;
      for (let j = 0; j < faceLen; j++) {
        charge('work', 1); charge('slots', 9);
        const ij = face[j]!;
        const vpx = vxArr[ij]!, vpy = vyArr[ij]!, vpz = vzArr[ij]!;
        const ox = vpx - vax, oy = vpy - vay, oz = vpz - vaz;
        const residual = Math.abs(nx * (vpx - ancX) + ny * (vpy - ancY) + nz * (vpz - ancZ));
        const crossDot = (ey * oz - ez * oy) * nx + (ez * ox - ex * oz) * ny + (ex * oy - ey * ox) * nz;
        if (residual > tolerance || crossDot < negTolEdge) fail('Boolean raw face is nonplanar or nonconvex');
        if (residual > planeDeviation) planeDeviation = residual;
      }
    }
    charge('slots', 3);
    const meanResidual = Math.abs(nx * (meanX - ancX) + ny * (meanY - ancY) + nz * (meanZ - ancZ));
    if (meanResidual > tolerance) fail('Boolean interior fan point leaves the source face plane');
    if (meanResidual > planeDeviation) planeDeviation = meanResidual;

    let boundaryLen = 0;
    for (let i = 0; i < faceLen; i++) {
      charge('work', 1); charge('slots', 6);
      const first = face[i]!, last = face[i + 1 === faceLen ? 0 : i + 1]!;
      const ax = vxArr[first]!, ay = vyArr[first]!, az = vzArr[first]!;
      const bx = vxArr[last]!, by = vyArr[last]!, bz = vzArr[last]!;
      const ex = bx - ax, ey = by - ay, ez = bz - az;
      const squaredLength = ex * ex + ey * ey + ez * ez;
      const edgeLen = Math.sqrt(squaredLength);
      charge('slots', 4);
      // Pay the bounded scan work upfront to preserve exact budget exhaustion behavior.
      charge('work', vertexCount);

      candIndices[0] = first; candTs[0] = 0;
      candIndices[1] = last; candTs[1] = 1;
      let candCount = 2;

      const minX = (ax < bx ? ax : bx) - tolerance;
      const maxX = (ax > bx ? ax : bx) + tolerance;
      const minY = (ay < by ? ay : by) - tolerance;
      const maxY = (ay > by ? ay : by) + tolerance;
      const minZ = (az < bz ? az : bz) - tolerance;
      const maxZ = (az > bz ? az : bz) + tolerance;

      let handledByGrid = false;
      if (useGrid && gridHead !== undefined && gridNext !== undefined) {
        let x0 = Math.floor((minX - sceneMinX) * invCellX);
        let x1 = Math.floor((maxX - sceneMinX) * invCellX);
        let y0 = Math.floor((minY - sceneMinY) * invCellY);
        let y1 = Math.floor((maxY - sceneMinY) * invCellY);
        let z0 = Math.floor((minZ - sceneMinZ) * invCellZ);
        let z1 = Math.floor((maxZ - sceneMinZ) * invCellZ);
        if (x0 < 0) x0 = 0; else if (x0 > GRID_MAX) x0 = GRID_MAX;
        if (x1 < 0) x1 = 0; else if (x1 > GRID_MAX) x1 = GRID_MAX;
        if (y0 < 0) y0 = 0; else if (y0 > GRID_MAX) y0 = GRID_MAX;
        if (y1 < 0) y1 = 0; else if (y1 > GRID_MAX) y1 = GRID_MAX;
        if (z0 < 0) z0 = 0; else if (z0 > GRID_MAX) z0 = GRID_MAX;
        if (z1 < 0) z1 = 0; else if (z1 > GRID_MAX) z1 = GRID_MAX;

        if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) <= 27) {
          handledByGrid = true;
          for (let cx = x0; cx <= x1; cx++) {
            const xBase = cx << (GRID_BITS * 2);
            for (let cy = y0; cy <= y1; cy++) {
              const xyBase = xBase | (cy << GRID_BITS);
              for (let cz = z0; cz <= z1; cz++) {
                let v = gridHead[xyBase | cz]!;
                while (v !== -1) {
                  if (v !== first && v !== last) {
                    const vx = vxArr[v]!;
                    if (vx >= minX && vx <= maxX) {
                      const vy = vyArr[v]!;
                      if (vy >= minY && vy <= maxY) {
                        const vz = vzArr[v]!;
                        if (vz >= minZ && vz <= maxZ) {
                          charge('slots', 6);
                          const ox = vx - ax, oy = vy - ay, oz = vz - az;
                          const t = (ox * ex + oy * ey + oz * ez) / squaredLength;
                          if (t > 0 && t < 1) {
                            const crx = ey * oz - ez * oy, cry = ez * ox - ex * oz, crz = ex * oy - ey * ox;
                            const residual = Math.hypot(crx, cry, crz) / edgeLen;
                            if (residual <= tolerance) {
                              charge('slots', 3);
                              const planeResidual = Math.abs(nx * (vx - ancX) + ny * (vy - ancY) + nz * (vz - ancZ));
                              if (planeResidual > tolerance) fail('A Boolean shared edge subdivision is off its face plane');
                              if (residual > edgeDeviation) edgeDeviation = residual;
                              if (planeResidual > planeDeviation) planeDeviation = planeResidual;
                              charge('slots', 3);
                              candCount = pushCandidate(candCount, v, t);
                            }
                          }
                        }
                      }
                    }
                  }
                  v = gridNext[v]!;
                }
              }
            }
          }
        }
      }

      if (!handledByGrid) {
        ensureSortedSweep();
        const sX = sortedX!, sY = sortedY!, sZ = sortedZ!, ordX = orderByX!;
        const startSlot = lowerBoundFloat64(sX, minX);
        for (let s = startSlot; s < vertexCount; s++) {
          const vx = sX[s]!;
          if (vx > maxX) break;
          const vy = sY[s]!;
          if (vy < minY || vy > maxY) continue;
          const vz = sZ[s]!;
          if (vz < minZ || vz > maxZ) continue;
          const index = ordX[s]!;
          if (index === first || index === last) continue;
          charge('slots', 6);
          const ox = vx - ax, oy = vy - ay, oz = vz - az;
          const t = (ox * ex + oy * ey + oz * ez) / squaredLength;
          if (t <= 0 || t >= 1) continue;
          const crx = ey * oz - ez * oy, cry = ez * ox - ex * oz, crz = ex * oy - ey * ox;
          const residual = Math.hypot(crx, cry, crz) / edgeLen;
          if (residual > tolerance) continue;
          charge('slots', 3);
          const planeResidual = Math.abs(nx * (vx - ancX) + ny * (vy - ancY) + nz * (vz - ancZ));
          if (planeResidual > tolerance) fail('A Boolean shared edge subdivision is off its face plane');
          if (residual > edgeDeviation) edgeDeviation = residual;
          if (planeResidual > planeDeviation) planeDeviation = planeResidual;
          charge('slots', 3);
          candCount = pushCandidate(candCount, index, t);
        }
      }

      // Bounded insertion sort; comparisons and array growth are explicitly paid.
      for (let at = 1; at < candCount; at++) {
        charge('work', 1);
        const valIdx = candIndices[at]!;
        const valT = candTs[at]!;
        let previous = at - 1;
        while (previous >= 0) {
          charge('work', 1);
          const itemIdx = candIndices[previous]!;
          const itemT = candTs[previous]!;
          if (itemT < valT || (itemT === valT && itemIdx < valIdx)) break;
          candIndices[previous + 1] = itemIdx;
          candTs[previous + 1] = itemT;
          previous--;
        }
        candIndices[previous + 1] = valIdx;
        candTs[previous + 1] = valT;
      }

      for (let part = 0; part < candCount - 1; part++) {
        charge('work', 1); charge('slots', 9);
        const pIdx = candIndices[part]!, qIdx = candIndices[part + 1]!;
        const pT = candTs[part]!, qT = candTs[part + 1]!;
        const pax = vxArr[pIdx]!, pay = vyArr[pIdx]!, paz = vzArr[pIdx]!;
        const pbx = vxArr[qIdx]!, pby = vyArr[qIdx]!, pbz = vzArr[qIdx]!;
        if (qT <= pT || Math.hypot(pax - pbx, pay - pby, paz - pbz) <= tolerance) {
          fail('Boolean edge subdivision contains ambiguous coincident vertices');
        }
        const dax = pax - meanX, day = pay - meanY, daz = paz - meanZ;
        const dbx = pbx - meanX, dby = pby - meanY, dbz = pbz - meanZ;
        const fanDot = (day * dbz - daz * dby) * nx + (daz * dbx - dax * dbz) * ny + (dax * dby - day * dbx) * nz;
        if (fanDot <= tolSq) fail('Boolean fan contains a degenerate or reversed triangle');
        charge('slots', 1);
        if (boundaryLen === boundaryBuf.length) {
          const grown = new Int32Array(boundaryLen * 2);
          grown.set(boundaryBuf);
          boundaryBuf = grown;
        }
        boundaryBuf[boundaryLen++] = pIdx;
      }
    }
    // Existing triangles need no new point or threefold subdivision. Retain the
    // complete shared-edge scan above so a triangle with a T-junction still fans.
    if (boundaryLen === 3) {
      charge('slots', 3); indices.push(boundaryBuf[0]!, boundaryBuf[1]!, boundaryBuf[2]!);
    } else {
      charge('vertices', 1); charge('slots', 3);
      const centerIndex = positions.length / 3; positions.push(meanX, meanY, meanZ);
      for (let i = 0; i < boundaryLen; i++) {
        charge('work', 1); charge('slots', 3);
        indices.push(centerIndex, boundaryBuf[i]!, boundaryBuf[i + 1 === boundaryLen ? 0 : i + 1]!);
      }
    }
  }
  return { positions, indices, edgeDeviation, planeDeviation };
}
