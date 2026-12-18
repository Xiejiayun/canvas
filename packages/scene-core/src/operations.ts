import { encodedSceneByteLength } from './codec.js';
import { descendantsOf, isNodeLocked, validateDocument, validateDocumentGeometryWithBudget, validateTransform, valuesEqual } from './document.js';
import { allOperationsSchema, allPrototypeOperationsSchema, allSketchOperationsSchema, allRevolveOperationsSchema, allConstraintOperationsSchema, allBooleanOperationsSchema, allComponentOperationsSchema, allAssemblyOperationsSchema, allMechanismOperationsSchema, allSpaceOperationsSchema, transformSchema, validateSchema } from './schema.js';
import { localForParent, translatedTransform, worldMatrix } from './math.js';
import { parameterDependents } from './parameters.js';
import { sketchDependents } from './sketches.js';
import { componentDependents, isComponentSource, makeComponentIndependent } from './components.js';
import { booleanDependents } from './booleans.js';
import { assemblyOperationImpact, assertAssemblyTransformEditable, evaluateAssembly, resolveNodeTransform } from './assembly.js';
import { identityTransform, newId, SceneError, SCENE_LIMITS, SCENE_PARAMETER_LIMITS, SCENE_SKETCH_LIMITS, SCENE_REVOLVE_LIMITS, SCENE_COMPONENT_LIMITS, type MaterialPatch, type OperationResult, type SceneDocument, type SceneNode, type SceneOperation, type Transform } from './types.js';

