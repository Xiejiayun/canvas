import { describe, expect, it } from "vitest";
import { createDeskDocument } from "@societas/scene-core";
import { initialPosterScene } from "@societas/poster-core";
import { prototypeFromRevisionResponse } from "./product-adapter";
import { nativeEditTaskInput, type NativeEditRequest } from "./native-edit-request";
import type { NativeArtifactDocument } from "@societas/editable-artifact-contracts";

const timestamp = "2026-10-30T00:00:00.000Z";
const scene: NativeArtifactDocument = { schemaVersion: 1, kind: "scene", prototypeId: "scene", name: "Scene", createdAt: timestamp, updatedAt: timestamp, content: createDeskDocument() };
const target = (document: NativeArtifactDocument) => ({ ...prototypeFromRevisionResponse({ artifactId: document.prototypeId, projectId: "project", revisionId: "r2", revisionNumber: 2, status: "kept", contentHash: "a".repeat(64), createdBy: "owner", createdAt: timestamp, document }), id: "A", boardElementId: "A", elementRevision: 3, artifactHeadRevisionId: "r2" });
const request: NativeEditRequest = { placementId: "A", artifactId: "scene", revisionId: "r2", goal: " Change this object ", scope: "selection", objectIds: [Object.keys(scene.content.scene.nodes)[0]!] };

describe("native AI saved revision projection", () => {
  it("pins the exact saved placement, selection and context", () => {
    expect(nativeEditTaskInput(request, target(scene), 7, "context", "retry-id")).toEqual({ capability: "native-edit", structuredIntent: { goal: "Change this object", scope: "selection" }, selectionProjection: { selectedElementIds: ["A"], selectedArtifactRevisionId: "r2", selectedSemanticObjectIds: request.objectIds, pinnedContextRevisionId: "context", allowedOperationTypes: ["replaceArtifactRevision"] }, contextRevisionId: "context", baseBoardRevision: 7, visibility: "private", idempotencyKey: "retry-id" });
  });
  it("rejects stale, historical, unresolved and unsaved targets before creating a task", () => {
    for (const patch of [{ id: "B" }, { artifactId: "other" }, { artifactRevisionId: "r1" }, { artifactHeadRevisionId: "r3" }, { placementIdentityUnresolved: true }]) expect(() => nativeEditTaskInput(request, { ...target(scene), ...patch }, 7, "context", "id")).toThrow();
    expect(() => nativeEditTaskInput(request, target(scene), undefined, "context", "id")).toThrow("尚未同步");
    expect(() => nativeEditTaskInput({ ...request, objectIds: ["deleted"] }, target(scene), 7, "context", "id")).toThrow("missing node");
    expect(() => nativeEditTaskInput({ ...request, scope: "page", pageId: "page", objectIds: [] }, target(scene), 7, "context", "id")).toThrow("Scene supports");
  });
  it("supports Poster page scope and rejects selections outside that saved page", () => {
    const poster: NativeArtifactDocument = { schemaVersion: 1, kind: "poster", prototypeId: "poster", name: "Poster", createdAt: timestamp, updatedAt: timestamp, content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
    const page = { ...request, artifactId: "poster", scope: "page" as const, pageId: "page-1", objectIds: [] };
    expect(nativeEditTaskInput(page, target(poster), 7, "context", "id").selectionProjection).toMatchObject({ selectedPageId: "page-1", selectedSemanticObjectIds: [] });
    expect(() => nativeEditTaskInput({ ...page, scope: "selection", objectIds: ["not-in-page"] }, target(poster), 7, "context", "id")).toThrow("pinned Poster page");
  });
});
