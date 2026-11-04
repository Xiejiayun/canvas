import type { ID, ISODateTime } from "@societas/board-schema";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import type {
  PrototypeArtifactDocument, PrototypeArtifactRecord, PrototypeArtifactRevisionRecord,
} from "@societas/prototype-artifacts";
import type { PosterContent } from "@societas/poster-core";
import type { SceneDocument } from "@societas/scene-core";
import type { PosterResourceOrigins } from "./resource-origins.js";

interface NativeArtifactDocument<K extends "poster" | "scene", Content> {
  schemaVersion: 1;
  kind: K;
  /** Kept at the wire boundary for compatibility with the existing version chain. */
  prototypeId: ID;
  name: string;
  createdAt: ISODateTime;
  updatedAt: ISODateTime;
  content: Content;
}

export type PosterArtifactDocument = NativeArtifactDocument<"poster", PosterContent> & { resourceOrigins?: PosterResourceOrigins };
export type SceneArtifactDocument = NativeArtifactDocument<"scene", SceneDocument>;
export type EditableArtifactDocument = PrototypeArtifactDocument | PosterArtifactDocument | SceneArtifactDocument;
export type ArtifactKind = EditableArtifactDocument["kind"];
export type DocumentByKind = { [K in ArtifactKind]: Extract<EditableArtifactDocument, { kind: K }> };
export type EditableArtifactRecord = Omit<PrototypeArtifactRecord, "kind"> & { kind: ArtifactKind };
export type EditableArtifactRevisionRecord = Omit<PrototypeArtifactRevisionRecord, "document"> & { document: EditableArtifactDocument };

/** Unknown payloads are read-only and never enter the supported write union. */
export type ArtifactDocumentRead =
  | { status: "supported"; document: EditableArtifactDocument }
  | { status: "unsupported"; kind: string; schemaVersion: number; artifactId: ID; name: string; raw: Record<string, unknown> };

export interface ArtifactClientCapabilities {
  protocolVersion: 1;
  documentVersions: Partial<Record<ArtifactKind, readonly number[]>>;
  /** Inner Scene content formats; absent means the original version 1 client. */
  sceneContentVersions?: readonly number[];
}

export interface ArtifactDefinition<K extends ArtifactKind> {
  kind: K;
  schemaVersion: 1;
  boardElementType: "ui" | "diagram" | "poster" | "model3d";
  validate(value: unknown): DocumentByKind[K];
  collectResourceRefs(document: DocumentByKind[K]): ArtifactResourceRef[];
}

/** Identifies a placement, content identity and immutable base independently. */
export interface ArtifactRevisionTarget {
  placementId: ID;
  artifactId: ID;
  revisionId: ID;
}

export type ArtifactSelection = ArtifactRevisionTarget & (
  | { kind: "poster"; pageId: ID; layerIds: ID[] }
  | { kind: "scene"; nodeIds: ID[]; viewId?: ID }
  | { kind: "ui"; pageId: ID; nodeIds: ID[] }
  | { kind: "html"; sourceElementIds: ID[] }
  | { kind: "diagram"; nodeIds: ID[]; edgeIds: ID[] }
  | { kind: "blank" }
);