export function validateOperations(value: unknown): SceneOperation[] { validateSchema(value, allOperationsSchema); return value as SceneOperation[]; }
export function validatePrototypeOperations(value: unknown): SceneOperation[] { validateSchema(value, allPrototypeOperationsSchema); return value as SceneOperation[]; }
export function validateSketchOperations(value: unknown): SceneOperation[] { validateSchema(value, allSketchOperationsSchema); return value as SceneOperation[]; }
export function validateRevolveOperations(value: unknown): SceneOperation[] { validateSchema(value, allRevolveOperationsSchema); return value as SceneOperation[]; }
export function validateConstraintOperations(value: unknown): SceneOperation[] { validateSchema(value, allConstraintOperationsSchema); return value as SceneOperation[]; }
export function validateComponentOperations(value: unknown): SceneOperation[] { validateSchema(value, allComponentOperationsSchema); return value as SceneOperation[]; }
export function validateBooleanOperations(value: unknown): SceneOperation[] { validateSchema(value, allBooleanOperationsSchema); return value as SceneOperation[]; }
export function validateAssemblyOperations(value: unknown): SceneOperation[] { validateSchema(value, allAssemblyOperationsSchema); return value as SceneOperation[]; }
export function validateMechanismOperations(value: unknown): SceneOperation[] { validateSchema(value, allMechanismOperationsSchema); return value as SceneOperation[]; }
export function validateSpaceOperations(value: unknown): SceneOperation[] { validateSchema(value, allSpaceOperationsSchema); return value as SceneOperation[]; }
function copy<T>(value: T): T { return structuredClone(value); }
function requireNode(doc: SceneDocument, id: string): SceneNode { const n = doc.scene.nodes[id]; if (!n) throw new SceneError('missing_node', `Node ${id} does not exist`); return n; }
export function assertEditable(doc: SceneDocument, id: string, descendants = true): void {
  requireNode(doc, id);
  if ((descendants ? descendantsOf(doc, id) : [id]).some(n => isNodeLocked(doc, n))) throw new SceneError('node_locked', `Node ${id} or its protected subtree is locked`);
}
function assertGeometryEditable(doc: SceneDocument, id: string): void {
  assertEditable(doc, id);
  for (const consumer of [...booleanDependents(doc, [id]), ...componentDependents(doc, [id])]) assertEditable(doc, consumer);
}
function assertNoBooleanDoubleTransform(doc: SceneDocument, ids: string[]): void {
  if (doc.version !== 6 && doc.version !== 7 && doc.version !== 8 && doc.version !== 9 && doc.version !== 10) return;
  const targets = new Set(ids);
  const transformedSubtrees = new Set(ids.flatMap(id => descendantsOf(doc, id)));
  if (componentDependents(doc, ids).some(id => transformedSubtrees.has(id))) throw new SceneError('component_double_transform', 'Transform the outer group instead of moving a component source and its instance together');
  if (booleanDependents(doc, ids).some(id => targets.has(id))) throw new SceneError('boolean_double_transform', 'Transform the complete input/result group instead of moving a Boolean source and its result together');
}
function geometrySource(node: SceneNode | undefined): unknown {
  if (!node || !isComponentSource(node)) return undefined;
  const { name, order, visible, locked, parentId, ...source } = node;
  void name; void order; void visible; void locked; void parentId;
  if ('materialId' in source) { const { materialId, ...geometry } = source; void materialId; return geometry; }
  return source;
}
function freshId(doc: SceneDocument, proposed = newId()): string {
  if (doc.scene.nodes[proposed] || doc.scene.retiredNodeIds.includes(proposed)) throw new SceneError('identity_reused', `Node identity ${proposed} is already used or retired`);
  return proposed;
}
function roots(doc: SceneDocument, ids: string[]): string[] {
  for (let i = 0; i < ids.length; i++) requireNode(doc, ids[i]!);
  if (ids.length <= 1) return ids.slice();
  const idSet = new Set(ids);
  return ids.filter(id => {
    let p = doc.scene.nodes[id]!.parentId;
    while (p !== null) {
      if (idSet.has(p)) return false;
      p = doc.scene.nodes[p]!.parentId;
    }
    return true;
  });
}
function ordinaryRoot(doc: SceneDocument, id: string): void { if (requireNode(doc, id).kind === 'asset-node') throw new SceneError('unsupported_asset_edit', 'Imported internal nodes cannot be deleted, regrouped, duplicated or reparented separately'); }
function parentAllowed(doc: SceneDocument, parent: string | null): void {
  if (parent !== null) { assertEditable(doc, parent, false); const node = requireNode(doc, parent); if (node.kind !== 'group') throw new SceneError('invalid_parent', 'New children can only be attached to an ordinary group'); }
}
function setMaterial(doc: SceneDocument, ids: string[], patch: MaterialPatch): void {
  const targets = [...new Set(ids.flatMap(id => { assertEditable(doc, id); return descendantsOf(doc, id); }))];
  for (const id of targets) {
    const node = doc.scene.nodes[id]!;
    if (node.kind === 'primitive' || node.kind === 'parametric-box' || node.kind === 'extrusion' || node.kind === 'revolve' || node.kind === 'boolean') {
      componentDependents(doc, [id], { includeBoolean: false }).forEach(consumer => assertEditable(doc, consumer));
      const old = doc.scene.materials[node.materialId]!;
      if (Object.entries(patch).every(([key, value]) => old[key as keyof typeof old] === value)) continue;
      const previousId = node.materialId, materialId = newId(); doc.scene.materials[materialId] = { ...old, ...patch }; node.materialId = materialId;
      if (!Object.values(doc.scene.nodes).some(n => (n.kind === 'primitive' || n.kind === 'parametric-box' || n.kind === 'extrusion' || n.kind === 'revolve' || n.kind === 'boolean') && n.materialId === previousId)) delete doc.scene.materials[previousId];
    } else if (node.kind === 'asset-node' || node.kind === 'component-instance') {
      node.materialOverride = { ...node.materialOverride, ...patch };
    }
  }
}
function normalizeTransform(t: Transform): Transform {
  const length = Math.hypot(...t.rotation); if (length < 1e-12) throw new SceneError('invalid_rotation', 'Quaternion cannot be zero');
  return { position: [...t.position], scale: [...t.scale], rotation: t.rotation.map(n => n / length) as Transform['rotation'] };
}
/** A component proposal reports every touched dependency, including net-zero batches. */
function componentOperationImpact(doc: SceneDocument, op: SceneOperation): string[] {
  if (doc.version !== 7 && doc.version !== 8 && doc.version !== 9 && doc.version !== 10) return [];
  const shape = (id: string): string[] => [id, ...booleanDependents(doc, [id]), ...componentDependents(doc, [id])];
  switch (op.type) {
    case 'setParameter': case 'deleteParameter': return parameterDependents(doc, [op.id]);
    case 'setSketch': case 'deleteSketch': return sketchDependents(doc, [op.id]);
    case 'setSketchConstraints': return sketchDependents(doc, [op.sketchId]);
    case 'setGeometry': case 'setParametricBox': case 'setExtrusion': case 'setRevolve': case 'setBoolean': return shape(op.id);
    case 'setTransform': case 'translate': return isComponentSource(doc.scene.nodes[op.id]) ? shape(op.id) : [];
    case 'setMaterial': {
      const sources = op.ids.flatMap(id => descendantsOf(doc, id)).filter(id => { const node = doc.scene.nodes[id]; return node && ('materialId' in node || node.kind === 'asset-node' || node.kind === 'component-instance'); });
      return [...sources, ...componentDependents(doc, sources, { includeBoolean: false })];
    }
    case 'updateSharedMaterial': {
      const sources = Object.entries(doc.scene.nodes).filter(([, node]) => 'materialId' in node && node.materialId === op.materialId).map(([id]) => id);
      return [...sources, ...componentDependents(doc, sources, { includeBoolean: false })];
    }
    case 'setComponent': case 'deleteComponent': return Object.entries(doc.scene.nodes).filter(([, node]) => node.kind === 'component-instance' && node.definitionId === op.id).map(([id]) => id);
    case 'setComponentInstance': case 'makeComponentIndependent': return [op.id];
    default: return [];
  }
}
function applyOne(doc: SceneDocument, op: SceneOperation): void {
  const { nodes, materials } = doc.scene;
  switch (op.type) {
    case 'createNode': {
      freshId(doc, op.id); parentAllowed(doc, op.node.parentId);
      if (op.node.kind === 'asset-node' || op.node.kind === 'asset-instance') throw new SceneError('unsupported_asset_edit', 'Use verified asset import to create imported nodes');
      if (op.material) {
        if (op.node.kind !== 'primitive' && op.node.kind !== 'parametric-box' && op.node.kind !== 'extrusion' && op.node.kind !== 'revolve' && op.node.kind !== 'boolean') throw new SceneError('invalid_material', 'Only geometric nodes receive a material');
        if (materials[op.node.materialId] && !valuesEqual(materials[op.node.materialId], op.material)) throw new SceneError('material_exists', 'createNode cannot overwrite an existing shared material');
        materials[op.node.materialId] = copy(op.material);
      }
      nodes[op.id] = copy(op.node); nodes[op.id]!.transform = normalizeTransform(nodes[op.id]!.transform); break;
    }
    case 'setTransform': { assertAssemblyTransformEditable(doc, op.id); assertGeometryEditable(doc, op.id); const n = nodes[op.id]!; n.transform = normalizeTransform({ ...n.transform, ...copy(op.transform) }); break; }
    case 'translate': { assertAssemblyTransformEditable(doc, op.id); assertGeometryEditable(doc, op.id); nodes[op.id]!.transform = translatedTransform(doc, op.id, op.delta, op.space); break; }
    case 'updateNode': {
      const n = requireNode(doc, op.id);
      const unlockOnly = Object.keys(op.patch).length === 1 && op.patch.locked === false;
      if (unlockOnly) { if (n.parentId !== null && isNodeLocked(doc, n.parentId)) throw new SceneError('node_locked', 'Locked ancestor prevents unlocking a child'); }
      else assertEditable(doc, op.id);
      Object.assign(n, op.patch); break;
    }
    case 'setGeometry': { assertGeometryEditable(doc, op.id); const n = nodes[op.id]!; if (n.kind !== 'primitive') throw new SceneError('wrong_node_kind', 'Geometry belongs to primitives'); n.geometry = copy(op.geometry); break; }
    case 'setParameter': {
      if (doc.version === 1) throw new SceneError('unsupported_format', 'Parameters require a prototype document');
      if (doc.scene.retiredParameterIds.includes(op.id)) throw new SceneError('identity_reused', `Parameter ${op.id} is retired`);
      parameterDependents(doc, [op.id]).forEach(id => assertEditable(doc, id));
      doc.scene.parameters[op.id] = copy(op.parameter); break;
    }
    case 'deleteParameter': {
      if (doc.version === 1) throw new SceneError('unsupported_format', 'Parameters require a prototype document');
      if (!Object.hasOwn(doc.scene.parameters, op.id)) throw new SceneError('missing_parameter', `Parameter ${op.id} does not exist`);
      parameterDependents(doc, [op.id]).forEach(id => assertEditable(doc, id));
      delete doc.scene.parameters[op.id]; doc.scene.retiredParameterIds.push(op.id); break;
    }
    case 'setParametricBox': {
      if (doc.version === 1) throw new SceneError('unsupported_format', 'Parametric boxes require a prototype document');
      assertGeometryEditable(doc, op.id); const node = nodes[op.id]!;
      if (node.kind !== 'parametric-box') throw new SceneError('wrong_node_kind', 'Parameter dimensions belong to parametric boxes');
      node.dimensions = copy(op.dimensions); break;
    }
    case 'setSketch': {
      if (doc.version === 1 || doc.version === 2) throw new SceneError('unsupported_format', 'Sketches require a sketch document');
      if (doc.scene.retiredSketchIds.includes(op.id)) throw new SceneError('identity_reused', `Sketch ${op.id} is retired`);
      sketchDependents(doc, [op.id]).forEach(id => assertEditable(doc, id));
      const previous = doc.scene.sketches[op.id], next = copy(op.sketch);
      if (previous) {
        const retired = new Set([...previous.retiredPrimitiveIds, ...next.retiredPrimitiveIds]);
        for (const [id, primitive] of Object.entries(previous.primitives)) {
          if (!Object.hasOwn(next.primitives, id)) retired.add(id);
          else if (next.primitives[id]!.type !== primitive.type) throw new SceneError('identity_reused', `Primitive ${id} cannot change kind under the same identity`);
        }
        next.retiredPrimitiveIds = [...retired].sort();
      }
      if (Object.keys(next.primitives).some(id => next.retiredPrimitiveIds.includes(id))) throw new SceneError('identity_reused', 'A retired primitive identity cannot be reused');
      doc.scene.sketches[op.id] = next; break;
    }
    case 'deleteSketch': {
      if (doc.version === 1 || doc.version === 2) throw new SceneError('unsupported_format', 'Sketches require a sketch document');
      if (!Object.hasOwn(doc.scene.sketches, op.id)) throw new SceneError('missing_sketch', `Sketch ${op.id} does not exist`);
      const consumers = sketchDependents(doc, [op.id]); consumers.forEach(id => assertEditable(doc, id));
      if (consumers.length) throw new SceneError('sketch_in_use', 'Delete or redirect feature consumers before deleting their sketch');
      delete doc.scene.sketches[op.id]; if (doc.version === 5 || doc.version === 6 || doc.version === 7 || doc.version === 8 || doc.version === 9 || doc.version === 10) delete doc.scene.sketchConstraints[op.id]; doc.scene.retiredSketchIds.push(op.id); break;
    }
    case 'setExtrusion': {
      if (doc.version === 1 || doc.version === 2) throw new SceneError('unsupported_format', 'Extrusions require a sketch document');
      assertGeometryEditable(doc, op.id); const node = nodes[op.id]!;
      if (node.kind !== 'extrusion') throw new SceneError('wrong_node_kind', 'Extrusion inputs belong to extrusion nodes');
      node.sketchId = op.sketchId; node.height = copy(op.height); break;
    }
    case 'setRevolve': {
      if (doc.version !== 4 && doc.version !== 5 && doc.version !== 6 && doc.version !== 7 && doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Revolves require a revolve document');
      assertGeometryEditable(doc, op.id); const node = nodes[op.id]!;
      if (node.kind !== 'revolve') throw new SceneError('wrong_node_kind', 'Revolve inputs belong to revolve nodes');
      node.sketchId = op.sketchId; node.axis = copy(op.axis); node.angle = op.angle; node.segments = op.segments; break;
    }
    case 'setSketchConstraints': {
      if (doc.version !== 5 && doc.version !== 6 && doc.version !== 7 && doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Constraints require a constraint document');
      if (op.sketch) applyOne(doc, { type: 'setSketch', id: op.sketchId, sketch: op.sketch });
      if (!doc.scene.sketches[op.sketchId]) throw new SceneError('missing_sketch', `Sketch ${op.sketchId} does not exist`);
      sketchDependents(doc, [op.sketchId]).forEach(id => assertEditable(doc, id));
      const previous = doc.scene.sketchConstraints[op.sketchId], next = copy(op.system);
      if (previous) {
        next.retiredConstructionIds = [...new Set([...previous.retiredConstructionIds, ...next.retiredConstructionIds, ...Object.keys(previous.constructionLines).filter(id => !Object.hasOwn(next.constructionLines, id))])].sort();
        next.retiredConstraintIds = [...new Set([...previous.retiredConstraintIds, ...next.retiredConstraintIds, ...Object.keys(previous.constraints).filter(id => !Object.hasOwn(next.constraints, id))])].sort();
        for (const [id, constraint] of Object.entries(previous.constraints)) if (next.constraints[id] && next.constraints[id]!.type !== constraint.type) throw new SceneError('identity_reused', `Constraint ${id} cannot change kind under the same identity`);
      }
      doc.scene.sketchConstraints[op.sketchId] = next; break;
    }
    case 'setBoolean': {
      if (doc.version !== 6 && doc.version !== 7 && doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Boolean features require a boolean document');
      assertGeometryEditable(doc, op.id); const node = nodes[op.id]!;
      if (node.kind !== 'boolean') throw new SceneError('wrong_node_kind', 'Boolean inputs belong to boolean nodes');
      node.operation = op.operation; node.operands = [...op.operands]; break;
    }
    case 'setComponent': {
      if (doc.version !== 7 && doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Components require a component document');
      if (doc.scene.retiredComponentIds.includes(op.id)) throw new SceneError('identity_reused', 'Component identity was retired');
      for (const [id, node] of Object.entries(nodes)) if (node.kind === 'component-instance' && node.definitionId === op.id) assertEditable(doc, id);
      doc.scene.components[op.id] = copy(op.component); break;
    }
    case 'deleteComponent': {
      if (doc.version !== 7 && doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Components require a component document');
      if (!doc.scene.components[op.id]) throw new SceneError('missing_component', 'Component does not exist');
      if (Object.values(nodes).some(node => node.kind === 'component-instance' && node.definitionId === op.id)) throw new SceneError('component_in_use', 'Delete or redirect instances before deleting their definition');
      if ((doc.version === 8 || doc.version === 9 || doc.version === 10) && Object.values(doc.scene.componentFrames).some(frame => frame.definitionId === op.id)) throw new SceneError('component_in_use', 'Delete named frames before deleting their component definition');
      delete doc.scene.components[op.id]; doc.scene.retiredComponentIds.push(op.id); break;
    }
    case 'setComponentInstance': {
      if (doc.version !== 7 && doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Components require a component document');
      assertEditable(doc, op.id); const node = nodes[op.id]!;
      if (node.kind !== 'component-instance') throw new SceneError('wrong_node_kind', 'Component inputs belong to component instances');
      node.definitionId = op.definitionId;
      if (op.materialOverride === null) delete node.materialOverride;
      else if (op.materialOverride !== undefined) node.materialOverride = copy(op.materialOverride);
      break;
    }
    case 'makeComponentIndependent': {
      if (doc.version !== 7 && doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Components require a component document');
      assertAssemblyTransformEditable(doc, op.id);
      assertEditable(doc, op.id); makeComponentIndependent(doc, op.id); break;
    }
    case 'setComponentFrame': {
      if (doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Named component frames require an assembly document');
      if (doc.scene.retiredFrameIds.includes(op.id)) throw new SceneError('identity_reused', 'Frame identity was retired');
      doc.scene.componentFrames[op.id] = copy(op.frame); break;
    }
    case 'deleteComponentFrame': {
      if (doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Named component frames require an assembly document');
      if (!doc.scene.componentFrames[op.id]) throw new SceneError('missing_frame', 'Named frame does not exist');
      if (Object.values(doc.scene.joints).some(joint => joint.parent.frameId === op.id || joint.child.frameId === op.id)) throw new SceneError('frame_in_use', 'Remove joint references before deleting their frame');
      delete doc.scene.componentFrames[op.id]; doc.scene.retiredFrameIds.push(op.id); break;
    }
    case 'setAssemblyFixed': {
      if (doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Fixed instances require an assembly document');
      if (requireNode(doc, op.id).kind !== 'component-instance') throw new SceneError('invalid_joint_instance', 'Only a component instance can be fixed');
      if (op.fixed) { if (!doc.scene.fixedInstances.includes(op.id)) doc.scene.fixedInstances.push(op.id); }
      else {
        if (Object.values(doc.scene.joints).some(joint => joint.parent.instanceId === op.id)) throw new SceneError('joint_in_use', 'Remove dependent joints before unfixing their root');
        doc.scene.fixedInstances = doc.scene.fixedInstances.filter(id => id !== op.id);
      }
      break;
    }
    case 'setPrismaticJoint': case 'setRevoluteJoint': {
      if (doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Prismatic joints require an assembly document');
      if (op.type === 'setRevoluteJoint' && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Revolute joints require a mechanism document');
      if (doc.scene.retiredJointIds.includes(op.id)) throw new SceneError('identity_reused', 'Joint identity was retired');
      const old = doc.scene.joints[op.id];
      if (old && old.type !== op.joint.type) throw new SceneError('identity_reused', 'A joint identity cannot change its motion type');
      const evaluation = evaluateAssembly(doc);
      if (old && old.child.instanceId !== op.joint.child.instanceId) nodes[old.child.instanceId]!.transform = copy(resolveNodeTransform(doc, old.child.instanceId, evaluation));
      if (requireNode(doc, op.joint.child.instanceId).kind !== 'component-instance') throw new SceneError('invalid_joint_instance', 'Only a component instance can be driven');
      if (!nodes[op.joint.child.instanceId]!.transform.scale.every(value => value === 1)) throw new SceneError('nonrigid_assembly', 'A joint cannot bind a scaled instance; edit its source dimensions first');
      doc.scene.joints[op.id] = copy(op.joint); nodes[op.joint.child.instanceId]!.transform = identityTransform(); break;
    }
    case 'setJointPosition': {
      if (doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Joint position requires an assembly document');
      const joint = doc.scene.joints[op.id]; if (!joint) throw new SceneError('missing_joint', 'Joint does not exist');
      joint.q = op.q; break;
    }
    case 'deleteJoint': {
      if (doc.version !== 8 && doc.version !== 9 && doc.version !== 10) throw new SceneError('unsupported_format', 'Joints require an assembly document');
      const joint = doc.scene.joints[op.id]; if (!joint) throw new SceneError('missing_joint', 'Joint does not exist');
      if (Object.entries(doc.scene.joints).some(([id, other]) => id !== op.id && other.parent.instanceId === joint.child.instanceId)) throw new SceneError('joint_in_use', 'Remove downstream joints from the leaves before removing this joint');
      const pose = copy(resolveNodeTransform(doc, joint.child.instanceId));
      delete doc.scene.joints[op.id]; doc.scene.retiredJointIds.push(op.id); nodes[joint.child.instanceId]!.transform = pose; break;
    }
    case 'setMaterial': setMaterial(doc, op.ids, op.patch); break;
    case 'updateSharedMaterial': {
      if (!materials[op.materialId]) throw new SceneError('missing_material', 'Shared material does not exist');
      for (const [id, n] of Object.entries(nodes)) if ((n.kind === 'primitive' || n.kind === 'parametric-box' || n.kind === 'extrusion' || n.kind === 'revolve' || n.kind === 'boolean') && n.materialId === op.materialId) { assertEditable(doc, id); componentDependents(doc, [id], { includeBoolean: false }).forEach(consumer => assertEditable(doc, consumer)); }
      Object.assign(materials[op.materialId]!, op.patch); break;
    }
    case 'setLight': { assertEditable(doc, op.id); const n = nodes[op.id]!; if (n.kind !== 'light') throw new SceneError('wrong_node_kind', 'Light parameters belong to lights'); n.light = copy(op.light); break; }
    case 'duplicate': {
      const selected = roots(doc, op.ids);
      if (op.worldOffset?.some(value => value !== 0)) assertNoBooleanDoubleTransform(doc, selected);
      selected.forEach(id => { ordinaryRoot(doc, id); assertEditable(doc, id); });
      const subtrees = selected.map(id => ({ id, all: descendantsOf(doc, id) }));
      const count = Object.keys(nodes).length + subtrees.reduce((total, subtree) => total + subtree.all.length, 0);
      if (count > SCENE_LIMITS.nodes) throw new SceneError('budget_exceeded', `nodes: ${count} exceeds ${SCENE_LIMITS.nodes}`);
      if (doc.version !== 1) {
        const boxes = Object.values(nodes).filter(node => node.kind === 'parametric-box').length + subtrees.reduce((total, subtree) => total + subtree.all.filter(id => nodes[id]!.kind === 'parametric-box').length, 0);
        if (boxes > SCENE_PARAMETER_LIMITS.boxes) throw new SceneError('budget_exceeded', `boxes: ${boxes} exceeds ${SCENE_PARAMETER_LIMITS.boxes}`);
      }
      if (doc.version !== 1 && doc.version !== 2) {
        const extrusions = Object.values(nodes).filter(node => node.kind === 'extrusion').length + subtrees.reduce((total, subtree) => total + subtree.all.filter(id => nodes[id]!.kind === 'extrusion').length, 0);
        if (extrusions > SCENE_SKETCH_LIMITS.extrusions) throw new SceneError('budget_exceeded', `extrusions: ${extrusions} exceeds ${SCENE_SKETCH_LIMITS.extrusions}`);
        const revolves = Object.values(nodes).filter(node => node.kind === 'revolve').length + subtrees.reduce((total, subtree) => total + subtree.all.filter(id => nodes[id]!.kind === 'revolve').length, 0);
        if (revolves > SCENE_REVOLVE_LIMITS.revolves) throw new SceneError('budget_exceeded', `revolves: ${revolves} exceeds ${SCENE_REVOLVE_LIMITS.revolves}`);
      }
      if (doc.version === 7 || doc.version === 8 || doc.version === 9 || doc.version === 10) {
        const instanceSources = [...Object.values(nodes), ...subtrees.flatMap(subtree => subtree.all.map(id => nodes[id]!))].filter(node => node.kind === 'component-instance');
        if (instanceSources.length > SCENE_COMPONENT_LIMITS.instances || instanceSources.reduce((sum, node) => sum + doc.scene.components[node.definitionId]!.nodeIds.length, 0) > SCENE_COMPONENT_LIMITS.expandedParts) throw new SceneError('budget_exceeded', 'Component duplicate expansion exceeds limits');
      }
      const reserved = new Set<string>();
      const mapping = new Map(subtrees.flatMap(subtree => subtree.all).map(old => {
        const next = freshId(doc);
        if (reserved.has(next)) throw new SceneError('identity_reused', `Node identity ${next} was already allocated in this operation`);
        reserved.add(next);
        return [old, next];
      }));
      const assembly = (doc.version === 8 || doc.version === 9 || doc.version === 10) ? evaluateAssembly(doc) : undefined;
      for (const { id, all } of subtrees) {
        const transform = op.worldOffset === undefined ? undefined : translatedTransform(doc, id, op.worldOffset, 'world');
        for (const old of all) {
          const node = copy(nodes[old]!); node.parentId = node.parentId === null ? null : mapping.get(node.parentId) ?? node.parentId;
          if (assembly) node.transform = copy(resolveNodeTransform(doc, old, assembly));
          if (node.kind === 'asset-node') node.instanceId = mapping.get(node.instanceId)!;
          if (node.kind === 'boolean') node.operands = node.operands.map(input => mapping.get(input) ?? input) as [string, string];
          if (old === id) {
            if (transform) node.transform = copy(transform);
            // The schema counts Unicode code points, including non-BMP names.
            const suffix = ' 副本'; node.name = [...node.name].slice(0, 256 - [...suffix].length).join('') + suffix; node.order++;
          }
          nodes[mapping.get(old)!] = node;
          if (doc.version === 10 && doc.scene.clearanceZones.includes(old)) doc.scene.clearanceZones.push(mapping.get(old)!);
        }
      } break;
    }
    case 'group': {
      const ids = roots(doc, op.ids); ids.forEach(id => { ordinaryRoot(doc, id); assertEditable(doc, id); });
      ids.forEach(id => assertAssemblyTransformEditable(doc, id));
      const parentId = nodes[ids[0]!]!.parentId; parentAllowed(doc, parentId);
      if (ids.some(id => nodes[id]!.parentId !== parentId && (nodes[id]!.kind === 'boolean' || booleanDependents(doc, [id]).length))) throw new SceneError('boolean_reparent', 'Group Boolean inputs and results in their current parent before combining them with another coordinate system');
      if (doc.version === 7 || doc.version === 8 || doc.version === 9 || doc.version === 10) for (const definition of Object.values(doc.scene.components)) if (definition.nodeIds.some(id => ids.includes(id)) && (definition.nodeIds.some(id => !ids.includes(id)) || ids.some(id => nodes[id]!.parentId !== parentId))) throw new SceneError('component_reparent', 'Group all component sources together in their existing coordinate system');
      const id = freshId(doc, op.id); nodes[id] = { kind: 'group', name: op.name, parentId, order: Math.min(...ids.map(n => nodes[n]!.order)), visible: true, locked: false, transform: identityTransform() };
      for (const childId of ids) {
        // The new group is identity. Preserve exact local TRS for siblings,
        // especially source/result pairs whose geometric basis must not drift.
        if ((doc.version !== 6 && doc.version !== 7 && doc.version !== 8 && doc.version !== 9 && doc.version !== 10) || nodes[childId]!.parentId !== parentId) { const world = worldMatrix(doc, childId); nodes[childId]!.transform = localForParent(doc, world, id, childId); }
        nodes[childId]!.parentId = id;
      }
      break;
    }
    case 'reparent': {
      parentAllowed(doc, op.parentId);
      for (const id of roots(doc, op.ids)) {
        ordinaryRoot(doc, id); assertEditable(doc, id);
        if (nodes[id]!.parentId === op.parentId) continue;
        assertAssemblyTransformEditable(doc, id);
        if ((doc.version === 7 || doc.version === 8 || doc.version === 9 || doc.version === 10) && Object.values(doc.scene.components).some(definition => definition.nodeIds.includes(id))) throw new SceneError('component_reparent', 'Group the complete component source set before changing its parent coordinate system');
        if (nodes[id]!.kind === 'boolean' || booleanDependents(doc, [id]).length) throw new SceneError('boolean_reparent', 'Group the complete Boolean inputs and results before changing their parent coordinate system');
        if (op.parentId !== null && descendantsOf(doc, id).includes(op.parentId)) throw new SceneError('hierarchy_cycle', 'Cannot attach a node to its own subtree');
        const world = worldMatrix(doc, id); nodes[id]!.transform = localForParent(doc, world, op.parentId, id); nodes[id]!.parentId = op.parentId;
      } break;
    }
    case 'delete': {
      roots(doc, op.ids).forEach(id => assertAssemblyTransformEditable(doc, id));
      const deleting = new Set(roots(doc, op.ids).flatMap(id => descendantsOf(doc, id)));
      if ((doc.version === 7 || doc.version === 8 || doc.version === 9 || doc.version === 10) && Object.values(doc.scene.components).some(definition => definition.nodeIds.some(id => deleting.has(id)))) throw new SceneError('component_source_in_use', 'Delete or redirect definitions before deleting their source solids');
      if (booleanDependents(doc, [...deleting]).some(id => !deleting.has(id))) throw new SceneError('boolean_input_in_use', 'Delete or redirect Boolean results before deleting their input solids');
      for (const id of roots(doc, op.ids)) { ordinaryRoot(doc, id); assertEditable(doc, id); for (const child of descendantsOf(doc, id)) { delete nodes[child]; doc.scene.retiredNodeIds.push(child); } }
      if (doc.version === 10) doc.scene.clearanceZones = doc.scene.clearanceZones.filter(id => !deleting.has(id));
      // Deleted content no longer pins orphaned CAS assets or materials.
      const materialIds = new Set(Object.values(nodes).flatMap(n => n.kind === 'primitive' || n.kind === 'parametric-box' || n.kind === 'extrusion' || n.kind === 'revolve' || n.kind === 'boolean' ? [n.materialId] : []));
      const assetIds = new Set(Object.values(nodes).flatMap(n => n.kind === 'asset-instance' ? [n.assetId] : []));
      for (const id of Object.keys(materials)) if (!materialIds.has(id)) delete materials[id];
      for (const id of Object.keys(doc.scene.assets)) if (!assetIds.has(id)) delete doc.scene.assets[id];
      break;
    }
    case 'setClearanceZone': {
      if (doc.version !== 10) throw new SceneError('unsupported_format', 'Clearance zones require a space document');
      assertEditable(doc, op.id);
      if (op.enabled) { if (!doc.scene.clearanceZones.includes(op.id)) doc.scene.clearanceZones.push(op.id); }
      else doc.scene.clearanceZones = doc.scene.clearanceZones.filter(id => id !== op.id);
      break;
    }
    case 'saveView': {
      if (doc.version === 10) doc.scene.views[op.id] = copy(op.view);
      else { if (op.view.projection !== 'perspective') throw new SceneError('unsupported_format', 'Orthographic views require a space document'); doc.scene.views[op.id] = copy(op.view); }
      break;
    }
    case 'setEnvironment': Object.assign(doc.scene.environment, op.patch); break;
    case 'importAsset': {
      if (doc.scene.assets[op.assetId]) throw new SceneError('asset_exists', 'Asset ID already exists');
      for (const [id, node] of Object.entries(op.nodes)) {
        freshId(doc, id);
        if (node.kind !== 'asset-instance' && node.kind !== 'asset-node') throw new SceneError('invalid_asset_mapping', 'Asset import only accepts mapped asset nodes');
        if (node.kind === 'asset-instance') { if (node.assetId !== op.assetId) throw new SceneError('invalid_asset_mapping', 'Imported instance must reference imported asset'); parentAllowed(doc, node.parentId); }
      }
      doc.scene.assets[op.assetId] = { ...op.asset, metadata: copy(op.asset.metadata) };
      Object.assign(nodes, copy(op.nodes)); break;
    }
  }
}
export function applyOperations(document: SceneDocument, operations: readonly SceneOperation[], options: {
  readOnly?: boolean;
  /** Trusted callers may reject each attempted edit on the atomic working copy. Do not mutate it. */
  beforeOperation?: (candidate: SceneDocument, operation: SceneOperation) => void;
  /** Observes the same working copy after one edit; throwing still discards the entire batch. */
  afterOperation?: (candidate: SceneDocument, operation: SceneOperation) => void;
} = {}): OperationResult {
  if (options.readOnly) throw new SceneError('read_only', 'Document is read-only');
  const { snapshotBytes: initialSnapshotBytes } = validateDocumentGeometryWithBudget(document);
  if (document.version === 10) validateSpaceOperations(operations); else if (document.version === 9) validateMechanismOperations(operations); else if (document.version === 8) validateAssemblyOperations(operations); else if (document.version === 7) validateComponentOperations(operations); else if (document.version === 6) validateBooleanOperations(operations); else if (document.version === 5) validateConstraintOperations(operations); else if (document.version === 4) validateRevolveOperations(operations); else if (document.version === 3) validateSketchOperations(operations); else if (document.version === 2) validatePrototypeOperations(operations); else validateOperations(operations);
  // Clone once without repeating full plain-data descriptor reflection since `document` was just validated by `validateDocumentGeometryWithBudget` above (which validates schema + plain-data CBOR rules).
  const candidate = structuredClone(document);
  const componentImpact = new Set<string>();
  const applyTracked = (operation: SceneOperation): void => {
    options.beforeOperation?.(candidate, operation);
    if (operation.type === 'setClearanceZone') componentImpact.add(operation.id);
    for (const id of assemblyOperationImpact(candidate, operation)) { assertEditable(candidate, id); componentImpact.add(id); }
    componentOperationImpact(candidate, operation).forEach(id => componentImpact.add(id));
    applyOne(candidate, operation);
    for (const id of assemblyOperationImpact(candidate, operation)) { assertEditable(candidate, id); componentImpact.add(id); }
    componentOperationImpact(candidate, operation).forEach(id => componentImpact.add(id));
    options.afterOperation?.(candidate, operation);
  };
  const transformed = operations.flatMap(operation => operation.type === 'setTransform' || operation.type === 'translate' ? [operation.id] : []);
  assertNoBooleanDoubleTransform(document, transformed);
  if (operations.length && operations.every(operation => operation.type === 'translate' || operation.type === 'setTransform')) {
    let snapshotBytes = initialSnapshotBytes;
    for (const operation of operations) {
      const previousBytes = encodedSceneByteLength(requireNode(candidate, operation.id).transform, true);
      applyTracked(operation);
      const transform = candidate.scene.nodes[operation.id]!.transform, path = `$.scene.nodes.${operation.id}.transform`;
      validateSchema(transform, transformSchema, path); validateTransform(transform, path);
      // These operations only replace fixed-shape TRS values. Canonical CBOR
      // encodes them independently, so this exact delta also preserves every
      // intermediate snapshot limit, even if a later operation would shrink it.
      snapshotBytes += encodedSceneByteLength(transform, true) - previousBytes;
      if (snapshotBytes > SCENE_LIMITS.snapshotBytes) throw new SceneError('budget_exceeded', `snapshotBytes: ${snapshotBytes} exceeds ${SCENE_LIMITS.snapshotBytes}`);
    }
    const candidateHasBooleansOrComponents = candidate.version >= 6 && Object.values(candidate.scene.nodes).some(node => node.kind === 'boolean' || node.kind === 'component-instance');
    if (candidateHasBooleansOrComponents) {
      validateDocumentGeometryWithBudget(candidate, undefined, snapshotBytes);
    }
  } else if (operations.length && operations.every(operation => operation.type === 'duplicate')) {
    // Duplication only adds fresh nodes: it cannot overwrite/delete prior nodes,
    // change their visibility, or alter shared assets. All resource budgets are
    // monotone, and an invalid copied transform survives every later duplicate.
    // Each operation bounds node allocation before generating identities; one
    // final full validation therefore preserves rejection of intermediate states.
    for (const operation of operations) applyTracked(operation);
    validateDocument(candidate);
  } else {
    for (const operation of operations) { applyTracked(operation); validateDocument(candidate); }
  }
  assertNoBooleanDoubleTransform(candidate, transformed);
  const changed = !valuesEqual(document, candidate);
  const parameterChanges = document.version !== 1 && candidate.version !== 1
    ? [...new Set([...Object.keys(document.scene.parameters), ...Object.keys(candidate.scene.parameters)])].filter(id => !valuesEqual(document.scene.parameters[id], candidate.scene.parameters[id])) : [];
  const affected = new Set([...componentImpact, ...parameterDependents(document, parameterChanges), ...parameterDependents(candidate, parameterChanges)]);
  if (document.version !== 1 && document.version !== 2 && candidate.version !== 1 && candidate.version !== 2) {
    const sketches = [...new Set([...Object.keys(document.scene.sketches), ...Object.keys(candidate.scene.sketches)])].filter(id => !valuesEqual(document.scene.sketches[id], candidate.scene.sketches[id]) || ((document.version === 5 || document.version === 6 || document.version === 7 || document.version === 8 || document.version === 9 || document.version === 10) && (candidate.version === 5 || candidate.version === 6 || candidate.version === 7 || candidate.version === 8 || candidate.version === 9 || candidate.version === 10) && !valuesEqual(document.scene.sketchConstraints[id], candidate.scene.sketchConstraints[id])));
    for (const id of [...sketchDependents(document, sketches), ...sketchDependents(candidate, sketches)]) affected.add(id);
  }
  if (document.version >= 6) {
    const sourceChanges = [...new Set([...Object.keys(document.scene.nodes), ...Object.keys(candidate.scene.nodes)])].filter(id => !valuesEqual(geometrySource(document.scene.nodes[id]), geometrySource(candidate.scene.nodes[id])));
    for (const id of [...booleanDependents(document, sourceChanges), ...booleanDependents(candidate, sourceChanges)]) affected.add(id);
  }
  const changedIds = [...new Set([...Object.keys(document.scene.nodes), ...Object.keys(candidate.scene.nodes)])].filter(id => {
    if (affected.has(id)) return true;
    if (!valuesEqual(document.scene.nodes[id], candidate.scene.nodes[id])) return true;
    const n = candidate.scene.nodes[id]; return (n?.kind === 'primitive' || n?.kind === 'parametric-box' || n?.kind === 'extrusion' || n?.kind === 'revolve' || n?.kind === 'boolean') && !valuesEqual(document.scene.materials[n.materialId], candidate.scene.materials[n.materialId]);
  });
  return { document: candidate, changedIds, changed, summary: !changed ? [] : operations.map(op => `${op.type}: ${'id' in op ? op.id ?? '' : 'ids' in op ? op.ids.join(', ') : ''}`) };
}
/** Undo restores a previously validated session state, retaining the exact original node IDs. */
export class SceneHistory {
  #past: SceneDocument[] = []; #future: SceneDocument[] = [];
  constructor(public current: SceneDocument, readonly capacity = 100) { validateDocument(current); }
  apply(operations: SceneOperation[]): OperationResult {
    const result = applyOperations(this.current, operations);
    if (result.changed) { this.#past.push(this.current); if (this.#past.length > this.capacity) this.#past.shift(); this.current = result.document; this.#future = []; }
    return result;
  }
  get canUndo(): boolean { return this.#past.length > 0; }
  get canRedo(): boolean { return this.#future.length > 0; }
  undo(): SceneDocument { if (this.canUndo) { this.#future.push(this.current); this.current = this.#past.pop()!; } return this.current; }
  redo(): SceneDocument { if (this.canRedo) { this.#past.push(this.current); this.current = this.#future.pop()!; } return this.current; }
  reset(doc: SceneDocument): void { validateDocument(doc); this.current = doc; this.#past = []; this.#future = []; }
}
