import { parameterExpressionSchema, prototypeDocumentSchema, validateSchema } from './schema.js';
import { evaluateSceneGeometry, sketchExpressions, type SceneGeometryEvaluation } from './sketches.js';
import { componentDependents } from './components.js';
import { booleanDependents } from './booleans.js';
import type { GeneratedGeometry } from './types.js';
import { constraintExpressions } from './constraints.js';
import {
  SCENE_PARAMETER_LIMITS, SceneError,
  type BoxGeometry, type ExpressionTerm, type Geometry, type LengthParameter, type ParameterExpression, type PrototypeDocument, type SceneDocument,
} from './types.js';

export interface PrototypeEvaluation {
  /** Named length values in metres; these and all geometry below are transient. */
  parameters: Record<string, number>;
  geometries: Record<string, BoxGeometry>;
  /** Local, unscaled box volumes in cubic metres. */
  volumes: Record<string, number>;
}
type Quantity = { value: number; dimension: 0 | 1 };
const dimensions = ['width', 'height', 'depth'] as const;
const parameterName = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
function failure(code: string, message: string, path = '$'): never { throw new SceneError(code, message, path); }
const budget = (name: keyof typeof SCENE_PARAMETER_LIMITS, count: number): void => {
  if (count > SCENE_PARAMETER_LIMITS[name]) failure('budget_exceeded', `${name}: ${count} exceeds ${SCENE_PARAMETER_LIMITS[name]}`);
};
const references = (expression: ParameterExpression): string[] => expression.flatMap(term => term.type === 'parameter' ? [term.id] : []);

function expressionTree(expression: ParameterExpression, path: string): void {
  const uses = new Array<number>(expression.length).fill(0), depths: number[] = [];
  for (const [index, term] of expression.entries()) {
    if (!term) failure('invalid_expression', 'Sparse expressions are unsupported', path);
    let depth = 1;
    if (term.type !== 'literal' && term.type !== 'parameter') {
      for (const child of [term.left, term.right]) {
        if (!Number.isSafeInteger(child) || child < 0 || child >= index) failure('invalid_expression', 'Expression inputs must refer to preceding terms', `${path}[${index}]`);
        uses[child] = uses[child]! + 1;
      }
      depth += Math.max(depths[term.left]!, depths[term.right]!);
    }
    budget('expressionDepth', depth); depths.push(depth);
  }
  if (uses.some((count, index) => count !== (index === expression.length - 1 ? 0 : 1))) failure('invalid_expression', 'Every non-root term must be used exactly once', path);
}
function evaluateExpression(expression: ParameterExpression, parameters: Record<string, number>, path: string): Quantity {
  const values: Quantity[] = [];
  for (const [index, term] of expression.entries()) {
    let result: Quantity;
    if (term.type === 'literal') result = { value: term.value / (term.unit === 'mm' ? 1000 : term.unit === 'cm' ? 100 : 1), dimension: term.unit === 'scalar' ? 0 : 1 };
    else if (term.type === 'parameter') {
      if (!Object.hasOwn(parameters, term.id)) failure('missing_parameter', `Parameter ${term.id} does not exist`, path);
      result = { value: parameters[term.id]!, dimension: 1 };
    } else {
      const left = values[term.left]!, right = values[term.right]!;
      if (term.type === 'add' || term.type === 'subtract') {
        if (left.dimension !== right.dimension) failure('unit_mismatch', 'Addition and subtraction require the same dimension', `${path}[${index}]`);
        result = { value: term.type === 'add' ? left.value + right.value : left.value - right.value, dimension: left.dimension };
      } else if (term.type === 'multiply') {
        if (left.dimension && right.dimension) failure('unit_mismatch', 'Multiplication requires at least one scalar operand', `${path}[${index}]`);
        result = { value: left.value * right.value, dimension: (left.dimension + right.dimension) as 0 | 1 };
      } else {
        if (right.value === 0) failure('division_by_zero', 'Expression divides by zero', `${path}[${index}]`);
        if (left.dimension < right.dimension) failure('unit_mismatch', 'A scalar cannot be divided by a length', `${path}[${index}]`);
        result = { value: left.value / right.value, dimension: (left.dimension - right.dimension) as 0 | 1 };
      }
    }
    if (!Number.isFinite(result.value)) failure('non_finite_parameter', 'Expression result is not finite', `${path}[${index}]`);
    if (result.value === 0) result.value = 0;
    values.push(result);
  }
  return values.at(-1)!;
}

