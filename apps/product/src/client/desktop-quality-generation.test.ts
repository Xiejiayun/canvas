import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { collectArtifactResourceRefs, readArtifactDocument } from "@societas/editable-artifact-contracts";
import { inspectGlb } from "@societas/scene-core";
import { LocalSessionStore } from "../../../desktop/src/main/local-session-store.js";
import { DesktopModelService } from "../../../desktop/src/main/desktop-model-service.js";
import { ModelSettingsStore, type CredentialCipher } from "../../../desktop/src/main/model-settings.js";
import { AccountModelClient } from "../../../desktop/src/main/account-model-client.js";
import { persistDesktopNativeGeneration } from "./desktop-native-generation.js";
import type { CanvasDesktopBridge } from "./desktop-runtime.js";

const cipher: CredentialCipher = { isAvailable: () => true, encrypt: value => Buffer.from(value), decrypt: value => value.toString() };
const request = { sessionId: "a", intent: "Create a walnut speaker", prototypeId: "quality-speaker", artifactKind: "scene" };
function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "canvas-desktop-quality-")), path = join(directory, "canvas.sqlite3");
  let store = new LocalSessionStore(path);
  const settings = new ModelSettingsStore(join(directory, "settings"), cipher);
  settings.save({ protocol: "openai-responses", baseUrl: "https://local-model.example/v1", model: "quality-model", timeoutMs: 30_000 });
  for (const sessionId of ["a", "b"]) store.save({ sessionId, snapshot: { projectId: "project", projectName: "Generation", intent: "", prototypes: [], conversations: [] } });
  let calls = 0;
  const fetcher: typeof fetch = async (_url, init) => {
    calls++;
    const body = JSON.parse(String(init?.body)); expect(body.input).toContain("createQualityObject");
    return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify({ summary: "Created a textured walnut speaker", operationsJson: JSON.stringify([
      { type: "createQualityObject", alias: "speaker", name: "Speaker", parts: [{ key: "body", geometry: { type: "rounded-box", size: [.12, .2, .08], radius: .006 }, material: { preset: "walnut" } }] },
      { type: "createProductStage", objectIds: ["$speaker"] },
    ]) }) }] }] });
  };
  const service = () => new DesktopModelService(settings, fetcher, undefined, undefined, undefined, store);
  const bridge = { artifacts: { mutate: (input: Parameters<typeof store.nativeArtifacts.mutate>[0]) => store.nativeArtifacts.mutate(input) }, sessions: { read: async (id: string) => store.read(id) } } as unknown as CanvasDesktopBridge;
  return { get store() { return store; }, settings, service, bridge, fetcher, get calls() { return calls; }, reopen() { store.close(); store = new LocalSessionStore(path); }, close() { store.close(); rmSync(directory, { recursive: true, force: true }); } };
}
function scenePrototype(result: Awaited<ReturnType<DesktopModelService["generatePrototype"]>>) {
  const read = readArtifactDocument(result.document);
  if (read.status !== "supported" || read.document.kind !== "scene") throw new Error("Expected a Scene document");
  return { id: "speaker-placement", artifactId: read.document.prototypeId, title: read.document.name, status: "draft" as const, x: 30, y: 40, width: 720, height: 480, version: 1, locked: false, kind: "scene" as const, document: read.document };
}

