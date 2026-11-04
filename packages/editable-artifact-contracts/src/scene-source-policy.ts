// Adapted from Scene 3557e637 scene-operator/source-policy.ts; Canvas supplies the trusted selection.
import {
  assertEditable, assemblyDependents, assemblyOperationImpact, booleanDependents, componentDependents,
  constraintExpressions, descendantsOf, parameterDependents, sketchDependents, sketchExpressions, SceneError,
  type ParameterExpression, type SceneDocument, type SceneOperation,
} from '@societas/scene-core';

export type SourceKind = 'parameters' | 'sketches' | 'components' | 'frames' | 'joints';
type SharedSourceKind = Exclude<SourceKind, 'joints'> | 'materials';
type SourceRef = { kind: SharedSourceKind; id: string };

export function sourceRecords(document: SceneDocument, source: SourceKind | 'materials'): Record<string, unknown> {
  const key = source === 'frames' ? 'componentFrames' : source;
  return key in document.scene ? (document.scene as unknown as Record<string, Record<string, unknown>>)[key]! : {};
}

/** Includes hidden and geometrically unchanged consumers, rather than comparing final meshes. */
export function sourceConsumers(document: SceneDocument, source: SourceKind | 'materials', id: string): string[] {
  if (source === 'parameters') return parameterDependents(document, [id]);
  if (source === 'sketches') return sketchDependents(document, [id]);
  if (source === 'materials') {
    const direct = Object.entries(document.scene.nodes).filter(([, node]) => 'materialId' in node && node.materialId === id).map(([id]) => id);
    return [...new Set([...direct, ...componentDependents(document, direct, { includeBoolean: false })])];
  }
  if (source === 'joints') return assemblyOperationImpact(document, { type: 'deleteJoint', id });
  if (source === 'frames') {
    if (!('componentFrames' in document.scene)) return [];
    const frame = document.scene.componentFrames[id];
    // A named frame belongs to its shared definition even before a joint uses it.
    return [...new Set([
      ...(frame ? sourceConsumers(document, 'components', frame.definitionId) : []),
      ...assemblyOperationImpact(document, { type: 'deleteComponentFrame', id }),
    ])];
  }
  return Object.entries(document.scene.nodes).filter(([, node]) => node.kind === 'component-instance' && node.definitionId === id).map(([id]) => id);
}

function editedSource(operation: SceneOperation): SourceRef | undefined {
  switch (operation.type) {
    case 'setParameter': case 'deleteParameter': return { kind: 'parameters', id: operation.id };
    case 'setSketch': case 'deleteSketch': return { kind: 'sketches', id: operation.id };
    case 'setSketchConstraints': return { kind: 'sketches', id: operation.sketchId };
    case 'setComponent': case 'deleteComponent': return { kind: 'components', id: operation.id };
    case 'setComponentFrame': case 'deleteComponentFrame': return { kind: 'frames', id: operation.id };
    case 'updateSharedMaterial': return { kind: 'materials', id: operation.materialId };
  }
}

/** Reverse source references matter even when an intermediate named source has no node consumers. */
function affectedSources(document: SceneDocument, operation: SceneOperation): SourceRef[] {
  const edited = editedSource(operation), sources = edited ? [edited] : [];
  let nodeIds: string[] = [];
  if (edited?.kind === 'parameters' && document.version !== 1) {
    const parameters = new Set([edited.id]);
    const uses = (expression: ParameterExpression) => expression.some(term => term.type === 'parameter' && parameters.has(term.id));
    let grew = true;
    while (grew) {
      grew = false;
      for (const [id, parameter] of Object.entries(document.scene.parameters)) if (!parameters.has(id) && uses(parameter.expression)) {
        parameters.add(id); sources.push({ kind: 'parameters', id }); grew = true;
      }
    }
    if ('sketches' in document.scene) for (const [id, sketch] of Object.entries(document.scene.sketches)) {
      const system = 'sketchConstraints' in document.scene ? document.scene.sketchConstraints[id] : undefined;
      if ([...sketchExpressions(sketch), ...(system ? constraintExpressions(system) : [])].some(uses)) sources.push({ kind: 'sketches', id });
    }
  }
  if (edited) nodeIds = sourceConsumers(document, edited.kind, edited.id);
  switch (operation.type) {
    case 'setTransform': case 'translate': case 'setGeometry': case 'setParametricBox': case 'setExtrusion': case 'setRevolve': case 'setBoolean':
      nodeIds = [operation.id, ...booleanDependents(document, [operation.id])]; break;
    case 'setMaterial': nodeIds = operation.ids.flatMap(id => descendantsOf(document, id)); break;
  }
  if ('components' in document.scene) {
    const nodes = new Set(nodeIds);
    for (const [id, definition] of Object.entries(document.scene.components)) if (definition.nodeIds.some(id => nodes.has(id))) sources.push({ kind: 'components', id });
  }
  return sources;
}

export function assertModelOperation(document: SceneDocument, operation: SceneOperation): void {
  if (operation.type === 'importAsset') throw new SceneError('model_asset_import_denied', 'Import verified GLB assets through the Canvas editor; model output cannot grant resource access');
  if (operation.type === 'updateNode' && operation.patch.locked === false) throw new SceneError('model_unlock_denied', 'Unlock the object explicitly in the editor');
  if (operation.type === 'setGeometry' && ['parametric-box', 'extrusion', 'revolve', 'boolean', 'component-instance'].includes(document.scene.nodes[operation.id]?.kind ?? '')) {
    throw new SceneError('model_parameter_edit_denied', 'Use typed source operations for parameter-driven geometry; do not replace its source with baked geometry');
  }
  if (operation.type === 'setClearanceZone' || operation.type === 'saveView' && (operation.view.projection === 'orthographic' || document.version === 10 && document.scene.views[operation.id]?.projection === 'orthographic')) {
    throw new SceneError('model_spatial_edit_denied', 'Edit clearance roles and orthographic views through the editor');
  }
}

