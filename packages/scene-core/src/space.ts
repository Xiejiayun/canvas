import { validateDocument } from './document.js';
import { applyOperations } from './operations.js';
import { identityTransform, newId, SceneError, SCENE_PARAMETER_LIMITS, SCENE_SKETCH_LIMITS, type DatumPlane, type LengthParameter, type Material, type ParameterExpression, type SceneOperation, type Sketch, type SketchPoint, type SpaceDocument, type Vec3 } from './types.js';

export interface SpaceCompilation {
  operations: SceneOperation[];
  /** Visible final bodies only; construction nodes remain ordinary hidden sources. */
  nodeIds: string[];
  /** Semantic keys omit the unique parameter-name prefix. */
  parameterIds: Record<string, string>;
}
export interface RoomOptions { prefix?: string; width?: number; depth?: number; height?: number; wallThickness?: number; doorCenter?: number; doorWidth?: number; doorHeight?: number }
export interface WorkstationOptions { prefix?: string; leftX?: number; rightX?: number; rowZ?: number[]; deskWidth?: number; deskDepth?: number; deskBottom?: number; deskThickness?: number; chairSize?: Vec3; chairGap?: number }
export interface ClearanceZoneOptions { prefix?: string; name?: string; min?: Vec3; size?: Vec3 }

const metres = (value: number): ParameterExpression => [{ type: 'literal', value, unit: 'm' }];
function binary(type: 'add' | 'subtract' | 'multiply', left: ParameterExpression, right: ParameterExpression): ParameterExpression {
  return [...left, ...right.map(term => term.type === 'literal' || term.type === 'parameter' ? term : { ...term, left: term.left + left.length, right: term.right + left.length }), { type, left: left.length - 1, right: left.length + right.length - 1 }];
}
const add = (a: ParameterExpression, b: ParameterExpression): ParameterExpression => binary('add', a, b);
const subtract = (a: ParameterExpression, b: ParameterExpression): ParameterExpression => binary('subtract', a, b);
const half = (value: ParameterExpression): ParameterExpression => binary('multiply', value, [{ type: 'literal', value: 0.5, unit: 'scalar' }]);
const negative = (value: ParameterExpression): ParameterExpression => subtract(metres(0), value);
function invalid(message: string): never { throw new SceneError('invalid_space_options', message); }
function coordinate(value: number, label: string): void { if (!Number.isFinite(value) || Math.abs(value) > SCENE_SKETCH_LIMITS.coordinate) invalid(`${label} must be a finite coordinate within 10000 metres`); }
function dimension(value: number, label: string): void { coordinate(value, label); if (value < SCENE_PARAMETER_LIMITS.minDimension) invalid(`${label} must be at least ${SCENE_PARAMETER_LIMITS.minDimension} metres`); }
function vector(value: Vec3, label: string, positive = false): void {
  if (!Array.isArray(value) || value.length !== 3) invalid(`${label} requires three coordinates`);
  Array.from(value).forEach(item => (positive ? dimension : coordinate)(item, label));
}