/** Shared bounded length evaluator for v3 source coordinates and dimensions. */
export function evaluateLengthExpression(expression: ParameterExpression, parameters: Record<string, number>, path = '$'): number {
  validateSchema(expression, parameterExpressionSchema, path); expressionTree(expression, path);
  const result = evaluateExpression(expression, parameters, path);
  if (result.dimension !== 1) failure('unit_mismatch', 'Expression must evaluate to a length', path);
  return result.value;
}

/** Validates the versioned source schema and all parameter/box expressions. */
export function evaluatePrototype(document: PrototypeDocument, skipSchemaValidation = false): PrototypeEvaluation {
  if (!skipSchemaValidation) validateSchema(document, prototypeDocumentSchema);
  const parameters = document.scene.parameters, ids = Object.keys(parameters).sort(), names = new Set<string>(), retired = new Set(document.scene.retiredParameterIds);
  const boxes = Object.entries(document.scene.nodes).filter((entry): entry is [string, Extract<typeof entry[1], { kind: 'parametric-box' }>] => entry[1].kind === 'parametric-box');
  budget('boxes', boxes.length);
  let steps = 0;
  const inspect = (expression: ParameterExpression, path: string): void => {
    steps += expression.length; budget('steps', steps); expressionTree(expression, path);
    for (const id of references(expression)) if (!Object.hasOwn(parameters, id)) failure('missing_parameter', `Parameter ${id} does not exist`, path);
  };
  for (const id of ids) {
    const parameter = parameters[id]!;
    if (retired.has(id)) failure('retired_identity', `Parameter ${id} was retired and cannot be reused`);
    if (names.has(parameter.name)) failure('duplicate_parameter_name', `Parameter name ${parameter.name} is already used`);
    names.add(parameter.name); inspect(parameter.expression, `$.scene.parameters.${id}.expression`);
  }
  for (const [id, box] of boxes) for (const dimension of dimensions) inspect(box.dimensions[dimension], `$.scene.nodes.${id}.dimensions.${dimension}`);
  // A deterministic topological pass evaluates every parameter once, including
  // unused/hidden inputs. There is no recursive expansion or script execution.
  const dependencies = new Map(ids.map(id => [id, new Set(references(parameters[id]!.expression))]));
  const pending = new Map(ids.map(id => [id, dependencies.get(id)!.size])), depths = new Map<string, number>();
  const result: PrototypeEvaluation = { parameters: Object.create(null), geometries: Object.create(null), volumes: Object.create(null) };
  const ready = ids.filter(id => pending.get(id) === 0);
  while (ready.length) {
    const id = ready.shift()!, depth = 1 + Math.max(0, ...[...dependencies.get(id)!].map(dependency => depths.get(dependency)!));
    budget('dependencyDepth', depth);
    const quantity = evaluateExpression(parameters[id]!.expression, result.parameters, `$.scene.parameters.${id}.expression`);
    if (quantity.dimension !== 1) failure('unit_mismatch', `Parameter ${parameters[id]!.name} must evaluate to a length`);
    result.parameters[id] = quantity.value; depths.set(id, depth);
    for (const candidate of ids) if (dependencies.get(candidate)!.has(id)) {
      pending.set(candidate, pending.get(candidate)! - 1);
      if (pending.get(candidate) === 0) { ready.push(candidate); ready.sort(); }
    }
  }
  if (depths.size !== ids.length) failure('parameter_cycle', 'Parameter references contain a cycle');
  for (const [id, box] of boxes) {
    const geometry: BoxGeometry = { type: 'box', width: 0, height: 0, depth: 0 };
    for (const dimension of dimensions) {
      const path = `$.scene.nodes.${id}.dimensions.${dimension}`, quantity = evaluateExpression(box.dimensions[dimension], result.parameters, path);
      if (quantity.dimension !== 1) failure('unit_mismatch', 'Box dimensions must evaluate to lengths', path);
      if (quantity.value < SCENE_PARAMETER_LIMITS.minDimension || quantity.value > SCENE_PARAMETER_LIMITS.maxDimension) failure('invalid_dimension', `Box dimensions must be from ${SCENE_PARAMETER_LIMITS.minDimension} to ${SCENE_PARAMETER_LIMITS.maxDimension} metres`, path);
      geometry[dimension] = quantity.value;
    }
    result.geometries[id] = geometry; result.volumes[id] = geometry.width * geometry.height * geometry.depth;
  }
  return result;
}

