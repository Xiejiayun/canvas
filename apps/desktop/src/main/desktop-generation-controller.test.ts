import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopGenerationController } from "./desktop-generation-controller.js";
import { DesktopModelService } from "./desktop-model-service.js";
import { ModelSettingsStore } from "./model-settings.js";
import { LocalSessionStore } from "./local-session-store.js";
import { DatabaseSync } from "node:sqlite";
import { createEmptyDocument } from "@societas/scene-core";
import { prototypeDocumentForContext } from "../../../product/src/shared/artifact-projection";
import type { Prototype } from "../../../product/src/client/model";

const directories: string[] = [], stores: LocalSessionStore[] = [];
const settingsDraft = { protocol: "openai-responses", baseUrl: "https://fixture.invalid/v1", model: "original-model", timeoutMs: 5000 };
const generation = { sessionId: "session", prototypeId: "artifact", intent: "Original architecture", artifactKind: "diagram" };
const input = { submissionId: "submission", generation }, lookup = { sessionId: "session", submissionId: "submission" };
const source = { name: "Original architecture", diagramType: "architecture", nodeOrderKeys: ["client", "server", "storage"],
  nodes: ["client", "server", "storage"].map((key, index) => ({ key, type: "service", label: key, x: 40 + index * 250, y: 40, width: 180, height: 90 })),
  edgeOrderKeys: ["request", "save"], edges: [{ key: "request", sourceNodeKey: "client", targetNodeKey: "server", kind: "association", label: "Request" }, { key: "save", sourceNodeKey: "server", targetNodeKey: "storage", kind: "association", label: "Save" }] };
function response() { return Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(source) }] }] }); }
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
function fixture(account = "owner", anonymous = false) {
  const directory = mkdtempSync(join(tmpdir(), "canvas-generation-controller-")); directories.push(directory);
  const path = join(directory, "canvas.sqlite3"), sessions = new LocalSessionStore(path); stores.push(sessions);
  let actor: string | undefined = anonymous ? undefined : account;
  sessions.setActiveAccount(actor);
  sessions.save({ sessionId: "session", snapshot: { projectId: "project", projectName: "Original", intent: "Original", prototypes: [], conversations: [] } });
  const settings = new ModelSettingsStore(join(directory, "settings"), { isAvailable: () => true, encrypt: text => Buffer.from(text), decrypt: bytes => bytes.toString() });
  settings.save({ ...settingsDraft, apiKey: "private-fixture-key" });
  const fetcher = vi.fn<typeof fetch>(async () => response());
  const models = new DesktopModelService(settings, fetcher);
  const currentAccount = () => actor;
  const controller = new DesktopGenerationController(sessions, models, currentAccount);
  return { directory, path, sessions, settings, models, fetcher, controller, currentAccount, setAccount: (value: string | undefined) => { actor = value; sessions.setActiveAccount(value); } };
}
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) {
    const absolute = resolve(directory); assert.equal(dirname(absolute), resolve(tmpdir())); assert.ok(absolute.includes("canvas-generation-controller-"));
    rmSync(absolute, { recursive: true });
  }
});

