import { describe, expect, it } from 'vitest';
import { evaluateSceneGeometry, evaluateSketch, validateDocument, type Sketch, type SketchPoint, type SketchPrimitive } from '@societas/scene-core';
import { circlePoint, polygonCurves, TAU, validateContours, type Curve, type Point2 } from '../../src/sketch-curves.js';
import { length, rectangle, sid, sketchFixture } from './sketch-fixtures.js';

const radii = [1e-3, 0.01, 1, 100, 1000, 3000];
const slopes = [2e-5, 1e-4, 0.001, 0.1];
function circular(type: 'circle' | 'arc', center: Point2, radius: number, angle = 0, sweep = TAU): Curve {
  return { type, center, radius, angle, sweep, start: circlePoint(center, radius, angle), end: circlePoint(center, radius, type === 'circle' ? angle : angle + sweep) };
}
function notch(kind: 'line' | 'arc', radius: number, slope: number, alpha: number, gap = 0, origin: Point2 = [0, 0]): Curve[][] {
  const rotate = ([x, y]: Point2): Point2 => [x * Math.cos(alpha) - y * Math.sin(alpha) + origin[0], x * Math.sin(alpha) + y * Math.cos(alpha) + origin[1]];
  let outer: Curve[];
  if (kind === 'line') {
    outer = polygonCurves([[0, radius + gap], [2 * radius, radius + gap + 2 * radius * slope], [2 * radius, -2 * radius], [-2 * radius, -2 * radius], [-2 * radius, radius + gap + 2 * radius * slope]].map(point => rotate(point as Point2)));
  } else {
    const beta = Math.atan(slope), phi = Math.PI / 3;
    const right = circular('arc', rotate([-radius * Math.sin(beta), radius + gap + radius * Math.cos(beta)]), radius, beta - Math.PI / 2 + alpha, phi);
    const left = circular('arc', rotate([radius * Math.sin(beta), radius + gap + radius * Math.cos(beta)]), radius, -Math.PI / 2 - beta - phi + alpha, phi);
    const bottomRight = rotate([2 * radius, -2 * radius]), bottomLeft = rotate([-2 * radius, -2 * radius]);
    outer = [right, { type: 'line', start: right.end, end: bottomRight }, { type: 'line', start: bottomRight, end: bottomLeft }, { type: 'line', start: bottomLeft, end: left.start }, left];
  }
  return [outer, [circular('circle', origin, radius)]];
}
function source(loops: Curve[][]): Sketch {
  const sketch = rectangle(false), position = (point: Point2): SketchPoint => [length(point[0], 'm'), length(point[1], 'm')];
  sketch.primitives = {}; let nextId = 1;
  const contours = loops.map(loop => loop.map(curve => {
    const id = sid(nextId++);
    const primitive: SketchPrimitive = curve.type === 'line' ? { type: 'line', start: position(curve.start), end: position(curve.end) }
      : curve.type === 'circle' ? { type: 'circle', center: position(curve.center), radius: length(curve.radius, 'm') }
        : { type: 'arc', center: position(curve.center), radius: length(curve.radius, 'm'), startAngle: curve.angle, sweepAngle: curve.sweep };
    sketch.primitives[id] = primitive; return id;
  }));
  sketch.outer = contours[0]!; sketch.holes = contours.slice(1); return sketch;
}
function rejection(loops: Curve[][]): string | undefined {
  try { validateContours(loops); return undefined; } catch (error) { return (error as { code: string }).code; }
}

