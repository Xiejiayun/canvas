import { expect, it, vi } from "vitest";
import { createDesktopNativeDraftStore, type NativeDraftScope, type NativeDraftRecord } from "./native-artifact-drafts";
import type { LocalArtifactStorageApi, LocalDraftRecord } from "../../../desktop/src/shared/artifact-storage";

const scope: NativeDraftScope = { actorId: "actor", projectId: "project", boardId: "board", placementId: "placement", artifactId: "artifact", desktopSessionId: "desktop-session" };
it("Desktop transmits the full 8MiB ZIP without base64 expansion and rebuilds the exact recovery envelope", async () => {
  const bytes = Buffer.alloc(8 * 1024 * 1024, 137);
  let stored: LocalDraftRecord | undefined;
  const writeDraft = vi.fn(async input => { stored = { ...input, updatedAt: "2026-10-30T00:00:00.000Z" }; return { replayed: false }; });
  const api = { openDraft: vi.fn(async () => ({ generationId: "gen", ...(stored === undefined ? {} : { draft: stored }) })), writeDraft, clearDraft: vi.fn(async () => {}) } as unknown as LocalArtifactStorageApi;
  const draft: NativeDraftRecord = { kind: "poster", baseRevisionId: "r1", editSequence: 4, updatedAt: "2026-10-30T00:00:00.000Z", draft: { format: "canvas-poster-editor-draft/1", placementId: "placement", baseRevisionId: "r1", editSequence: 4, encoding: "poster-draft/4+zip", bytesBase64: bytes.toString("base64") } };
  const store = createDesktopNativeDraftStore(api), first = await store.open(scope);
  await first.write(2, draft);
  expect(writeDraft.mock.calls[0]?.[0].bytes).toHaveLength(8 * 1024 * 1024);
  expect(writeDraft.mock.calls[0]?.[0]).toMatchObject({ generationId: "gen", checkpointSequence: 2, encoding: "canvas-poster-editor-draft/1:poster-draft/4+zip" });
  expect((await store.open(scope)).draft).toEqual(draft);
});

it("does not erase an unrecognized Desktop recovery encoding", async () => {
  const clearDraft = vi.fn();
  const api = { openDraft: async () => ({ generationId: "gen", draft: { kind: "scene", baseRevisionId: "r1", editSequence: 2, updatedAt: "now", encoding: "future-codec", bytes: new Uint8Array([1, 2]) } }), clearDraft } as unknown as LocalArtifactStorageApi;
  await expect(createDesktopNativeDraftStore(api).open(scope)).rejects.toThrow("封装版本");
  expect(clearDraft).not.toHaveBeenCalled();
});
