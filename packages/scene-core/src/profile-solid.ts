import { objectSchema, validateSchema, type Schema } from './schema.js';
import {
  identityTransform, newId, SCENE_PARAMETER_LIMITS, SceneError,
  type ParameterExpression, type Quaternion, type SceneOperation, type Sketch,
  type SketchPoint, type SketchPrimitive, type Vec3,
} from './types.js';

export type ProfilePoint = [number, number];
export type SolidProfile =
  | { type: 'rectangle'; width: number; depth: number }
  | { type: 'rounded-rectangle'; width: number; depth: number; cornerRadius: number }
  | { type: 'circle'; radius: number }
  | { type: 'ring'; radius: number; boreRadius: number }
  | { type: 'frame'; width: number; depth: number; wall: number }
  | { type: 'regular-polygon'; radius: number; sides: number }
  | { type: 'polygon'; points: ProfilePoint[] };

export interface ProfileSolid {
  name: string; profile: SolidProfile; height: number;
  position?: Vec3; rotation?: Quaternion; parentId?: string | null; baseColor?: string;
}

export const PROFILE_POINT_LIMIT = 32;
const lengthSchema = { type: 'number', minimum: SCENE_PARAMETER_LIMITS.minDimension, maximum: SCENE_PARAMETER_LIMITS.maxDimension };
const pointSchema = { type: 'array', items: { type: 'number' }, minItems: 2, maxItems: 2 };
export const solidProfileSchema: Schema = { oneOf: [
  objectSchema({ type: { const: 'rectangle' }, width: lengthSchema, depth: lengthSchema }),
  objectSchema({ type: { const: 'rounded-rectangle' }, width: lengthSchema, depth: lengthSchema, cornerRadius: lengthSchema }),
  objectSchema({ type: { const: 'circle' }, radius: lengthSchema }),
  objectSchema({ type: { const: 'ring' }, radius: lengthSchema, boreRadius: lengthSchema }),
  objectSchema({ type: { const: 'frame' }, width: lengthSchema, depth: lengthSchema, wall: lengthSchema }),
  objectSchema({ type: { const: 'regular-polygon' }, radius: lengthSchema, sides: { type: 'integer', minimum: 3, maximum: PROFILE_POINT_LIMIT } }),
  objectSchema({ type: { const: 'polygon' }, points: { type: 'array', items: pointSchema, minItems: 3, maxItems: PROFILE_POINT_LIMIT } }),
] };

const length = (value: number): ParameterExpression => [{ type: 'literal', value, unit: 'm' }];
const point = ([horizontal, vertical]: ProfilePoint): SketchPoint => [length(horizontal), length(vertical)];
const circle = (center: ProfilePoint, radius: number): SketchPrimitive => ({ type: 'circle', center: point(center), radius: length(radius) });
const radial = (radius: number, index: number, count: number): ProfilePoint => {
  const angle = 2 * Math.PI * index / count;
  return [radius * Math.cos(angle), radius * Math.sin(angle)];
};

function outline(profile: SolidProfile): SketchPrimitive[] {
  switch (profile.type) {
    case 'circle': case 'ring': return [circle([0, 0], profile.radius)];
    case 'rectangle': case 'rounded-rectangle': case 'frame': {
      const width = profile.width / 2, depth = profile.depth / 2;
      const radius = profile.type === 'rounded-rectangle' ? profile.cornerRadius : 0;
      if (radius >= Math.min(width, depth)) throw new SceneError('invalid_dimension', '圆角半径必须小于短边的一半');
      const edges: SketchPrimitive[] = [];
      const corners: ProfilePoint[] = [[width, depth], [-width, depth], [-width, -depth], [width, -depth]];
      for (const [index, [horizontal, vertical]] of corners.entries()) {
        const insetX = horizontal - Math.sign(horizontal) * radius, insetY = vertical - Math.sign(vertical) * radius;
        const start = index % 2 === 0 ? point([horizontal, -insetY]) : point([-insetX, vertical]);
        const end = index % 2 === 0 ? point([horizontal, insetY]) : point([insetX, vertical]);
        edges.push({ type: 'line', start, end });
        if (radius) edges.push({ type: 'arc', center: point([insetX, insetY]), radius: length(radius), startAngle: index * Math.PI / 2, sweepAngle: Math.PI / 2 });
      }
      return edges;
    }
    case 'regular-polygon': case 'polygon': {
      const points = profile.type === 'polygon' ? profile.points : Array.from({ length: profile.sides }, (_, index) => radial(profile.radius, index, profile.sides));
      return points.map((start, index) => ({ type: 'line', start: point(start), end: point(points[(index + 1) % points.length]!) }));
    }
  }
}

export function compileProfileSolid(input: ProfileSolid, order: number) {
  const { name, profile, height } = input;
  validateSchema(profile, solidProfileSchema);
  validateSchema(height, lengthSchema);
  const primitives: Record<string, SketchPrimitive> = {};
  const add = (primitive: SketchPrimitive): string => {
    const primitiveId = newId(); primitives[primitiveId] = primitive; return primitiveId;
  };
  const outer = outline(profile).map(add), holes: string[][] = [];
  if (profile.type === 'ring') {
    if (profile.boreRadius >= profile.radius) throw new SceneError('invalid_dimension', '内孔半径必须小于外半径');
    holes.push([add(circle([0, 0], profile.boreRadius))]);
  } else if (profile.type === 'frame') {
    if (2 * profile.wall >= Math.min(profile.width, profile.depth)) throw new SceneError('invalid_dimension', '边框厚度必须小于短边的一半');
    holes.push(outline({ type: 'rectangle', width: profile.width - 2 * profile.wall, depth: profile.depth - 2 * profile.wall }).map(add));
  }
  const sketch: Sketch = { name, plane: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, -1] }, primitives, outer, holes, retiredPrimitiveIds: [] };
  const id = newId(), materialId = newId(), sketchId = newId(), transform = identityTransform();
  if (input.position) transform.position = [...input.position];
  if (input.rotation) transform.rotation = [...input.rotation];
  const operations: SceneOperation[] = [
    { type: 'setSketch', id: sketchId, sketch },
    { type: 'createNode', id, node: { kind: 'extrusion', name, parentId: input.parentId ?? null, order, visible: true, locked: false, transform, sketchId, height: length(height), materialId },
      material: { type: 'standard', name, baseColor: input.baseColor ?? '#8dace0', roughness: 0.5, metalness: 0 } },
  ];
  return { id, sketch, operations };
}