it("validates input before preparing, derives trusted scope and keeps submission identity separate from the artifact", async () => {
  const f = fixture(), capture = vi.spyOn(f.models, "captureGenerationBinding");
  for (const raw of [{ ...input, actorId: "intruder" }, { ...input, generation: { ...generation, apiKey: "forbidden" } }, { ...input, generation: { ...generation, sessionId: "missing" } }, { ...input, generation: { ...generation, intent: "" } }]) await expect(f.controller.prepare(raw)).rejects.toThrow();
  expect(capture).not.toHaveBeenCalled();
  const saved = await f.controller.prepare(input);
  expect(saved).toMatchObject({ id: "submission", scope: { sessionId: "session", projectId: "project" }, state: "prepared", input: { generation, model: { source: "local", connection: { model: "original-model" } } } });
  expect(saved.scope.actorId).toMatch(/^desktop:account:/);
  expect(JSON.stringify(saved)).not.toContain("private-fixture-key");
  await expect(f.controller.prepare({ ...input, generation: { ...generation, intent: "Changed" } })).rejects.toThrow(/different input/);
  expect(await f.controller.prepare(input)).toEqual(saved);
  expect((await f.controller.prepare({ ...input, submissionId: "second-edit" })).id).toBe("second-edit");
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("persists the actual service result and reads it after reopening with a different model and locked credentials", async () => {
  const f = fixture(); await f.controller.prepare(input);
  const result = await f.controller.resume(lookup);
  expect(result).toMatchObject({ status: "completed", replayed: false, result: { document: { kind: "diagram", prototypeId: "artifact" } } });
  expect(f.fetcher).toHaveBeenCalledTimes(1);
  f.settings.save({ ...settingsDraft, model: "replacement-model" });
  f.sessions.close(); stores.splice(stores.indexOf(f.sessions), 1);
  const reopened = new LocalSessionStore(f.path); stores.push(reopened); reopened.setActiveAccount("owner");
  const locked = new ModelSettingsStore(join(f.directory, "settings"), { isAvailable: () => false, encrypt: () => { throw new Error("locked"); }, decrypt: () => { throw new Error("locked"); } });
  const fetcher = vi.fn<typeof fetch>(async () => { throw new Error("No provider read is needed"); });
  const models = new DesktopModelService(locked, fetcher), capture = vi.spyOn(models, "captureGenerationBinding");
  const controller = new DesktopGenerationController(reopened, models, f.currentAccount);
  expect(await controller.resume(lookup)).toEqual({ ...result, replayed: true });
  expect((await controller.prepare(input)).state).toBe("completed");
  expect(capture).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});

it("leaves a never-started request prepared when the original connection or credential changes", async () => {
  const f = fixture(); const saved = await f.controller.prepare(input);
  f.settings.save({ ...settingsDraft, apiKey: "replacement-fixture-key" });
  await expect(f.controller.resume(lookup)).rejects.toThrow(/original model connection changed/);
  expect(f.controller.read(lookup)).toEqual(saved);
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("retains the original renderer presentation, rejects changes to it and checks the expected account before saving", async () => {
  const f = fixture();
  const presentation = { surface: "canvas" as const, request: { desktopSessionId: "session", placeholderId: "original-placeholder", prompt: "  Original architecture  ", scope: "generate-here", anchor: { x: 20, y: 30 }, selectedNodeIds: [], contextRevisionId: "original-context", artifactReferences: [{ label: "Original source", boardElementId: "source", artifactRevisionId: "original-revision" }] } };
  const saved = await f.controller.prepare({ ...input, presentation, expectedAccountId: "owner" });
  expect(saved.input.presentation).toEqual(presentation);
  await expect(f.controller.prepare({ ...input, presentation: { ...presentation, request: { ...presentation.request, anchor: { x: 900, y: 30 } } } })).rejects.toThrow(/different input/);
  await expect(f.controller.prepare({ ...input, submissionId: "invalid", presentation: { ...presentation, request: { ...presentation.request, apiKey: "forbidden" } } })).rejects.toThrow(/unsupported fields/);
  await expect(f.controller.prepare({ ...input, submissionId: "invalid", expectedAccountId: null })).rejects.toThrow(/account changed/);
  expect(() => f.sessions.save({ sessionId: "new-private-session", expectedAccountId: null, snapshot: { projectId: "private", projectName: "Private", intent: "Private draft", prototypes: [], conversations: [] } })).toThrow(/account changed/);
  expect(f.sessions.read("new-private-session")).toBeUndefined();
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("preserves an interrupted provider call as unconfirmed without another invocation", async () => {
  const f = fixture(); await f.controller.prepare(input);
  f.fetcher.mockRejectedValue(new Error("private provider transport failure"));
  expect(await f.controller.resume(lookup)).toMatchObject({ status: "unconfirmed" });
  const afterFailure = f.fetcher.mock.calls.length; expect(afterFailure).toBeGreaterThan(0);
  f.settings.setAccountSource(true);
  const outcome = await f.controller.resume(lookup);
  expect(outcome).toMatchObject({ status: "unconfirmed" }); expect(JSON.stringify(outcome)).not.toContain("private provider");
  expect(f.fetcher).toHaveBeenCalledTimes(afterFailure);
  expect(f.controller.read(lookup).state).toBe("started");
});

it("withholds a late result from another account while retaining it in the original scope", async () => {
  const f = fixture(), waiting = deferred<Response>(); f.fetcher.mockImplementation(() => waiting.promise);
  const saved = await f.controller.prepare(input), original = f.controller.resume(lookup);
  const rejected = expect(original).rejects.toThrow(/another account|account changed/);
  await vi.waitFor(() => expect(f.fetcher).toHaveBeenCalledTimes(1));
  f.setAccount("another-owner"); waiting.resolve(response()); await rejected;
  expect(f.sessions.generationJournal.read(saved.scope, saved.id)?.state).toBe("completed");
  expect(() => f.controller.read(lookup)).toThrow(/another account/);
  f.setAccount("owner"); expect(await f.controller.resume(lookup)).toMatchObject({ status: "completed", replayed: true });
  expect(f.fetcher).toHaveBeenCalledTimes(1);
});

it("rejects account changes during preparation and cancellation during model validation before claiming", async () => {
  const f = fixture(), binding = await f.models.captureGenerationBinding(), waiting = deferred<typeof binding>();
  vi.spyOn(f.models, "captureGenerationBinding").mockReturnValueOnce(waiting.promise);
  const pending = f.controller.prepare(input); const rejected = expect(pending).rejects.toThrow(/another account|account changed/);
  f.setAccount("another-owner"); waiting.resolve(binding); await rejected;
  f.setAccount("owner"); expect(f.controller.list({ sessionId: "session" }).records).toEqual([]);
  await f.controller.prepare(input);
  const validation = deferred<void>(); vi.spyOn(f.models, "validateGenerationBinding").mockReturnValueOnce(validation.promise);
  const cancellation = new AbortController();
  const running = f.controller.resume(lookup, { signal: cancellation.signal }); const cancelled = expect(running).rejects.toThrow(/cancel/);
  cancellation.abort(new Error("cancelled window")); validation.resolve(); await cancelled;
  expect(f.controller.read(lookup).state).toBe("prepared"); expect(f.fetcher).not.toHaveBeenCalled();
});

it("preserves anonymous records during session adoption without reattributing them to the signed-in account", async () => {
  const f = fixture("owner", true);
  expect(f.sessions.read("session")?.accountId).toBeUndefined();
  const local = await f.controller.prepare(input); expect(local.scope.actorId).toBe("desktop:local");
  f.setAccount("owner"); expect(f.sessions.read("session")?.accountId).toBe("owner");
  expect(f.controller.list({ sessionId: "session" }).records).toEqual([]);
  expect(() => f.controller.read(lookup)).toThrow(/unavailable for this account/);
  f.setAccount(undefined); expect(f.controller.read(lookup)).toEqual(local);
  f.sessions.archive("session"); expect(() => f.controller.read(lookup)).toThrow(/save the original/);
});

const homePresentation = { surface: "home", request: { desktopSessionId: "session", placeholderId: "artifact", intent: generation.intent, anchor: { x: 21, y: 34 } } };
it("delivers the immutable model result at the original position and never repeats delivery after later deletion", async () => {
  const f = fixture(); await f.controller.prepare({ ...input, presentation: homePresentation }); await f.controller.resume(lookup);
  const initial = f.sessions.read("session")!;
  f.sessions.save({ sessionId: "session", snapshot: { ...initial.snapshot, projectName: "Newer title", prototypes: [{ id: "unrelated", title: "Unrelated work" }], conversations: [{ id: "unrelated-message", text: "Keep this" }] }, expectedLocalRevision: 1 });
  await expect(f.controller.deliver({ ...lookup, expectedLocalRevision: 1 })).rejects.toThrow(/Canvas changed/);
  f.settings.setAccountSource(true);
  const delivered = await f.controller.deliver({ ...lookup, expectedLocalRevision: 2 });
  expect(delivered.session.snapshot).toMatchObject({ projectName: "Newer title", prototypes: [{ id: "unrelated", title: "Unrelated work" }, { id: "artifact", generationId: "submission", title: "Original architecture", x: 21, y: 34 }], conversations: [{ id: "unrelated-message" }, { id: "submission:prompt" }, { id: "submission:result" }] });
  expect(f.controller.read(lookup).delivery?.localRevision).toBe(delivered.session.localRevision);
  f.sessions.save({ sessionId: "session", snapshot: { ...delivered.session.snapshot, prototypes: [{ id: "unrelated", title: "Changed later" }] }, expectedLocalRevision: delivered.session.localRevision });
  const replayed = await f.controller.deliver({ ...lookup, expectedLocalRevision: 1 });
  expect(replayed.replayed).toBe(true); expect(replayed.session.snapshot.prototypes).toEqual([{ id: "unrelated", title: "Changed later" }]);
  expect(f.fetcher).toHaveBeenCalledTimes(1);
});

it("retains a completed edit when its source changes and delivers an explicit independent copy without calling the model again", async () => {
  const f = fixture(); await f.controller.prepare({ ...input, presentation: homePresentation }); await f.controller.resume(lookup);
  const first = await f.controller.deliver({ ...lookup, expectedLocalRevision: 1 });
  const base = first.session.snapshot.prototypes[0] as Prototype;
  const edit = { submissionId: "edit", generation: { ...generation, artifactEdit: { document: prototypeDocumentForContext(base), scope: "prototype", semanticObjectIds: [] } },
    presentation: { surface: "canvas", request: { desktopSessionId: "session", placeholderId: "edit-placeholder", prompt: generation.intent, scope: "prototype", currentPrototype: base, anchor: { x: 100, y: 100 }, selectedNodeIds: [] } },
  };
  const editedDocument = structuredClone(edit.generation.artifactEdit.document);
  if (editedDocument.kind !== "diagram") throw new Error("Expected a diagram edit fixture");
  editedDocument.nodes[editedDocument.nodeOrder[0]!]!.label = "Edited client";
  f.fetcher.mockImplementation(async () => Response.json({ output: [{ content: [{ type: "output_text", text: JSON.stringify(editedDocument) }] }] }));
  await f.controller.prepare(edit); expect(await f.controller.resume({ ...lookup, submissionId: "edit" })).toMatchObject({ status: "completed" });
  f.sessions.save({ sessionId: "session", snapshot: { ...first.session.snapshot, prototypes: [{ ...base, title: "User changed the original" }] }, expectedLocalRevision: first.session.localRevision });
  const current = f.sessions.read("session")!;
  await expect(f.controller.deliver({ ...lookup, submissionId: "edit", expectedLocalRevision: current.localRevision })).rejects.toThrow(/原作品已改变/);
  expect(f.sessions.read("session")).toEqual(current); expect(f.controller.read({ ...lookup, submissionId: "edit" }).delivery).toBeUndefined();
  const copy = await f.controller.deliver({ ...lookup, submissionId: "edit", expectedLocalRevision: current.localRevision, resolution: "copy" });
  expect(copy.session.snapshot.prototypes).toHaveLength(2);
  expect(copy.session.snapshot.prototypes[0]).toEqual({ ...base, title: "User changed the original" });
  expect(copy.session.snapshot.prototypes[1]).toMatchObject({ id: expect.stringMatching(/^recovered:/), artifactId: expect.stringMatching(/^recovered:/), generationId: "edit", kind: "diagram" });
  expect(await f.controller.deliver({ ...lookup, submissionId: "edit", expectedLocalRevision: 1 })).toEqual({ session: copy.session, replayed: true });
  expect(f.fetcher).toHaveBeenCalledTimes(2);
});

it("commits native generation, conversations and delivery receipt atomically, including a failed receipt write and removal", async () => {
  const f = fixture(), database = new DatabaseSync(f.path);
  try {
    const document = { schemaVersion: 1 as const, kind: "scene" as const, prototypeId: "artifact", name: "Saved original scene", createdAt: "2026-11-06T00:00:00.000Z", updatedAt: "2026-11-06T00:00:00.000Z", content: createEmptyDocument() };
    const model = vi.spyOn(f.models, "generatePrototype").mockResolvedValue({ document, providerId: "controlled-native-result" });
    await f.controller.prepare({ ...input, generation: { ...generation, artifactKind: "scene" }, presentation: homePresentation }); await f.controller.resume(lookup);
    const before = f.sessions.read("session"), pending = f.sessions.pendingSync();
    database.exec("CREATE TRIGGER fail_delivery BEFORE UPDATE OF delivered_at ON desktop_generation_receipt BEGIN SELECT RAISE(ABORT, 'controlled delivery failure'); END;");
    await expect(f.controller.deliver({ ...lookup, expectedLocalRevision: 1 })).rejects.toThrow(/controlled delivery failure/);
    expect(f.sessions.read("session")).toEqual(before); expect(f.sessions.pendingSync()).toEqual(pending);
    for (const table of ["desktop_native_artifact", "desktop_native_revision", "desktop_native_placement", "desktop_native_mutation"]) expect(database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get()).toEqual({ count: 0 });
    database.exec("DROP TRIGGER fail_delivery;");
    const delivered = await f.controller.deliver({ ...lookup, expectedLocalRevision: 1 });
    const saved = delivered.session.snapshot.prototypes[0] as Record<string, unknown>;
    expect(saved).toMatchObject({ kind: "scene", title: "Saved original scene", x: 21, y: 34 });
    expect(delivered.session.snapshot.conversations).toHaveLength(2);
    expect(f.controller.read(lookup).delivery?.localRevision).toBe(delivered.session.localRevision);
    await f.sessions.nativeArtifacts.mutate({ sessionId: "session", mutation: { operation: "remove", mutationId: "remove-delivered", clientTimestamp: document.createdAt,
      target: { placementId: String(saved.id), artifactId: String(saved.artifactId), revisionId: String(saved.artifactRevisionId), elementRevision: Number(saved.elementRevision) } } });
    expect((await f.controller.deliver({ ...lookup, expectedLocalRevision: 1 })).session.snapshot.prototypes).toEqual([]);
    expect(model).toHaveBeenCalledTimes(1); expect(f.fetcher).not.toHaveBeenCalled();
  } finally { database.close(); }
});
