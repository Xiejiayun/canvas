import { expect, it } from "vitest";
import { createEmptyDocument } from "@societas/scene-core";
import { createHttpProductAdapter, prototypeDocumentForContext, prototypeFromRevisionResponse } from "./product-adapter";
import { createInitialWorkspaceState, workspaceReducer } from "./workspace-state";

const now = "2026-10-30T00:00:00.000Z";
const document = { schemaVersion: 1, kind: "scene", prototypeId: "resource", name: "Scene", createdAt: now, updatedAt: now, content: createEmptyDocument() };
const revision = { revisionId: "r1", revisionNumber: 1, status: "kept", document };
it("preserves the full native envelope and rejects all legacy content mutation paths", async () => {
  const native = prototypeFromRevisionResponse(revision);
  expect(native).toMatchObject({ kind: "scene", artifactId: "resource", document });
  expect("nodes" in native || "pages" in native).toBe(false);
  expect(() => prototypeDocumentForContext(native)).toThrow("legacy");
  const initial = createInitialWorkspaceState({ projectId: "project", projectName: "Project", intent: "", prototypes: [native], conversations: [] });
  const state = workspaceReducer(initial, { type: "selectPrototype", prototypeId: native.id });
  expect(workspaceReducer(state, { type: "renamePrototype", value: "legacy rename" })).toBe(state);
  expect(workspaceReducer(state, { type: "duplicateSelection", idSuffix: "copy" })).toBe(state);
  await expect(createHttpProductAdapter({ projectId: "project", fetch: async () => { throw new Error("must not send"); } }).saveDraft(native)).rejects.toThrow();
});
it("preserves future native schemas and unknown types as explicit read-only envelopes", () => {
  for (const raw of [{ ...document, schemaVersion: 2, future: { retained: [1, 2, 3] } }, { ...document, kind: "future-composition", payload: { retained: true } }]) {
    const value = prototypeFromRevisionResponse({ ...revision, document: raw });
    expect(value.kind).toBe("unsupported");
    if (value.kind !== "unsupported") throw new Error("expected unsupported");
    expect(value.document.raw).toEqual(raw); expect(value.document.raw).not.toBe(raw);
    expect(() => prototypeDocumentForContext(value)).toThrow("legacy");
  }
});
