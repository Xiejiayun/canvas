import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { LocalSessionStore } from "../../../desktop/src/main/local-session-store.js";
import { prepareNativeArtifactEditResult } from "../../../../packages/product-runtime/src/native-artifact-edit-provider.js";
import { emptyNativeGenerationDocument } from "../../../../packages/product-runtime/src/native-artifact-generation.js";
import { collectArtifactResourceRefs } from "@societas/editable-artifact-contracts";
import { generateDemoPrototype } from "@societas/prototype-artifacts";
import { inspectGlb } from "@societas/scene-core";
import { createDesktopWorkspace } from "./App";
import { createDesktopProductAdapter, type ProductAdapter } from "./product-adapter";
import type { CanvasDesktopBridge } from "./desktop-runtime";

const request = { artifactKind: "scene" as const, intent: "Create a walnut speaker", preset: "custom" as const, placeholderId: "speaker", anchor: { x: 30, y: 40 } };

it.each(["web", "mobile", "diagram"] as const)("saves the original session before non-native %s generation", async kind => {
  const order: string[] = [];
  const generatePrototype = vi.fn(async (input: { sessionId?: string; prototypeId: string }) => {
    order.push("generate"); expect(input.sessionId).toBe("original-session");
    return { document: generateDemoPrototype({ kind, prototypeId: input.prototypeId, intent: "Original brief", now: "2026-11-06T00:00:00Z" }), providerId: "controlled" };
  });
  const save = vi.fn(async () => { order.push("save"); });
  const bridge = { sessions: { save }, models: { generatePrototype } } as unknown as CanvasDesktopBridge;
  const result = await createDesktopWorkspace(bridge, createDesktopProductAdapter(bridge), { intent: "Original brief", preset: kind === "diagram" ? "custom" : kind, ...(kind === "diagram" ? { customOutput: "software-diagram" as const } : {}), placeholderId: "original", anchor: { x: 10, y: 20 }, desktopExpectedAccountId: null }, "original-session");
  expect(order).toEqual(["save", "generate"]);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ expectedAccountId: null, sessionId: "original-session", snapshot: expect.objectContaining({ projectId: "project:original", prototypes: [] }) }));
  expect(result.projectId).toBe("project:original");
});

it("creates the local session before quality generation and saves real resources without leaking upload receipts into the workspace", async () => {
  const directory = mkdtempSync(join(tmpdir(), "canvas-desktop-workspace-"));
  const path = join(directory, "canvas.sqlite3");
  let store = new LocalSessionStore(path);
  const sessionId = "quality-canvas", now = "2026-11-04T08:00:00.000Z";
  const bridge = {
    sessions: { save: async (input: Parameters<typeof store.save>[0]) => store.save(input), read: async (id: string) => store.read(id) },
    artifacts: { mutate: (input: Parameters<typeof store.nativeArtifacts.mutate>[0]) => store.nativeArtifacts.mutate(input) },
    models: { generatePrototype: async (input: { sessionId?: string }) => {
      expect(input.sessionId).toBe(sessionId);
      expect(store.read(sessionId)?.snapshot).toMatchObject({ projectId: "project:speaker", prototypes: [] });
      const document = emptyNativeGenerationDocument({ kind: "scene", intent: request.intent, prototypeId: request.placeholderId, now });
      const generated = await prepareNativeArtifactEditResult({ summary: "Speaker", operationsJson: JSON.stringify([{ type: "createQualityObject", alias: "speaker", name: "Speaker", parts: [{ key: "body", geometry: { type: "rounded-box", size: [.12, .2, .08], radius: .006 }, material: { preset: "walnut" } }] }]) }, {
        document, editScope: { scope: "document", pageId: "", objectIds: [] }, intent: request.intent, now,
        async stageResource(resource, bytes) {
          const uploadId = `quality-${resource.hash}`;
          store.artifacts.stageResource({ sessionId, uploadId, resource, bytes });
          return { hash: resource.hash, source: { kind: "upload", uploadId } };
        },
      }, "controlled");
      return { ...generated, resourceSessionId: sessionId };
    } },
  } as unknown as CanvasDesktopBridge;
  try {
    const snapshot = await createDesktopWorkspace(bridge, createDesktopProductAdapter(bridge), request, sessionId);
    expect(snapshot).not.toHaveProperty("generatedResources");
    expect(snapshot).not.toHaveProperty("resourceSessionId");
    const prototype = snapshot.prototypes[0];
    if (prototype?.kind !== "scene") throw new Error("Expected Scene");
    const refs = collectArtifactResourceRefs(prototype.document);
    expect(refs).toHaveLength(1);
    store.save({ sessionId, snapshot: { ...snapshot } });
    store.close(); store = new LocalSessionStore(path);
    const reopened = store.read(sessionId)!.snapshot;
    expect(reopened.prototypes[0]).toMatchObject({ document: prototype.document });
    expect(JSON.stringify(reopened)).not.toContain("uploadId");
    const bytes = store.artifacts.readResource({ sessionId, resource: refs[0]!, source: { kind: "revision", artifactId: prototype.artifactId, revisionId: prototype.artifactRevisionId! } });
    expect(inspectGlb(bytes).textureBytes).toBeGreaterThan(0);
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

it("does not start model generation when the initial local session cannot be saved", async () => {
  const createWorkspace = vi.fn();
  const bridge = { sessions: { save: async () => { throw new Error("Local storage unavailable"); } } } as unknown as CanvasDesktopBridge;
  await expect(createDesktopWorkspace(bridge, { createWorkspace } as unknown as ProductAdapter, request, "new-canvas")).rejects.toThrow("Local storage unavailable");
  expect(createWorkspace).not.toHaveBeenCalled();
});
