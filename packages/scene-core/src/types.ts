import type { ArtifactResourceRef } from '@societas/blob-store-contracts';

export type Vec3 = [number, number, number];
export type Quaternion = [number, number, number, number];
export interface Transform { position: Vec3; rotation: Quaternion; scale: Vec3 }
export type Geometry =
  | { type: 'box'; width: number; height: number; depth: number }
  | { type: 'sphere'; radius: number }
  | { type: 'cylinder'; radiusTop: number; radiusBottom: number; height: number }
  | { type: 'plane'; width: number; height: number };
export type BoxGeometry = Extract<Geometry, { type: 'box' }>;
export type ExpressionTerm =
  | { type: 'literal'; value: number; unit: 'mm' | 'cm' | 'm' | 'scalar' }
  | { type: 'parameter'; id: string }
  | { type: 'add' | 'subtract' | 'multiply' | 'divide'; left: number; right: number };
/** A postorder expression tree: inputs point backwards; the last term is its root. */
export type ParameterExpression = ExpressionTerm[];
export interface LengthParameter { name: string; expression: ParameterExpression }
export interface BoxDimensions { width: ParameterExpression; height: ParameterExpression; depth: ParameterExpression }
export type SketchPoint = [ParameterExpression, ParameterExpression];
export type SketchPrimitive =
  | { type: 'line'; start: SketchPoint; end: SketchPoint }
  | { type: 'circle'; center: SketchPoint; radius: ParameterExpression }
  | { type: 'arc'; center: SketchPoint; radius: ParameterExpression; startAngle: number; sweepAngle: number };
/** Local coordinates are metres; axes are orthonormal, normal = xAxis × yAxis. */
export interface DatumPlane { origin: Vec3; xAxis: Vec3; yAxis: Vec3 }
/** Axis coordinates are in the sketch plane, in metres; direction has unit length. */
export interface RevolveAxis { origin: [number, number]; direction: [number, number] }
export interface Sketch {
  name: string; plane: DatumPlane; primitives: Record<string, SketchPrimitive>;
  outer: string[]; holes: string[][]; retiredPrimitiveIds: string[];
}
export interface SketchPointRef { primitiveId: string; point: 'start' | 'end' | 'center' }
export interface ConstructionLine { start: SketchPoint; end: SketchPoint }
/** All dimensions are signed SI projections; no nonlinear distance or tangent relation. */
export type SketchConstraint =
  | { type: 'coincident'; a: SketchPointRef; b: SketchPointRef }
  | { type: 'horizontal' | 'vertical'; lineId: string }
  | { type: 'fixed'; point: SketchPointRef; position: SketchPoint }
  | { type: 'coordinate'; point: SketchPointRef; axis: 'x' | 'y'; value: ParameterExpression }
  | { type: 'dimension'; from: SketchPointRef; to: SketchPointRef; axis: 'x' | 'y'; value: ParameterExpression }
  | { type: 'radius'; circleId: string; value: ParameterExpression }
  | { type: 'equal-projection'; firstLineId: string; secondLineId: string; axis: 'x' | 'y' }
  | { type: 'midpoint'; point: SketchPointRef; start: SketchPointRef; end: SketchPointRef };