/** Resolves display geometry without replacing source nodes in the document. */
export function resolveNodeGeometry(document: SceneDocument, id: string, evaluation?: SceneGeometryEvaluation): Geometry | GeneratedGeometry | null {
  const node = document.scene.nodes[id];
  if (!node) failure('missing_node', `Node ${id} does not exist`);
  if (node.kind === 'primitive') return node.geometry;
  if (node.kind !== 'parametric-box' && node.kind !== 'extrusion' && node.kind !== 'revolve' && node.kind !== 'boolean') return null;
  if (document.version === 1) failure('unsupported_format', 'Parametric geometry requires a versioned prototype document');
  return (evaluation ?? evaluateSceneGeometry(document)).geometries[id]!;
}

/** Includes indirect parameter users, independently of visibility or geometry equality. */
export function parameterDependents(document: SceneDocument, ids: readonly string[]): string[] {
  if (document.version === 1) return [];
  const affected = new Set(ids);
  let changed = true;
  while (changed) {
    changed = false;
    for (const [id, parameter] of Object.entries(document.scene.parameters)) if (!affected.has(id) && references(parameter.expression).some(reference => affected.has(reference))) { affected.add(id); changed = true; }
  }
  const affectedSketches = new Set(document.version !== 2 ? Object.entries(document.scene.sketches).filter(([id, sketch]) => [...sketchExpressions(sketch), ...((document.version === 5 || document.version === 6 || document.version === 7 || document.version === 8 || document.version === 9 || document.version === 10) && document.scene.sketchConstraints[id] ? constraintExpressions(document.scene.sketchConstraints[id]!) : [])].some(expression => references(expression).some(id => affected.has(id)))).map(([id]) => id) : []);
  const direct = Object.entries(document.scene.nodes).filter(([, node]) => node.kind === 'parametric-box' ? dimensions.some(dimension => references(node.dimensions[dimension]).some(id => affected.has(id))) : node.kind === 'revolve' ? affectedSketches.has(node.sketchId) : node.kind === 'extrusion' && (affectedSketches.has(node.sketchId) || references(node.height).some(id => affected.has(id)))).map(([id]) => id);
  return [...new Set([...direct, ...booleanDependents(document, direct), ...componentDependents(document, direct)])].sort();
}

function namesById(parameters: Record<string, LengthParameter>): Map<string, string> {
  const names = new Map<string, string>();
  for (const [id, parameter] of Object.entries(parameters)) {
    if (!parameterName.test(parameter.name)) failure('invalid_parameter_name', 'Parameter names must be ASCII identifiers of at most 64 characters');
    if (names.has(parameter.name)) failure('duplicate_parameter_name', `Parameter name ${parameter.name} is already used`);
    names.set(parameter.name, id);
  }
  return names;
}