/** All grants are batch-local. The caller publishes allowedIds only after core validation and finish succeed. */
export function createSourcePolicy(baseline: SceneDocument, allowed: ReadonlySet<string> | null, trustedImports: readonly Extract<SceneOperation, { type: 'importAsset' }>[] = []) {
  // Only in-process compiler objects carry this batch-local capability. JSON
  // copies and model-provided imports cannot acquire it by reproducing fields.
  const admittedImports = new Set(trustedImports);
  const allowedIds = allowed === null ? null : new Set(allowed);
  const pendingSources = new Map<string, SourceRef>();
  let beforeNodeIds = new Set<string>();
  const requireAllowed = (id: string): void => {
    if (allowedIds !== null && !allowedIds.has(id)) throw new SceneError('outside_selection_scope', `An edit changed an unselected node ${id} outside the selected Canvas subtree`);
  };
  const protect = (document: SceneDocument, ids: readonly string[]): void => {
    for (const id of new Set(ids)) {
      requireAllowed(id);
      if (document.scene.nodes[id]) assertEditable(document, id);
    }
  };
  const authorize = (document: SceneDocument, operation: SceneOperation): void => {
    if (!admittedImports.has(operation as Extract<SceneOperation, { type: 'importAsset' }>)) assertModelOperation(document, operation);
    const sources = new Map([...affectedSources(baseline, operation), ...affectedSources(document, operation)].map(source => [`${source.kind}:${source.id}`, source]));
    for (const source of sources.values()) {
      const initialConsumers = sourceConsumers(baseline, source.kind, source.id);
      if (allowedIds !== null && Object.hasOwn(sourceRecords(baseline, source.kind), source.id) && !initialConsumers.length) {
        throw new SceneError('outside_selection_scope', `Existing unconsumed ${source.kind} source ${source.id} requires a document scope`);
      }
      protect(document, [...initialConsumers, ...sourceConsumers(document, source.kind, source.id)]);
      if (!Object.hasOwn(sourceRecords(baseline, source.kind), source.id)) pendingSources.set(`${source.kind}:${source.id}`, source);
    }
    protect(document, assemblyOperationImpact(document, operation));
    const shape = (id: string): void => protect(document, [id, ...booleanDependents(document, [id]), ...componentDependents(document, [id])]);
    switch (operation.type) {
      case 'setTransform': case 'translate':
        shape(operation.id); protect(document, assemblyDependents(document, [operation.id])); break;
      case 'setGeometry': case 'setParametricBox': case 'setExtrusion': case 'setRevolve': case 'setBoolean':
        shape(operation.id); break;
      case 'setMaterial': {
        const ids = operation.ids.flatMap(id => descendantsOf(document, id));
        protect(document, [...ids, ...componentDependents(document, ids, { includeBoolean: false })]); break;
      }
      case 'updateNode': case 'setLight': case 'setComponentInstance': case 'makeComponentIndependent':
        requireAllowed(operation.id); break;
      case 'duplicate': case 'group': case 'reparent': case 'delete':
        operation.ids.forEach(requireAllowed);
        if (operation.type === 'reparent' && operation.parentId !== null) requireAllowed(operation.parentId);
        break;
      case 'createNode':
        if (allowedIds !== null) {
          if (operation.node.parentId === null) throw new SceneError('outside_selection_scope', 'New nodes for an selection edit must be children of that selected subtree');
          requireAllowed(operation.node.parentId);
        }
        break;
      case 'importAsset':
        // The caller grants only the exact compiler result, after its independent
        // provenance check. Every external parent still obeys normal scope/locks.
        for (const node of Object.values(operation.nodes)) if (node.kind === 'asset-instance') {
          if (allowedIds !== null && node.parentId === null) throw new SceneError('outside_selection_scope', 'New assets for an selection edit must be children of that selected subtree');
          // Core parentAllowed checks the parent and its ancestors. A protected
          // sibling is unchanged by adding another child and need not be editable.
          if (node.parentId !== null && !Object.hasOwn(operation.nodes, node.parentId)) requireAllowed(node.parentId);
        }
        break;
      case 'saveView': case 'setEnvironment':
        if (allowedIds !== null) throw new SceneError('outside_selection_scope', 'A selection edit cannot change shared Scene state; use document scope');
        break;
    }
  };
  return {
    allowedIds,
    beforeOperation(document: SceneDocument, operation: SceneOperation): void {
      beforeNodeIds = new Set(Object.keys(document.scene.nodes));
      authorize(document, operation);
    },
    afterOperation(document: SceneDocument, operation: SceneOperation): void {
      // Only IDs actually created by core gain permission, including duplicate
      // and make-independent random IDs. Failed/colliding creation grants nothing.
      if (allowedIds !== null) for (const id of Object.keys(document.scene.nodes)) if (!beforeNodeIds.has(id)) allowedIds.add(id);
      authorize(document, operation);
    },
    finish(document: SceneDocument): void {
      if (allowedIds === null) return;
      for (const { kind, id } of pendingSources.values()) {
        if (!Object.hasOwn(sourceRecords(document, kind), id)) continue;
        const consumers = sourceConsumers(document, kind, id);
        if (!consumers.length) throw new SceneError('outside_selection_scope', `New ${kind} source ${id} must be consumed by an authorized node in this batch`);
        // Locks were checked when edits/bindings occurred. A later deliberate
        // lock does not invalidate already-authorized source creation.
        consumers.forEach(requireAllowed);
      }
    },
  };
}
