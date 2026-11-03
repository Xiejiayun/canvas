import { describe, expect, it } from "vitest";
import { createWorkflowApi, WorkflowApiError } from "./workflow-api";

const file = { name: "reference.png", type: "image/png", arrayBuffer: async () => Uint8Array.of(137, 80, 78, 71).buffer };
const saved = {
  schemaVersion: 1, artifactId: "image-1", revisionId: "image-revision-1", revisionNumber: 1,
  contentUrl: "/api/projects/project-1/image-assets/image-revision-1/content",
  mediaType: "image/png", width: 1, height: 1, sizeBytes: 4, contentHash: `sha256:${"a".repeat(64)}`,
  recipe: { kind: "image", schemaVersion: 1, sourceBlobId: `sha256:${"a".repeat(64)}`, steps: [] },
  provenance: { schemaVersion: 1, source: "upload" }, createdAt: "2026-11-03T00:00:00.000Z",
};

describe("image upload transport recovery", () => {
  it.each(["fetch", "body"])("reuses the exact request once when the %s connection is lost", async failure => {
    const calls: Array<{ path: string; init: RequestInit | undefined }> = [];
    let reads = 0;
    const api = createWorkflowApi(async (path, init) => {
      calls.push({ path: String(path), init });
      if (calls.length === 1) {
        if (failure === "fetch") throw new TypeError("Failed to fetch");
        return new Response(new ReadableStream({ start(controller) { controller.error(new TypeError("Connection terminated")); } }));
      }
      return Response.json(saved, { status: 201 });
    });
    const result = await api.uploadImage("project-1", { ...file, arrayBuffer: async () => { reads++; return file.arrayBuffer(); } }, "upload-1");
    expect(result.revisionId).toBe(saved.revisionId);
    expect(reads).toBe(1);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    expect(calls[0]?.path).toBe("/api/projects/project-1/image-assets/uploads");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ idempotencyKey: "upload-1", fileName: file.name, mediaType: file.type, bytesBase64: "iVBORw==" });
  });

  it("surfaces a persistent transport failure after exactly two attempts", async () => {
    let calls = 0;
    const error = new TypeError("Still offline");
    const api = createWorkflowApi(async () => { calls++; throw error; });
    await expect(api.uploadImage("project-1", file, "upload-1")).rejects.toEqual(new WorkflowApiError("image_upload_unconfirmed", error.message, 0));
    expect(calls).toBe(2);
  });

  it.each([401, 403, 409, 422, 500])("does not retry a server rejection with HTTP %s", async status => {
    let calls = 0;
    const api = createWorkflowApi(async () => { calls++; return Response.json({ rejection: { code: "image_rejected", message: "Upload rejected." } }, { status }); });
    await expect(api.uploadImage("project-1", file, "upload-1")).rejects.toEqual(new WorkflowApiError("image_rejected", "Upload rejected.", status));
    expect(calls).toBe(1);
  });

  it.each(["abort", "invalid-json", "invalid-asset"])("does not retry %s failures", async failure => {
    let calls = 0;
    const api = createWorkflowApi(async () => {
      calls++;
      if (failure === "abort") throw new DOMException("Cancelled", "AbortError");
      return failure === "invalid-json" ? new Response("broken json") : Response.json({ ...saved, revisionId: null });
    });
    await expect(api.uploadImage("project-1", file, "upload-1")).rejects.toThrow();
    expect(calls).toBe(1);
  });
});