describe('Continuous contact at finite curve endpoints', () => {
  it.each(['line', 'arc'] as const)('rejects large rotated %s notch contact through all public evaluators', kind => {
    const sketch = source(notch(kind, 1000, 2e-5, (kind === 'line' ? 3 : 9) * Math.PI / 256));
    const document = sketchFixture(sketch);
    for (const evaluate of [() => evaluateSketch(sketch), () => evaluateSceneGeometry(document), () => validateDocument(document)]) {
      expect(evaluate).toThrowError(expect.objectContaining({ code: 'invalid_contour' }));
    }
  });
  it.each(['line', 'arc'] as const)('rejects %s contact over six scales and 64 rotations while retaining positive clearance', kind => {
    const missed: unknown[] = [], rejectedClearance: unknown[] = [];
    for (const radius of radii) for (const slope of slopes) for (let rotation = 0; rotation < 64; rotation++) {
      const alpha = (rotation + 0.5) * Math.PI / 128;
      if (rejection(notch(kind, radius, slope, alpha)) !== 'invalid_contour') missed.push({ radius, slope, rotation });
      if (rejection(notch(kind, radius, slope, alpha, radius * 1e-3)) !== undefined) rejectedClearance.push({ radius, slope, rotation });
    }
    expect(missed).toEqual([]); expect(rejectedClearance).toEqual([]);
  });
  it.each(['line', 'arc'] as const)('handles translated %s contact and preserves a 10 nm clearance', kind => {
    for (const radius of [1e-5, 0.001, 0.01, 1, 1000]) for (let rotation = 0; rotation < 32; rotation++) {
      const alpha = (rotation + 0.5) * Math.PI / 64, origin: Point2 = radius < 1000 ? [9000, -9000] : [5000, -5000];
      expect(rejection(notch(kind, radius, 2e-5, alpha, 0, origin))).toBe('invalid_contour');
      expect(rejection(notch(kind, radius, 2e-5, alpha, 1e-8, origin))).toBeUndefined();
    }
  });
  it.each(['line', 'arc'] as const)('retains valid %s notch extrusions through all public evaluators', kind => {
    for (const radius of radii) {
      const sketch = source(notch(kind, radius, 2e-5, 9 * Math.PI / 256, radius * 1e-3)), document = sketchFixture(sketch);
      expect(evaluateSketch(sketch).area).toBeGreaterThan(0);
      expect(evaluateSceneGeometry(document).volumes[sid(200)]).toBeGreaterThan(0);
      expect(() => validateDocument(document)).not.toThrow();
    }
  });
  it.each(['circle', 'arc'] as const)('distinguishes internal %s tangency from a 10 nm clearance across scales and translations', kind => {
    for (const radius of radii) for (let rotation = 0; rotation < 64; rotation++) for (const gap of [0, 1e-8]) {
      const angle = (rotation + 0.5) * Math.PI / 128, origin: Point2 = radius < 1000 ? [-9000, 9000] : [0, 0];
      const outer = kind === 'circle' ? [circular('circle', origin, 2 * radius)] : Array.from({ length: 4 }, (_, i) => circular('arc', origin, 2 * radius, i * Math.PI / 2, Math.PI / 2));
      const hole = [circular('circle', circlePoint(origin, radius - gap, angle), radius)];
      expect(rejection([outer, hole])).toBe(gap === 0 ? 'invalid_contour' : undefined);
    }
  });
  it('distinguishes externally tangent circular holes from a 10 nm clearance across scales and translations', () => {
    for (const radius of radii) for (let rotation = 0; rotation < 64; rotation++) for (const gap of [0, 1e-8]) {
      const angle = (rotation + 0.5) * Math.PI / 128, origin: Point2 = radius < 1000 ? [-9000, 9000] : [0, 0];
      const outer = [circular('circle', origin, 3 * radius)];
      const a = [circular('circle', circlePoint(origin, radius + gap / 2, angle), radius)];
      const b = [circular('circle', circlePoint(origin, radius + gap / 2, angle + Math.PI), radius)];
      expect(rejection([outer, a, b])).toBe(gap === 0 ? 'invalid_contour' : undefined);
    }
  });
  it('detects arc-to-arc contact at both the endpoint and interior of the other arc', () => {
    for (const radius of radii) for (let rotation = 0; rotation < 64; rotation++) for (const endpoint of [true, false]) {
      const angle = (rotation + 0.5) * Math.PI / 128, origin: Point2 = radius < 1000 ? [9000, -9000] : [0, 0];
      for (const gap of [0, 1e-8]) {
        const loops = notch('arc', radius, 2e-5, angle, gap, origin), start = angle + (endpoint ? Math.PI / 2 : Math.PI / 4);
        loops[1] = Array.from({ length: 4 }, (_, i) => circular('arc', origin, radius, start + i * Math.PI / 2, Math.PI / 2));
        expect(rejection(loops)).toBe(gap === 0 ? 'invalid_contour' : undefined);
      }
    }
  });
});