/** Parses only numbers/units, known names, parentheses and + - * /; never eval. */
export function parseParameterExpression(text: string, parameters: Record<string, LengthParameter>): ParameterExpression {
  if (typeof text !== 'string') failure('invalid_expression', 'Expression must be text');
  budget('expressionText', text.length);
  const names = namesById(parameters), terms: ParameterExpression = []; let cursor = 0;
  const whitespace = (): void => { while (/\s/.test(text[cursor] ?? '') && cursor < text.length) cursor++; };
  const push = (term: ExpressionTerm): number => { budget('terms', terms.length + 1); return terms.push(term) - 1; };
  const syntax = (message: string): never => failure('invalid_expression', `${message} at character ${cursor + 1}`);
  // Parentheses and signs consume parser stack but do not each create an AST
  // level. Keep this stack bounded while admitting formatted depth-32 trees.
  const nesting = (depth: number): void => { if (depth > SCENE_PARAMETER_LIMITS.expressionDepth * 2) failure('budget_exceeded', 'Expression nesting is too deep'); };
  const primary = (depth: number): number => {
    nesting(depth); whitespace();
    if (text[cursor] === '(') {
      cursor++; const result = sum(depth + 1); whitespace(); if (text[cursor] !== ')') syntax('Expected closing parenthesis'); cursor++; return result;
    }
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(cursor));
    if (number) {
      cursor += number[0].length; whitespace(); const unit = /^(mm|cm|m)(?![A-Za-z0-9_])/.exec(text.slice(cursor));
      if (unit) cursor += unit[0].length;
      else if (/^[A-Za-z_]/.test(text.slice(cursor))) syntax('Unsupported or missing length unit');
      const value = Number(number[0]); if (!Number.isFinite(value)) syntax('Expected finite number');
      return push({ type: 'literal', value, unit: unit ? unit[0] as 'mm' | 'cm' | 'm' : 'scalar' });
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(text.slice(cursor));
    if (name) {
      cursor += name[0].length; const id = names.get(name[0]);
      if (!id) failure('missing_parameter', `Unknown parameter ${name[0]}`);
      return push({ type: 'parameter', id });
    }
    return syntax('Expected number, parameter or parenthesis');
  };
  const unary = (depth: number): number => {
    nesting(depth); whitespace(); const sign = text[cursor];
    if (sign !== '+' && sign !== '-') return primary(depth);
    cursor++; const input = unary(depth + 1); if (sign === '+') return input;
    const term = terms[input]!;
    if (term.type === 'literal') { term.value = -term.value; return input; }
    const negative = push({ type: 'literal', value: -1, unit: 'scalar' });
    return push({ type: 'multiply', left: input, right: negative });
  };
  const product = (depth: number): number => {
    let left = unary(depth); whitespace();
    while (text[cursor] === '*' || text[cursor] === '/') { const operator = text[cursor++]!; const right = unary(depth); left = push({ type: operator === '*' ? 'multiply' : 'divide', left, right }); whitespace(); }
    return left;
  };
  const sum = (depth: number): number => {
    let left = product(depth); whitespace();
    while (text[cursor] === '+' || text[cursor] === '-') { const operator = text[cursor++]!; const right = product(depth); left = push({ type: operator === '+' ? 'add' : 'subtract', left, right }); whitespace(); }
    return left;
  };
  sum(1); whitespace(); if (cursor !== text.length) syntax('Unexpected input');
  expressionTree(terms, '$'); return terms;
}

export function formatParameterExpression(expression: ParameterExpression, parameters: Record<string, LengthParameter>): string {
  namesById(parameters); validateSchema(expression, parameterExpressionSchema); expressionTree(expression, '$');
  const values: string[] = [], operators = { add: '+', subtract: '-', multiply: '*', divide: '/' };
  for (const term of expression) {
    let value: string;
    if (term.type === 'literal') value = `${Object.is(term.value, -0) ? '-0' : term.value}${term.unit === 'scalar' ? '' : term.unit}`;
    else if (term.type === 'parameter') {
      if (!Object.hasOwn(parameters, term.id)) failure('missing_parameter', `Parameter ${term.id} does not exist`);
      value = parameters[term.id]!.name;
    } else value = `(${values[term.left]} ${operators[term.type]} ${values[term.right]})`;
    budget('expressionText', value.length); values.push(value);
  }
  return values.at(-1)!;
}
