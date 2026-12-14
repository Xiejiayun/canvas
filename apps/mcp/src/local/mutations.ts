import { randomUUID } from "node:crypto";
import type { BoardDocument, BoardOperation } from "@societas/board-schema";
import { CanvasApiError } from "@societas/canvas-sdk";
import {
  ARTIFACT_METADATA, canonicalNativeExportJson, type ArtifactPlacementMutation, type EditableArtifactDocument,
  type EditableArtifactRevisionRecord, type NewPlacement,
} from "@societas/editable-artifact-contracts";
import { isEditablePlacement } from "@societas/editable-artifact-contracts/canvas-organization";
import { digest } from "./documents.js";

export const projectId = "local";
export const actorId = "local-agent";

export function conflict(code: string, message: string): never { throw new CanvasApiError(409, code, message); }

export function artifactOf(revision: EditableArtifactRevisionRecord) {
  return { projectId, artifactId: revision.artifactId, kind: revision.document.kind, currentRevisionId: revision.revisionId,
    createdAt: revision.document.createdAt, createdBy: actorId };
}

interface Versions {
  head(artifactId: string): EditableArtifactRevisionRecord | undefined;
  get(artifactId: string, revisionId: string): EditableArtifactRevisionRecord;
  add(revision: EditableArtifactRevisionRecord): void;
}

export function planMutation(board: BoardDocument, mutation: ArtifactPlacementMutation, versions: Versions) {
  const now = new Date().toISOString();
  const operations: BoardOperation[] = [];
  const op = () => ({ operationId: randomUUID(), schemaVersion: 1 });
  const artifactId = "target" in mutation ? mutation.target.artifactId : mutation.operation === "create" ? mutation.document.prototypeId : mutation.source.artifactId;
  const head = versions.head(artifactId);
  let revision: EditableArtifactRevisionRecord | undefined;
  let created: string | undefined;
  const add = (document: EditableArtifactDocument, parent?: EditableArtifactRevisionRecord, restoredFromRevisionId?: string) => {
    if (/[\\/]/u.test(document.prototypeId) || [".", ".."].includes(document.prototypeId)) throw new CanvasApiError(400, "invalid_artifact_id", "Use a single path segment as prototypeId.");
    const next = {
      revisionId: randomUUID(), artifactId: document.prototypeId, projectId, revisionNumber: (parent?.revisionNumber ?? 0) + 1,
      ...(parent ? { parentRevisionId: parent.revisionId } : {}), ...(restoredFromRevisionId ? { restoredFromRevisionId } : {}),
      status: "kept" as const, document, contentHash: digest(canonicalNativeExportJson(document)), createdAt: now, createdBy: actorId,
    };
    versions.add(next);
    created = next.revisionId;
    return next;
  };
  const place = (placement: NewPlacement, version: EditableArtifactRevisionRecord) => {
    if (Object.hasOwn(board.elements, placement.placementId) || Object.hasOwn(board.deletedElementRevisions ?? {}, placement.placementId)) {
      conflict("placement_id_reused", "Placement ID is already used or reserved.");
    }
    operations.push({ ...op(), type: "createElement", ...(placement.parentId ? { parentId: placement.parentId } : {}), element: {
      id: placement.placementId, type: ARTIFACT_METADATA[version.document.kind].boardElementType, schemaVersion: 1,
      artifactId: version.artifactId, artifactRevisionId: version.revisionId, width: placement.width, height: placement.height,
      transform: { x: placement.x, y: placement.y, scaleX: 1, scaleY: 1, rotation: 0 }, opacity: 1, visible: true, locked: false,
    } });
  };
  if (mutation.operation === "create") {
    if (head) conflict("artifact_exists", "This artifact ID is already in use.");
    revision = add({ ...mutation.document, createdAt: now, updatedAt: now });
    place(mutation.placement, revision);
  } else if ("source" in mutation) {
    const source = versions.get(artifactId, mutation.source.revisionId);
    revision = mutation.operation === "fork" ? add({ ...source.document, prototypeId: randomUUID(), name: mutation.name ?? source.document.name, createdAt: now, updatedAt: now }) : source;
    place(mutation.placement, revision);
  } else {
    const target = board.elements[mutation.target.placementId];
    if (!head || !target || !isEditablePlacement(target) || target.artifactId !== artifactId || target.artifactRevisionId !== mutation.target.revisionId || target.elementRevision !== mutation.target.elementRevision) {
      conflict("placement_changed", "Placement, pin or version changed. Refresh the board before editing.");
    }
    if (mutation.operation === "remove") operations.push({ ...op(), type: "deleteElements", elementIds: [target.id] });
    else if (mutation.operation === "update") {
      const { x = target.transform.x, y = target.transform.y, ...patch } = mutation.patch;
      if (x !== target.transform.x || y !== target.transform.y) operations.push({ ...op(), type: "transformElements", transforms: [{ elementId: target.id, transform: { ...target.transform, x, y } }] });
      const fields = Object.fromEntries(Object.entries(patch).filter(([key, value]) => value !== target[key as keyof typeof target]));
      if (Object.keys(fields).length) operations.push({ ...op(), type: "updateElementFields", elementId: target.id, fields });
    } else {
      if (mutation.operation === "pin") revision = versions.get(artifactId, mutation.revisionId);
      else {
        if (head.revisionId !== mutation.expectedHeadRevisionId) conflict("artifact_head_changed", "The head changed. Refresh before writing.");
        if (mutation.operation === "restore") {
          const source = versions.get(artifactId, mutation.sourceRevisionId);
          revision = source.revisionId === head.revisionId ? head : add(source.document, head, source.revisionId);
        } else {
          if (target.artifactRevisionId !== head.revisionId) conflict("historical_pin_requires_fork", "Fork a historical pin before editing.");
          if (mutation.document.prototypeId !== artifactId || mutation.document.kind !== head.document.kind) conflict("artifact_identity_changed", "Cannot change the artifact ID or kind.");
          const comparison = { ...mutation.document, createdAt: head.document.createdAt, updatedAt: head.document.updatedAt };
          revision = canonicalNativeExportJson(comparison) === canonicalNativeExportJson(head.document) ? head : add({ ...comparison, updatedAt: now }, head);
          if (created && mutation.keepPreviousPlacement) place(mutation.keepPreviousPlacement, head);
        }
      }
      if (revision.revisionId !== target.artifactRevisionId) operations.push({ ...op(), type: "replaceArtifactRevision", elementId: target.id, artifactId, artifactRevisionId: revision.revisionId });
    }
  }
  return { operations, revision, created, placementId: "target" in mutation ? mutation.target.placementId : mutation.placement.placementId };
}
