import type { ID, ISODateTime } from "@societas/board-schema";
import type { DiagramNodeType, DiagramType } from "./diagram-types.js";

export type UiPrototypePreset = "mobile" | "web";
export type HtmlAppPurpose = "design" | "prototype";
export type PrototypeArtifactKind = "ui" | "html" | "diagram" | "blank";
export type PrototypeRevisionStatus = "draft" | "kept";

/** User-requested textual deliverables retained with an immutable Canvas revision. */
export interface GeneratedSourceFile {
  path: string;
  content: string;
}

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

/** Immutable, resolved design context carried with a prototype revision. */
export interface UiExperience {
  version: 1;
  platform: "web" | "mobile-web" | "ios" | "android";
  layout: "fixed" | "responsive";
  language?: string;
  designSystemRevisionId?: ID;
  tokens: Record<string, string | number>;
  brief: {
    originalPrompt: string;
    audience: string;
    primaryTask: string;
    artDirection: string;
    assumptions: string[];
  };
  flows: { name: string; entryPageId: ID; completionPageId: ID }[];
  initialState?: Record<string, string>;
}

/** Color and font strings may refer to an experience token with token:<name>. */
export interface UiPresentation {
  background?: string;
  color?: string;
  borderColor?: string;
  radius?: number;
  fontSize?: number;
  fontFamily?: string;
  fontWeight?: number;
  lineHeight?: number;
  align?: "left" | "center" | "right";
}

export type UiAction =
  | { type: "back" }
  | { type: "reset"; formId?: ID }
  | { type: "set-state"; key: string; value: string }
  | { type: "submit"; formId: ID; successPageId: ID };

export interface UiVisibility {
  key: string;
  /** includes matches the state's query within value, case-insensitively. Empty queries match. */
  operator: "equals" | "not-equals" | "includes";
  value: string;
}

export interface UiNodeBase extends Point, Size {
  id: ID;
  type: string;
  parentId?: ID;
  presentation?: UiPresentation;
  visibleWhen?: UiVisibility;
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
  action?: UiAction;
}

export interface UiInputNode extends UiNodeBase {
  type: "input";
  placeholder: string;
  label?: string;
  inputType?: "text" | "email" | "tel" | "date" | "number" | "search" | "select";
  fieldName?: string;
  formId?: ID;
  required?: boolean;
  helpText?: string;
  options?: { value: string; label: string }[];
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
  state?: "normal" | "loading" | "empty" | "error" | "success";
}

export interface UiPrototypeDocument {
  sourceFiles?: GeneratedSourceFile[];
  schemaVersion: 1;
  kind: "ui";
  prototypeId: ID;
  name: string;
  preset: UiPrototypePreset;
  defaultViewport: Size;
  /** Explicit preview device; absent on legacy documents and unframed canvases. */
  deviceFrame?: string;
  pageOrder: ID[];
  pages: Record<ID, UiPage>;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  /** Absent on legacy documents, whose authored coordinates remain fixed. */
  experience?: UiExperience;
}

/** Canonical, portable browser source. Rendering never replaces these original files. */
export interface HtmlPrototypeDocument {
  schemaVersion: 1;
  kind: "html";
  prototypeId: ID;
  name: string;
  preset: UiPrototypePreset;
  /** Optional on older documents; generation may produce page designs or an interactive prototype. */
  purpose?: HtmlAppPurpose;
  defaultViewport: Size;
  deviceFrame?: string;
  entrypoint: string;
  files: GeneratedSourceFile[];
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  sourceFiles?: GeneratedSourceFile[];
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
  sourceFiles?: GeneratedSourceFile[];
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
  sourceFiles?: GeneratedSourceFile[];
  schemaVersion: 1;
  kind: "blank";
  prototypeId: ID;
  name: string;
  width?: number;
  height?: number;
  nodeOrder?: ID[];
  nodes?: Record<ID, UiNode>;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}

export type PrototypeArtifactDocument =
  | UiPrototypeDocument
  | HtmlPrototypeDocument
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
