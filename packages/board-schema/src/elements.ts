// Board elements (DESIGN.md §6.3).
// Inline elements (shape/text/frame/group/image-ref) carry high-frequency board
// state. Artifact-backed elements hold only a revision ref + display overrides.
// Unknown types are retained as opaque envelopes (invariant §20.9).

import type { ID, ISODateTime, Transform2D } from "./primitives.js";

export const ROOT_PARENT = "root" as const;
export type RootKey = typeof ROOT_PARENT;

export interface ElementBase {
  id: ID;
  type: string;
  schemaVersion: number;
  elementRevision: number;
  parentId?: ID;
  transform: Transform2D;
  opacity: number;
  visible: boolean;
  locked: boolean;
  bookmarked?: boolean;
  createdBy: ID;
  updatedBy: ID;
}

export interface ShapeElement extends ElementBase {
  type: "shape";
  shape: "rectangle" | "ellipse" | "line";
  fill?: string;
  stroke?: string;
  strokeWidth?: number;
  width: number;
  height: number;
}

export interface TextElement extends ElementBase {
  type: "text";
  text: string;
  fontFamily?: string;
  fontSize?: number;
  color?: string;
  width: number;
  height: number;
}

// Artifact-backed: only a pinned revision ref + display overrides (§6.3).
export interface ImageElement extends ElementBase {
  type: "image";
  artifactId: ID;
  artifactRevisionId: ID;
  width: number;
  height: number;
}

// Container types own children.
export interface FrameElement extends ElementBase {
  type: "frame";
  name?: string;
  width: number;
  height: number;
  clipContent: boolean;
  collapsed?: boolean;
}

export interface GroupElement extends ElementBase {
  type: "group";
}

export interface DiagramElement extends ElementBase {
  type: "diagram";
  artifactId: ID;
  artifactRevisionId: ID;
  width: number;
  height: number;
}

export interface UIElement extends ElementBase {
  type: "ui";
  artifactId: ID;
  artifactRevisionId: ID;
  width: number;
  height: number;
}

export interface VideoElement extends ElementBase {
  type: "video";
  artifactId: ID;
  artifactRevisionId: ID;
  width: number;
  height: number;
}

export interface Model3DElement extends ElementBase {
  type: "model3d";
  artifactId: ID;
  artifactRevisionId: ID;
  width: number;
  height: number;
}

export interface PosterElement extends ElementBase {
  type: "poster";
  artifactId: ID;
  artifactRevisionId: ID;
  width: number;
  height: number;
}

// Forward-compatible opaque envelope. A client that does not know `type` keeps
// the full original payload verbatim and renders a read-only placeholder.
export interface UnknownElement extends ElementBase {
  type: "unknown";
  unknownType: string;
  raw: Record<string, unknown>;
}

export type BoardElement =
  | ShapeElement
  | TextElement
  | ImageElement
  | FrameElement
  | GroupElement
  | DiagramElement
  | UIElement
  | VideoElement
  | Model3DElement
  | PosterElement
  | UnknownElement;

// Types permitted to own children in orderByParent (§7.1.1).
export const CONTAINER_TYPES = new Set<string>(["frame", "group"]);

export function isContainerType(type: string): boolean {
  return CONTAINER_TYPES.has(type);
}

export interface BoardDocument {
  id: ID;
  projectId: ID;
  schemaVersion: number;
  // Derived read-only projection: boardRevision === last accepted boardSequence.
  // Never an independently written counter (batch-7 R71 ruling).
  boardRevision: number;
  contextRevisionId: ID;
  designSystemRevisionId?: ID;
  elements: Record<ID, BoardElement>;
  // Deleted IDs stay reserved. Restoration advances this revision instead of
  // reusing revision 1, so a stale placement write cannot pass after undo.
  deletedElementRevisions?: Record<ID, number>;
  orderByParent: Record<RootKey | ID, ID[]>;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
}