export interface SketchConstraintSystem {
  constructionLines: Record<string, ConstructionLine>; retiredConstructionIds: string[];
  constraints: Record<string, SketchConstraint>; retiredConstraintIds: string[];
}
/** Transient triangulation. Never valid as a persisted primitive geometry. */
export interface MeshGeometry {
  type: 'mesh'; positions: number[]; indices: number[]; bounds: { min: Vec3; max: Vec3 };
  analyticArea: number; area: number; volume: number; analyticVolume: number;
  areaErrorBound: number; volumeErrorBound: number; maxChordError: number;
}
/** Boolean measurements describe the derived mesh, not an analytic CAD solid. */
export interface BooleanMeshGeometry {
  type: 'mesh'; measurement: 'mesh'; positions: number[]; indices: number[]; bounds: { min: Vec3; max: Vec3 };
  area: number; volume: number; quantizationDisplacement: number; quantizationVolumeDelta: number;
  edgeDeviation: number; planeDeviation: number;
}
export type GeneratedGeometry = MeshGeometry | BooleanMeshGeometry;
export interface Material { name: string; type: 'standard'; baseColor: string; roughness: number; metalness: number }
export type MaterialPatch = Partial<Pick<Material, 'baseColor' | 'roughness' | 'metalness'>>;
export interface Light { type: 'point' | 'directional' | 'spot'; color: string; intensityCandela: number; distance: number; castShadow?: boolean; angle?: number }
export interface NodeBase { name: string; parentId: string | null; order: number; visible: boolean; locked: boolean; transform: Transform }
export type LegacySceneNode = NodeBase & (
  | { kind: 'group' }
  | { kind: 'primitive'; geometry: Geometry; materialId: string }
  | { kind: 'light'; light: Light }
  | { kind: 'asset-instance'; assetId: string }
  | { kind: 'asset-node'; instanceId: string; sourceNodeIndex: number; materialOverride?: MaterialPatch }
);
export type ParametricBoxNode = NodeBase & { kind: 'parametric-box'; dimensions: BoxDimensions; materialId: string };
export type ExtrusionNode = NodeBase & { kind: 'extrusion'; sketchId: string; height: ParameterExpression; materialId: string };
/** angle is signed radians about the axis (right hand rule); segments divides that sweep. */
export type RevolveNode = NodeBase & { kind: 'revolve'; sketchId: string; axis: RevolveAxis; angle: number; segments: number; materialId: string };
export type BooleanOperation = 'union' | 'subtract' | 'intersect';
/** Both inputs and the result share a parent coordinate system. */
export type BooleanNode = NodeBase & { kind: 'boolean'; operation: BooleanOperation; operands: [string, string]; materialId: string };
/** Source local transforms define the component frame; source parents are not instanced. */
export interface ComponentDefinition { name: string; nodeIds: string[] }
export type ComponentInstanceNode = NodeBase & { kind: 'component-instance'; definitionId: string; materialOverride?: MaterialPatch };
/** A named rigid frame in a component definition's local coordinates; +X is the joint axis. */
export interface ComponentFrame { name: string; definitionId: string; origin: Vec3; rotation: Quaternion }
export interface JointEndpoint { instanceId: string; frameId: string }
/** SI metres. The child frame coincides with parent frame translated by q along its +X axis. */
export interface PrismaticJoint { type: 'prismatic'; name: string; parent: JointEndpoint; child: JointEndpoint; q: number; min: number; max: number }
/** Angles are radians around the parent frame's +X axis, using the right-hand rule. */
export interface RevoluteJoint { type: 'revolute'; name: string; parent: JointEndpoint; child: JointEndpoint; q: number; min: number; max: number }
export type MechanismJoint = PrismaticJoint | RevoluteJoint;
export type SceneNode = LegacySceneNode | ParametricBoxNode | ExtrusionNode | RevolveNode | BooleanNode | ComponentInstanceNode;
export interface SavedView { name: string; projection: 'perspective'; position: Vec3; target: Vec3; fovDegrees: number }
export interface OrthographicSavedView { name: string; projection: 'orthographic'; orientation: 'top' | 'front' | 'right'; target: Vec3; distance: number; verticalSpan: number }
export type AnySavedView = SavedView | OrthographicSavedView;
export interface Environment { background: string; ambientIntensity: number; exposure: number }
export interface GlbNodeMetadata { nodeIndex: number; parentNodeIndex: number | null; name: string; transform: Transform; triangleCount: number; meshIndex?: number; bounds?: { min: Vec3; max: Vec3 } }
export interface GlbMetadata { version: 1; sceneIndex: number; nodes: GlbNodeMetadata[]; triangleCount: number; textureBytes: number; maxTextureDimension: number }
export interface SceneAsset {
  name: string;
  /** Raw GLB checksum, independent of the storage service's CAS node/tree digest. */
  sha256: string;
  /** null only while local bytes await upload; persisted snapshots require a host-authorized Canvas resource reference. */
  blob: ArtifactResourceRef | null;
  contentType: 'model/gltf-binary'; byteLength: number; metadata: GlbMetadata;
}
export interface LegacySceneDocument {
  format: 'scene-document'; version: 1;
  scene: {
    unit: 'meter'; upAxis: 'Y'; nodes: Record<string, LegacySceneNode>; materials: Record<string, Material>;
    assets: Record<string, SceneAsset>; views: Record<string, SavedView>; environment: Environment; retiredNodeIds: string[];
  };
}
export interface PrototypeDocument {
  format: 'scene-document'; version: 2; algorithmVersion: 1;
  scene: Omit<LegacySceneDocument['scene'], 'nodes'> & {
    nodes: Record<string, SceneNode>; parameters: Record<string, LengthParameter>; retiredParameterIds: string[];
  };
}
export interface SketchDocument {
  format: 'scene-document'; version: 3; algorithmVersion: 1;
  scene: Omit<PrototypeDocument['scene'], 'nodes'> & {
    nodes: Record<string, SceneNode>; sketches: Record<string, Sketch>; retiredSketchIds: string[];
  };
}
export interface RevolveDocument {
  format: 'scene-document'; version: 4; algorithmVersion: 1;
  scene: SketchDocument['scene'];
}
export interface ConstraintDocument {
  format: 'scene-document'; version: 5; algorithmVersion: 1;
  scene: SketchDocument['scene'] & { sketchConstraints: Record<string, SketchConstraintSystem> };
}
export interface BooleanDocument {
  format: 'scene-document'; version: 6; algorithmVersion: 1;
  scene: ConstraintDocument['scene'];
}
export interface ComponentDocument {
  format: 'scene-document'; version: 7; algorithmVersion: 1;
  scene: BooleanDocument['scene'] & { components: Record<string, ComponentDefinition>; retiredComponentIds: string[] };
}
export interface AssemblyDocument {
  format: 'scene-document'; version: 8; algorithmVersion: 1;
  scene: ComponentDocument['scene'] & {
    componentFrames: Record<string, ComponentFrame>; retiredFrameIds: string[];
    fixedInstances: string[]; joints: Record<string, PrismaticJoint>; retiredJointIds: string[];
  };
}
export interface MechanismDocument {
  format: 'scene-document'; version: 9; algorithmVersion: 1;
  scene: Omit<AssemblyDocument['scene'], 'joints'> & { joints: Record<string, MechanismJoint> };
}
export interface SpaceDocument {
  format: 'scene-document'; version: 10; algorithmVersion: 1;
  scene: Omit<MechanismDocument['scene'], 'views'> & { views: Record<string, AnySavedView>; clearanceZones: string[] };
}
export type SceneDocument = LegacySceneDocument | PrototypeDocument | SketchDocument | RevolveDocument | ConstraintDocument | BooleanDocument | ComponentDocument | AssemblyDocument | MechanismDocument | SpaceDocument;
export type SceneOperation =
  | { type: 'createNode'; id: string; node: SceneNode; material?: Material }
  | { type: 'setTransform'; id: string; transform: Partial<Transform> }
  | { type: 'translate'; id: string; delta: Vec3; space: 'world' | 'local' }
  | { type: 'updateNode'; id: string; patch: Partial<Pick<NodeBase, 'name' | 'visible' | 'locked'>> }
  | { type: 'setGeometry'; id: string; geometry: Geometry }
  | { type: 'setParameter'; id: string; parameter: LengthParameter }
  | { type: 'deleteParameter'; id: string }
  | { type: 'setParametricBox'; id: string; dimensions: BoxDimensions }
  | { type: 'setSketch'; id: string; sketch: Sketch }
  | { type: 'deleteSketch'; id: string }
  | { type: 'setExtrusion'; id: string; sketchId: string; height: ParameterExpression }
  | { type: 'setRevolve'; id: string; sketchId: string; axis: RevolveAxis; angle: number; segments: number }
  | { type: 'setSketchConstraints'; sketchId: string; system: SketchConstraintSystem; sketch?: Sketch }
  | { type: 'setBoolean'; id: string; operation: BooleanOperation; operands: [string, string] }
  | { type: 'setComponent'; id: string; component: ComponentDefinition }
  | { type: 'deleteComponent'; id: string }
  | { type: 'setComponentInstance'; id: string; definitionId: string; materialOverride?: MaterialPatch | null }
  | { type: 'makeComponentIndependent'; id: string }
  | { type: 'setComponentFrame'; id: string; frame: ComponentFrame }
  | { type: 'deleteComponentFrame'; id: string }
  | { type: 'setAssemblyFixed'; id: string; fixed: boolean }
  | { type: 'setPrismaticJoint'; id: string; joint: PrismaticJoint }
  | { type: 'setRevoluteJoint'; id: string; joint: RevoluteJoint }
  | { type: 'setJointPosition'; id: string; q: number }
  | { type: 'deleteJoint'; id: string }
  | { type: 'setMaterial'; ids: string[]; patch: MaterialPatch }
  | { type: 'updateSharedMaterial'; materialId: string; patch: MaterialPatch }
  | { type: 'setLight'; id: string; light: Light }
  | { type: 'duplicate'; ids: string[]; worldOffset?: Vec3 }
  | { type: 'group'; ids: string[]; name: string; id?: string }
  | { type: 'reparent'; ids: string[]; parentId: string | null }
  | { type: 'delete'; ids: string[] }
  | { type: 'saveView'; id: string; view: AnySavedView }
  | { type: 'setClearanceZone'; id: string; enabled: boolean }
  | { type: 'setEnvironment'; patch: Partial<Environment> }
  | { type: 'importAsset'; assetId: string; asset: SceneAsset; nodes: Record<string, SceneNode> };
