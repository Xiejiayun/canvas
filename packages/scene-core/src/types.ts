import type { ArtifactResourceRef } from '@societas/blob-store-contracts';

export type Vec3 = [number, number, number];
export type Quaternion = [number, number, number, number];
export interface Transform { position: Vec3; rotation: Quaternion; scale: Vec3 }
export type Geometry =
  | { type: 'box'; width: number; height: number; depth: number }
  | { type: 'sphere'; radius: number }
  | { type: 'cylinder'; radiusTop: number; radiusBottom: number; height: number }
  | { type: 'plane'; width: number; height: number };
export interface Material { name: string; type: 'standard'; baseColor: string; roughness: number; metalness: number }
export type MaterialPatch = Partial<Pick<Material, 'baseColor' | 'roughness' | 'metalness'>>;
export interface Light { type: 'point' | 'directional' | 'spot'; color: string; intensityCandela: number; distance: number; castShadow?: boolean; angle?: number }
export interface NodeBase { name: string; parentId: string | null; order: number; visible: boolean; locked: boolean; transform: Transform }
export type SceneNode = NodeBase & (
  | { kind: 'group' }
  | { kind: 'primitive'; geometry: Geometry; materialId: string }
  | { kind: 'light'; light: Light }
  | { kind: 'asset-instance'; assetId: string }
  | { kind: 'asset-node'; instanceId: string; sourceNodeIndex: number; materialOverride?: MaterialPatch }
);
export interface SavedView { name: string; projection: 'perspective'; position: Vec3; target: Vec3; fovDegrees: number }
export interface Environment { background: string; ambientIntensity: number; exposure: number }
export interface GlbNodeMetadata { nodeIndex: number; parentNodeIndex: number | null; name: string; transform: Transform; triangleCount: number; meshIndex?: number; bounds?: { min: Vec3; max: Vec3 } }
export interface GlbMetadata { version: 1; sceneIndex: number; nodes: GlbNodeMetadata[]; triangleCount: number; textureBytes: number; maxTextureDimension: number }
export interface SceneAsset {
  name: string;
  /** Raw GLB checksum, distinct from the host's scoped storage reference. */
  sha256: string;
  /** null only while local bytes await upload; the host authorizes every persisted resource reference. */
  blob: ArtifactResourceRef | null;
  contentType: 'model/gltf-binary'; byteLength: number; metadata: GlbMetadata;
}
export interface SceneDocument {
  format: 'scene-document'; version: 1;
  scene: {
    unit: 'meter'; upAxis: 'Y'; nodes: Record<string, SceneNode>; materials: Record<string, Material>;
    assets: Record<string, SceneAsset>; views: Record<string, SavedView>; environment: Environment; retiredNodeIds: string[];
  };
}
export type SceneOperation =
  | { type: 'createNode'; id: string; node: SceneNode; material?: Material }
  | { type: 'setTransform'; id: string; transform: Partial<Transform> }
  | { type: 'translate'; id: string; delta: Vec3; space: 'world' | 'local' }
  | { type: 'updateNode'; id: string; patch: Partial<Pick<NodeBase, 'name' | 'visible' | 'locked'>> }
  | { type: 'setGeometry'; id: string; geometry: Geometry }
  | { type: 'setMaterial'; ids: string[]; patch: MaterialPatch }
  | { type: 'updateSharedMaterial'; materialId: string; patch: MaterialPatch }
  | { type: 'setLight'; id: string; light: Light }
  | { type: 'duplicate'; ids: string[] }
  | { type: 'group'; ids: string[]; name: string; id?: string }
  | { type: 'reparent'; ids: string[]; parentId: string | null }
  | { type: 'delete'; ids: string[] }
  | { type: 'saveView'; id: string; view: SavedView }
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
export const SCENE_LIMITS = Object.freeze({ nodes: 500, triangles: 200_000, assetBytes: 12 * 1024 * 1024, glbBytes: 8 * 1024 * 1024, textureDimension: 2048, textureBytes: 64 * 1024 * 1024, lights: 4, shadowLights: 1, snapshotBytes: 1024 * 1024, downloadBytes: 16 * 1024 * 1024, draftBytes: 8 * 1024 * 1024, operations: 500 });
/** Fixed tessellation is part of format version 1, shared by budgets and renderer. */
export const GEOMETRY_SEGMENTS = Object.freeze({ sphereWidth: 32, sphereHeight: 16, cylinderRadial: 32 });
export const SCENE_CONTRACT_IDX = 0;
export const SCENE_NODE_LOCATION = 'scene-node';
export const identityTransform = (): Transform => ({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1] });
export const newId = (): string => crypto.randomUUID();
