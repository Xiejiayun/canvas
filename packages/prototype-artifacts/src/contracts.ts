import type { ID, ISODateTime } from "@societas/board-schema";
import type { DiagramNodeType, DiagramType } from "./diagram-types.js";

export type UiPrototypePreset = "mobile" | "web";
export type PrototypeArtifactKind = "ui" | "diagram" | "blank";
export type PrototypeRevisionStatus = "draft" | "kept";

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface UiNodeBase extends Point, Size {
  id: ID;
  type: string;
  parentId?: ID;
}

export interface UiContainerNode extends UiNodeBase {
  type: "container";
  layout: "free" | "horizontal" | "vertical";
  childIds: ID[];
  fill?: string;
  gap?: number;
  padding?: number;
}

export interface UiTextNode extends UiNodeBase {
  type: "text";
  text: string;
  fontSize: number;
  color?: string;
}

export interface UiButtonNode extends UiNodeBase {
  type: "button";
  label: string;
  navigateToPageId?: ID;
}

export interface UiInputNode extends UiNodeBase {
  type: "input";
  placeholder: string;
}

export interface UiImageNode extends UiNodeBase {
  type: "image";
  alt: string;
  assetId?: ID;
}

export type UiNode =
  | UiContainerNode
  | UiTextNode
  | UiButtonNode
  | UiInputNode
  | UiImageNode;

export interface UiPage extends Size {
  id: ID;
  name: string;
  rootNodeIds: ID[];
  nodes: Record<ID, UiNode>;
}

export interface UiPrototypeDocument {
  schemaVersion: 1;
  kind: "ui";
  prototypeId: ID;
  name: string;
  preset: UiPrototypePreset;
  defaultViewport: Size;
  pageOrder: ID[];
  pages: Record<ID, UiPage>;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface DiagramNode extends Point, Size {
  id: ID;
  type: DiagramNodeType;
  label: string;
}

export interface DiagramEdge {
  id: ID;
  sourceNodeId: ID;
  targetNodeId: ID;
  kind: "association" | "flow" | "message" | "dependency";
  label?: string;
}

export interface DiagramPrototypeDocument {
  schemaVersion: 1;
  kind: "diagram";
  prototypeId: ID;
  name: string;
  diagramType: DiagramType;
  nodeOrder: ID[];
  nodes: Record<ID, DiagramNode>;
  edgeOrder: ID[];
  edges: Record<ID, DiagramEdge>;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export interface BlankPrototypeDocument {
  schemaVersion: 1;
  kind: "blank";
  prototypeId: ID;
  name: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export type PrototypeArtifactDocument =
  | UiPrototypeDocument
  | DiagramPrototypeDocument
  | BlankPrototypeDocument;

export interface PrototypeVariantLineage {
  branchId: ID;
  baseArtifactRevisionId: ID;
  baseContentHash: string;
  modelRoute: {
    providerId: ID;
    modelId: ID;
    displayName: string;
  };
}

export interface PrototypeArtifactRevisionRecord {
  revisionId: ID;
  artifactId: ID;
  projectId: ID;
  revisionNumber: number;
  parentRevisionId?: ID;
  restoredFromRevisionId?: ID;
  variant?: PrototypeVariantLineage;
  status: PrototypeRevisionStatus;
  document: PrototypeArtifactDocument;
  contentHash: string;
  createdBy: ID;
  createdAt: ISODateTime;
}

export interface PrototypeArtifactRecord {
  artifactId: ID;
  projectId: ID;
  kind: PrototypeArtifactKind;
  currentRevisionId: ID;
  createdBy: ID;
  createdAt: ISODateTime;
  deletedAt?: ISODateTime;
}

export type { ID, ISODateTime } from "@societas/board-schema";
export type { DiagramNodeType, DiagramType } from "./diagram-types.js";