it("creates actual session-owned GLB bytes through a controlled Desktop model and retains them on save and restart", async () => {
  const f = fixture();
  try {
    const result = await f.service().generatePrototype(request), prototype = scenePrototype(result);
    expect(result.resourceSessionId).toBe("a"); expect(result.generatedResources).toHaveLength(1); expect(f.calls).toBe(1);
    const receipt = result.generatedResources![0]!, ref = collectArtifactResourceRefs(prototype.document)[0]!;
    expect(receipt.resource).toEqual(ref); expect(receipt.binding.hash).toBe(ref.hash);
    if (receipt.binding.source.kind !== "upload") throw new Error("Expected a local upload receipt");
    const bytes = f.store.artifacts.readResource({ sessionId: "a", resource: ref, source: receipt.binding.source });
    expect(`sha256:${createHash("sha256").update(bytes).digest("hex")}`).toBe(ref.hash);
    expect(bytes.length).toBe(ref.sizeBytes); expect(inspectGlb(bytes).textureBytes).toBeGreaterThan(0);
    expect(f.store.read("a")!.snapshot.prototypes).toEqual([]);
    const saved = await persistDesktopNativeGeneration(f.bridge, "a", prototype, result);
    expect(saved.prototype.kind).toBe("scene"); expect(saved.prototype.artifactRevisionId).toBeDefined();
    f.reopen();
    const source = { kind: "revision" as const, artifactId: prototype.artifactId, revisionId: saved.prototype.artifactRevisionId! };
    expect(f.store.artifacts.readResource({ sessionId: "a", resource: ref, source })).toEqual(bytes);
    expect(f.store.read("a")!.snapshot.prototypes).toHaveLength(1);
    expect(JSON.stringify(f.store.read("a")!.snapshot)).not.toContain(receipt.binding.source.uploadId);
    expect((await persistDesktopNativeGeneration(f.bridge, "a", prototype, result)).prototype.artifactRevisionId).toBe(saved.prototype.artifactRevisionId);
  } finally { f.close(); }
});

it("rejects missing, forged, mismatched and cross-session receipts without saving a partial native revision", async () => {
  const f = fixture();
  try {
    const result = await f.service().generatePrototype(request), prototype = scenePrototype(result);
    await expect(persistDesktopNativeGeneration(f.bridge, "a", prototype)).rejects.toThrow(/different local Canvas session/);
    await expect(persistDesktopNativeGeneration(f.bridge, "b", prototype, result)).rejects.toThrow(/different local Canvas session/);
    // Even a forged sidecar cannot turn another session's upload into authority.
    await expect(persistDesktopNativeGeneration(f.bridge, "b", prototype, { ...result, resourceSessionId: "b" })).rejects.toThrow(/authorized context/);
    const forged = structuredClone(result); forged.generatedResources![0]!.binding.source = { kind: "upload", uploadId: "invented" };
    await expect(persistDesktopNativeGeneration(f.bridge, "a", prototype, forged)).rejects.toThrow(/authorized context/);
    const mismatched = structuredClone(result); mismatched.generatedResources![0]!.resource.sizeBytes++;
    await expect(persistDesktopNativeGeneration(f.bridge, "a", prototype, mismatched)).rejects.toThrow(/does not match/);
    for (const sessionId of ["a", "b"]) expect(f.store.read(sessionId)!.snapshot.prototypes).toEqual([]);
    const saved = await persistDesktopNativeGeneration(f.bridge, "a", prototype, result);
    expect(saved.prototype.artifactRevisionId).toBeDefined();
  } finally { f.close(); }
});

it("rejects unavailable sessions and model-supplied receipt fields before inference", async () => {
  const f = fixture();
  try {
    const { sessionId: _session, ...unbound } = request; void _session;
    await expect(f.service().generatePrototype(unbound)).rejects.toThrow(/Create and save/);
    await expect(f.service().generatePrototype({ ...request, sessionId: "missing" })).rejects.toThrow(/Create and save/);
    f.store.archive("b");
    await expect(f.service().generatePrototype({ ...request, sessionId: "b" })).rejects.toThrow(/Create and save/);
    await expect(f.service().generatePrototype({ ...request, generatedResources: [] })).rejects.toThrow(/unsupported field/);
    expect(f.calls).toBe(0);
  } finally { f.close(); }
});

it("rejects account-generated native media without treating remote receipts as local upload authority", async () => {
  const f = fixture();
  try {
    const generated = await f.service().generatePrototype(request);
    f.settings.setAccountSource(true);
    let remoteCalls = 0;
    const account = new AccountModelClient("https://canvas.example.com", async () => "test-token", async (_url, init) => {
      remoteCalls++; expect(JSON.parse(String(init?.body))).not.toHaveProperty("sessionId");
      return Response.json({ ...generated, providerId: "account", resourceSessionId: "a" });
    });
    const service = new DesktopModelService(f.settings, f.fetcher, account, undefined, undefined, f.store);
    await expect(service.generatePrototype(request)).rejects.toThrow(/cannot yet be transferred into Canvas Desktop/);
    expect(remoteCalls).toBe(1); expect(f.calls).toBe(1); expect(f.store.read("a")!.snapshot.prototypes).toEqual([]);
  } finally { f.close(); }
});