function compiler(document: SpaceDocument, requestedPrefix: string | undefined, defaultPrefix: string, values: Record<string, number>, color: string) {
  validateDocument(document);
  if (document.version !== 10) throw new SceneError('unsupported_format', 'Space tools require a space document');
  if (requestedPrefix !== undefined && !/^[A-Za-z_][A-Za-z0-9_]{0,31}$/.test(requestedPrefix)) invalid('Parameter prefix must be an ASCII identifier of at most 32 characters');
  const names = new Set(Object.values(document.scene.parameters).map(parameter => parameter.name));
  let prefix = requestedPrefix ?? defaultPrefix;
  const used = (candidate: string): boolean => Object.keys(values).some(key => names.has(`${candidate}_${key}`));
  if (requestedPrefix !== undefined && used(prefix)) invalid(`Parameter prefix ${prefix} is already in use`);
  for (let suffix = 2; used(prefix); suffix++) prefix = `${defaultPrefix}${suffix}`;
  const result: SpaceCompilation = { operations: [], nodeIds: [], parameterIds: {} };
  for (const [key, value] of Object.entries(values)) {
    coordinate(value, key);
    const id = newId(), parameter: LengthParameter = { name: `${prefix}_${key}`, expression: metres(value) };
    result.parameterIds[key] = id; result.operations.push({ type: 'setParameter', id, parameter });
  }
  const reference = (key: string): ParameterExpression => [{ type: 'parameter', id: result.parameterIds[key]! }];
  const materialId = newId(), material: Material = { name: prefix, type: 'standard', baseColor: color, roughness: 0.65, metalness: 0 };
  const base = (name: string, visible = true) => ({ name, parentId: null, order: Object.keys(document.scene.nodes).length + result.operations.length, visible, locked: false, transform: identityTransform(), materialId });
  const rectangle = (x0: ParameterExpression, z0: ParameterExpression, x1: ParameterExpression, z1: ParameterExpression): SketchPoint[] => [[x0, negative(z0)], [x1, negative(z0)], [x1, negative(z1)], [x0, negative(z1)]];
  const sketch = (name: string, loops: SketchPoint[][], y = 0): string => {
    const id = newId(), plane: DatumPlane = { origin: [0, y, 0], xAxis: [1, 0, 0], yAxis: [0, 0, -1] };
    const source: Sketch = { name, plane, primitives: {}, outer: [], holes: [], retiredPrimitiveIds: [] };
    const contours = loops.map(points => points.map((start, index) => { const edge = newId(); source.primitives[edge] = { type: 'line', start, end: points[(index + 1) % points.length]! }; return edge; }));
    source.outer = contours[0]!; source.holes = contours.slice(1);
    result.operations.push({ type: 'setSketch', id, sketch: source }); return id;
  };
  const extrude = (name: string, sketchId: string, height: ParameterExpression, visible = true): string => {
    const id = newId(); result.operations.push({ type: 'createNode', id, node: { ...base(name, visible), kind: 'extrusion', sketchId, height }, material });
    if (visible) result.nodeIds.push(id); return id;
  };
  return { result, reference, rectangle, sketch, extrude, base, material, finish: (): SpaceCompilation => { applyOperations(document, result.operations); return result; } };
}

/** An outward wall ring minus a south door; every contour coordinate remains a source expression. */
export function compileRoom(document: SpaceDocument, options: RoomOptions = {}): SpaceCompilation {
  const { width = 8, depth = 6, height = 2.8, wallThickness = 0.12, doorCenter = 3.5, doorWidth = 1, doorHeight = 2.1 } = options;
  for (const [name, value] of Object.entries({ width, depth, height, wallThickness, doorWidth, doorHeight })) dimension(value, name);
  coordinate(doorCenter, 'doorCenter');
  if (doorCenter - doorWidth / 2 <= 0 || doorCenter + doorWidth / 2 >= width || doorHeight >= height) invalid('The south door must fit strictly inside the room width and below the ceiling');
  const c = compiler(document, options.prefix, 'room', { width, depth, height, wall_thickness: wallThickness, door_center: doorCenter, door_width: doorWidth, door_height: doorHeight }, '#C9CED3');
  const p = c.reference, zero = metres(0), thickness = p('wall_thickness');
  const ring = c.sketch('房间墙环轮廓', [c.rectangle(negative(thickness), negative(thickness), add(p('width'), thickness), add(p('depth'), thickness)), c.rectangle(zero, zero, p('width'), p('depth'))]);
  const door = c.sketch('南门开口轮廓', [c.rectangle(subtract(p('door_center'), half(p('door_width'))), negative(thickness), add(p('door_center'), half(p('door_width'))), zero)]);
  const wallBody = c.extrude('墙环构造体', ring, p('height'), false), opening = c.extrude('门洞构造体', door, p('door_height'), false), id = newId();
  c.result.operations.push({ type: 'createNode', id, node: { ...c.base('房间墙体'), kind: 'boolean', operation: 'subtract', operands: [wallBody, opening] }, material: c.material }); c.result.nodeIds.push(id);
  return c.finish();
}