export interface OperationResult { document: SceneDocument; changedIds: string[]; summary: string[]; changed: boolean }
export interface SceneLocationPayload { nodeId: string; localPoint?: Vec3; view?: SavedView }
export interface SceneBudget { nodes: number; triangles: number; assetBytes: number; textureBytes: number; lights: number; shadowLights: number; snapshotBytes: number }
export class SceneError extends Error {
  constructor(public readonly code: string, message: string, public readonly path = '$') {
    super(`${path}: ${message}`); this.name = 'SceneError';
  }
}
/** Machine-readable scene-wide budget identity, without parsing diagnostic text. */
export class SceneBudgetError extends SceneError {
  constructor(public readonly budgetKey: keyof SceneBudget, measured: number) {
    super('budget_exceeded', `${budgetKey}: ${measured} exceeds ${SCENE_LIMITS[budgetKey]}`);
  }
}
export const SCENE_LIMITS = Object.freeze({ nodes: 500, triangles: 200_000, assetBytes: 12 * 1024 * 1024, glbBytes: 8 * 1024 * 1024, textureDimension: 2048, textureBytes: 64 * 1024 * 1024, lights: 4, shadowLights: 1, snapshotBytes: 1024 * 1024, downloadBytes: 16 * 1024 * 1024, draftBytes: 8 * 1024 * 1024, operations: 500 });
/** Fixed tessellation is part of format version 1, shared by budgets and renderer. */
export const GEOMETRY_SEGMENTS = Object.freeze({ sphereWidth: 32, sphereHeight: 16, cylinderRadial: 32 });
/** Fixed limits and SI dimension range for prototype algorithm version 1. */
export const SCENE_PARAMETER_LIMITS = Object.freeze({ parameters: 128, boxes: 64, terms: 64, dependencyDepth: 32, expressionDepth: 32, steps: 2048, expressionText: 8192, minDimension: 1e-5, maxDimension: 1e4 });
/** Algorithm 1 limits include unused sketches and invisible extrusion consumers. */
export const SCENE_SKETCH_LIMITS = Object.freeze({ sketches: 32, primitivesPerSketch: 128, primitives: 512, holes: 16, extrusions: 64, circleSegments: 256, verticesPerSketch: 4096, sourceVertices: 16384, meshTriangles: 65536, coordinate: 1e4, tolerance: 1e-9 });
/** All generated meshes share the sketch triangle budget, including hidden consumers. */
export const SCENE_REVOLVE_LIMITS = Object.freeze({ revolves: 64, segments: 256, meshVertices: 65536 });
/** Dense SVD work is bounded separately from derived mesh and expression budgets. */
export const SCENE_CONSTRAINT_LIMITS = Object.freeze({ variablesPerSketch: 128, equationsPerSketch: 256, constraintsPerSketch: 128, constructionLinesPerSketch: 32, variables: 512, equations: 1024, matrixEntries: 65536, svdSweeps: 64, svdWork: 20_000_000 });
/** Graph limits supplement the kernel's cumulative work and allocation budgets. */
export const SCENE_BOOLEAN_LIMITS = Object.freeze({ features: 32, dependencyDepth: 16 });
/** Expansion is counted even for hidden instances; definitions cannot contain instances. */
export const SCENE_COMPONENT_LIMITS = Object.freeze({ definitions: 64, sourcesPerDefinition: 32, instances: 256, expandedParts: 1024 });
/** A bounded grounded forest of analytic one-DOF joints, not a general constraint solver. */
export const SCENE_ASSEMBLY_LIMITS = Object.freeze({ frames: 128, joints: 64, dependencyDepth: 32, coordinate: 1e4 });
/** Format 9 retains the assembly budgets; each angular coordinate is bounded without wrapping. */
export const SCENE_MECHANISM_LIMITS = Object.freeze({ angle: 2 * Math.PI });
/** Camera extent bounds are SI metres; v1-v9 perspective contracts are unchanged. */
export const SCENE_SPACE_LIMITS = Object.freeze({ minViewExtent: 1e-6, maxViewExtent: 1e4 });
export const SCENE_CONTRACT_IDX = 0;
export const SCENE_NODE_LOCATION = 'scene-node';
export const identityTransform = (): Transform => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
export const newId = (): string => crypto.randomUUID();
