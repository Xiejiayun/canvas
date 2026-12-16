import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import type { LocalArtifactStorageApi } from "../../../desktop/src/shared/artifact-storage";
import { createHomeNativeThumbnailResolver } from "./native-home-preview";
import { nativeThumbnailKey } from "./native-thumbnail-cache";
import type { NativePrototype } from "./model";

const bytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46]);
const resource: ArtifactResourceRef = { kind: "canvas-resource", hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, mediaType: "model/gltf-binary", sizeBytes: bytes.length };
const source = { kind: "revision" as const, artifactId: "saved-scene", revisionId: "revision-1" };
const prototype = { kind: "scene", artifactId: source.artifactId, artifactRevisionId: source.revisionId } as NativePrototype;

describe("native Home session resources", () => {
  it("rejects missing session, project, or actor identity before requesting any resource", () => {
    const fetcher = vi.fn<typeof fetch>();
    const resolve = createHomeNativeThumbnailResolver({ mode: "web", actorId: "actor", projectId: "project", fetcher });
    expect(resolve("", { projectId: "project", boardId: "board" })).toBeUndefined();
    expect(resolve("board", { projectId: "" })).toBeUndefined();
    expect(createHomeNativeThumbnailResolver({ mode: "web", actorId: "", projectId: "project", fetcher })("board", { projectId: "project", boardId: "board" })).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("resolves cross-session and cross-project Web Home cards using workspace.projectId and workspace.boardId ?? sessionId", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(bytes));
    const resolve = createHomeNativeThumbnailResolver({ mode: "web", actorId: "actor", projectId: "active-project", fetcher });
    const crossProject = resolve("session-card", { projectId: "foreign/project", boardId: "board/card" })!;
    const fallbackBoard = resolve("session-fallback", { projectId: "foreign/project" })!;
    expect(await crossProject.port.read(resource, source)).toEqual(bytes);
    expect(await fallbackBoard.port.read(resource, source)).toEqual(bytes);
    expect(fetcher.mock.calls.map(call => call[0])).toEqual(Array(2).fill(`/api/projects/foreign%2Fproject/artifact-resources/${encodeURIComponent(resource.hash)}?artifactId=saved-scene&revisionId=revision-1`));
    expect(crossProject.scope).toEqual({ actorId: "actor", projectId: "foreign/project" });
    expect(nativeThumbnailKey(crossProject.scope, prototype)).toBe(nativeThumbnailKey(fallbackBoard.scope, prototype));
  });
  it("uses the authenticated project and exact saved resource pin across Web cards", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(bytes));
    const resolve = createHomeNativeThumbnailResolver({ mode: "web", actorId: "actor", projectId: "project/a", fetcher });
    const first = resolve("first", { projectId: "project/a", boardId: "first" })!;
    const second = resolve("second", { projectId: "project/a", boardId: "second" })!;
    expect(await first.port.read(resource, source)).toEqual(bytes);
    expect(await second.port.read(resource, source)).toEqual(bytes);
    expect(fetcher.mock.calls.map(call => call[0])).toEqual(Array(2).fill(`/api/projects/project%2Fa/artifact-resources/${encodeURIComponent(resource.hash)}?artifactId=saved-scene&revisionId=revision-1`));
    expect(nativeThumbnailKey(first.scope, prototype)).toBe(nativeThumbnailKey(second.scope, prototype));
    const otherActor = createHomeNativeThumbnailResolver({ mode: "web", actorId: "another", projectId: "project/a" })("first", { projectId: "project/a", boardId: "first" })!;
    expect(nativeThumbnailKey(otherActor.scope, prototype)).not.toBe(nativeThumbnailKey(first.scope, prototype));
  });
  it("binds each desktop card to its own session even when artifact IDs coincide", async () => {
    const readResource = vi.fn<LocalArtifactStorageApi["readResource"]>(async () => bytes);
    const resolve = createHomeNativeThumbnailResolver({ mode: "desktop", actorId: "desktop:local", api: { readResource } as unknown as LocalArtifactStorageApi });
    const first = resolve("local-one", { projectId: "local-project" })!;
    const second = resolve("local-two", { projectId: "local-project" })!;
    await first.port.read(resource, source); await second.port.read(resource, source);
    expect(readResource.mock.calls.map(call => call[0])).toEqual([
      { sessionId: "local-one", resource, source }, { sessionId: "local-two", resource, source },
    ]);
    expect(nativeThumbnailKey(first.scope, prototype)).not.toBe(nativeThumbnailKey(second.scope, prototype));
    await expect(second.port.read(resource, { kind: "draft", draftId: "private-web-draft" })).rejects.toThrow("不能读取 Web 私有草稿");
    expect(readResource).toHaveBeenCalledTimes(2);
  });
});