/** Two columns anchored by their outside edges. Width edits move chair centres;
 * depth edits move chairs behind desks. Desk bottom is an editable datum offset. */
export function compileWorkstations(document: SpaceDocument, options: WorkstationOptions = {}): SpaceCompilation {
  const { leftX = 1.2, rightX = 5.8, rowZ = [1.3, 3.4], deskWidth = 1.4, deskDepth = 0.7, deskBottom = 0.72, deskThickness = 0.03, chairSize = [0.6, 1, 0.6], chairGap = 0.1 } = options;
  if (!Array.isArray(rowZ) || rowZ.length < 1 || rowZ.length > Math.floor(SCENE_SKETCH_LIMITS.sketches / 4)) invalid('Workstations require 1 to 8 rows within the shared sketch budget');
  [leftX, rightX, deskBottom, chairGap, ...Array.from(rowZ)].forEach(value => coordinate(value, 'Workstation placement'));
  for (const [name, value] of Object.entries({ deskWidth, deskDepth, deskThickness })) dimension(value, name);
  vector(chairSize, 'chairSize', true);
  if (deskBottom < 0 || chairGap < 0 || rightX - leftX <= 2 * deskWidth) invalid('Workstations require nonnegative offsets and a positive gap between columns');
  const c = compiler(document, options.prefix, 'workstations', { left_x: leftX, right_x: rightX, desk_width: deskWidth, desk_depth: deskDepth, desk_thickness: deskThickness, chair_width: chairSize[0], chair_height: chairSize[1], chair_depth: chairSize[2], chair_gap: chairGap, ...Object.fromEntries(rowZ.map((z, index) => [`row_${index + 1}_z`, z])) }, '#9DABB5');
  if (Object.keys(document.scene.sketches).length + rowZ.length * 4 > SCENE_SKETCH_LIMITS.sketches) throw new SceneError('budget_exceeded', 'Workstations exceed the shared sketch budget');
  const p = c.reference;
  for (let row = 0; row < rowZ.length; row++) for (const side of ['left', 'right'] as const) {
    const z = p(`row_${row + 1}_z`), x = side === 'left' ? p('left_x') : subtract(p('right_x'), p('desk_width'));
    const deskSketch = c.sketch(`${row + 1}排${side === 'left' ? '左' : '右'}桌面轮廓`, [c.rectangle(x, z, add(x, p('desk_width')), add(z, p('desk_depth')))], deskBottom);
    c.extrude(`${row + 1}排${side === 'left' ? '左' : '右'}桌面`, deskSketch, p('desk_thickness'));
    const chairX = subtract(add(x, half(p('desk_width'))), half(p('chair_width'))), chairZ = add(add(z, p('desk_depth')), p('chair_gap'));
    const chairSketch = c.sketch(`${row + 1}排${side === 'left' ? '左' : '右'}椅占位轮廓`, [c.rectangle(chairX, chairZ, add(chairX, p('chair_width')), add(chairZ, p('chair_depth')))]);
    c.extrude(`${row + 1}排${side === 'left' ? '左' : '右'}椅占位`, chairSketch, p('chair_height'));
  }
  return c.finish();
}

/** A regular editable box with an explicit document role; no parallel geometry state. */
export function compileClearanceZone(document: SpaceDocument, options: ClearanceZoneOptions = {}): SpaceCompilation {
  const { min = [2.9, 0, 0], size = [1.2, 2.1, 6], name = '通道保护体' } = options;
  vector(min, 'min'); vector(size, 'size', true);
  const c = compiler(document, options.prefix, 'clearance', { width: size[0], height: size[1], depth: size[2] }, '#54A9D6'), id = newId();
  c.result.operations.push({ type: 'createNode', id, node: { ...c.base(name), kind: 'parametric-box', dimensions: { width: c.reference('width'), height: c.reference('height'), depth: c.reference('depth') }, transform: { ...identityTransform(), position: min.map((value, axis) => value + size[axis]! / 2) as Vec3 } }, material: c.material }, { type: 'setClearanceZone', id, enabled: true });
  c.result.nodeIds.push(id); return c.finish();
}
