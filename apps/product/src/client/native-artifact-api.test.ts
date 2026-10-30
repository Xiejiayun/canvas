import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import { createNativeArtifactHttpPort } from "./native-artifact-api";

const bytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46]);
const resource: ArtifactResourceRef = { kind: "canvas-resource", hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, mediaType: "model/gltf-binary", sizeBytes: bytes.length };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("native HTTP resource boundary", () => {
  it("stages verified bytes with the exact upload identity and rejects a different receipt", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json({ schemaVersion: 1, uploadId: "upload-1", resource }));
    const port = createNativeArtifactHttpPort("project/a", "board", fetcher);
    await port.stage(resource, bytes, "upload-1");
    expect(fetcher.mock.calls[0]?.[0]).toBe("/api/projects/project%2Fa/artifact-resource-uploads");
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({ schemaVersion: 1, uploadId: "upload-1", resource, dataBase64: Buffer.from(bytes).toString("base64") });
    await expect(port.stage(resource, bytes, "another-upload")).rejects.toThrow("暂存回执");
    await expect(port.stage(resource, new Uint8Array([1, 2, 3, 4]), "upload-1")).rejects.toThrow("SHA-256");
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([
    [{ kind: "revision" as const, artifactId: "a/b", revisionId: "r1" }, "artifactId=a%2Fb&revisionId=r1"],
    [{ kind: "upload" as const, uploadId: "upload" }, "uploadId=upload"],
    [{ kind: "draft" as const, draftId: "draft" }, "draftId=draft"],
  ])("reads with explicit membership proof %j and checks the content hash", async (source, query) => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(bytes));
    const port = createNativeArtifactHttpPort("project", "board", fetcher);
    expect(await port.read(resource, source)).toEqual(bytes);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`/api/projects/project/artifact-resources/${encodeURIComponent(resource.hash)}?${query}`);
    fetcher.mockImplementationOnce(async () => new Response(new Uint8Array([1, 2, 3, 4])));
    await expect(port.read(resource, source)).rejects.toThrow("SHA-256");
  });

  it("stops an oversized stream even when Content-Length is missing", async () => {
    const cancel = vi.fn(), stream = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(bytes); controller.enqueue(bytes); }, cancel });
    const port = createNativeArtifactHttpPort("project", "board", vi.fn<typeof fetch>(async () => new Response(stream)));
    await expect(port.read(resource, { kind: "upload", uploadId: "upload" })).rejects.toThrow("超过声明");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("surfaces missing membership and truncated resources without returning partial content", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => json({ error: { code: "resource_not_found", message: "Resource is not visible" } }, 404));
    const port = createNativeArtifactHttpPort("project", "board", fetcher);
    await expect(port.read(resource, { kind: "revision", artifactId: "scene", revisionId: "r1" })).rejects.toMatchObject({ status: 404, code: "resource_not_found" });
    fetcher.mockImplementationOnce(async () => new Response(bytes.subarray(0, 2)));
    await expect(port.read(resource, { kind: "upload", uploadId: "upload" })).rejects.toThrow("不完整");
  });
});
