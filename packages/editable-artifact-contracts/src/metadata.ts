import type { ArtifactClientCapabilities, ArtifactKind } from "./contracts.js";

/** Lightweight browser entry point: importing metadata never loads domain engines. */
export const ARTIFACT_METADATA = Object.freeze({
  ui: { label: "App", boardElementType: "ui", schemaVersion: 1 },
  html: { label: "App", boardElementType: "ui", schemaVersion: 1 },
  diagram: { label: "Diagram", boardElementType: "diagram", schemaVersion: 1 },
  blank: { label: "Blank", boardElementType: "ui", schemaVersion: 1 },
  poster: { label: "Poster", boardElementType: "poster", schemaVersion: 1 },
  scene: { label: "Scene", boardElementType: "model3d", schemaVersion: 1 },
} as const);

export const ARTIFACT_KINDS = Object.freeze(Object.keys(ARTIFACT_METADATA) as ArtifactKind[]);
export const ARTIFACT_CLIENT_CAPABILITIES: ArtifactClientCapabilities = Object.freeze({
  protocolVersion: 1,
  documentVersions: Object.freeze(Object.fromEntries(ARTIFACT_KINDS.map(kind => [kind, Object.freeze([1])]))),
  sceneContentVersions: Object.freeze([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
});

export function isArtifactKind(value: unknown): value is ArtifactKind {
  return typeof value === "string" && Object.hasOwn(ARTIFACT_METADATA, value);
}

export type NativeGenerationKind = "poster" | "scene";
/** Shared by generation placement and browser layout reservations. */
export function nativeGenerationSize(kind: NativeGenerationKind): { width: number; height: number } {
  return kind === "poster" ? { width: 540, height: 720 } : { width: 960, height: 640 };
}

export function isNativeGenerationKind(value: unknown): value is NativeGenerationKind {
  return value === "poster" || value === "scene";
}

/** Recognize the requested deliverable, before falling back to a generic diagram. */
export function nativeKindForIntent(intent: string): NativeGenerationKind | undefined {
  // An App about posters or 3D models is still an App. A 3D-styled poster is a Poster.
  if (/网站|网页|小程序|移动端|仪表盘|\b(?:app|website|webpage|dashboard|ui|interface)\b/i.test(intent)) return undefined;
  if (/海报|招贴|宣传单|\b(?:posters?|flyers?)\b/i.test(intent)) return "poster";
  if (/3\s*d|三维|立体|参数化(?:建模|模型|实体|零件|支架)|机械(?:装配|模型|零件|机构)|(?:装配|机构|空间)(?:建模|模型)|布尔建模|旋转体|户型(?:图|模型|空间)|空间布局模型|产品建模|实体模型|(?:桌面|产品|工业|家具|音箱|耳机|建筑|室内|房间|展厅)(?:[^。！？\n]{0,16})(?:建模|实体模型|三维模型|立体模型)|(?:桌面|家具|音箱|耳机|建筑体量|建筑沙盘|室内空间)(?:[^。！？\n]{0,12})模型|\b(?:3-dimensional|three-dimensional|3d\s+model|scene|glb|gltf|cad|stl|parametric\s+(?:model|solid|part|bracket)|mechanical\s+(?:assembly|model|part)|(?:assembly|mechanism)\s+model|(?:extruded|revolved)\s+(?:solid|part)|spatial\s+(?:layout|model)|floor\s*plan\s+model|architectural\s+(?:model|massing)|room\s+layout\s+model|product\s+(?:model|modeling)|clearance\s+analysis)\b/i.test(intent)) return "scene";
  return undefined;
}
