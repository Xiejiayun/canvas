import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import type { BoardDocument, BoardElement } from "@societas/board-schema";
import { evaluateUiPrototype, type UiPrototypeDocument } from "@societas/prototype-artifacts";
import { unzipSync } from "fflate";

import { LocalCanvasStore } from "../src/local/store.js";
import { callCanvasMcpTool, McpInvalidParamsError, toolsFor } from "../src/tools.js";
import { handleMcpPayload } from "../src/protocol.js";

const boardId = "1bf19b87-28be-4f3e-8a41-56a36a70b455";
const clientTimestamp = "2026-12-14T12:00:00.000Z";
const files = [
  { path: "index.html", content: '<!doctype html><html><head><title>Canvas</title><link href="style.css" rel="stylesheet"></head><body>你好，Canvas<script src="app.js"></script></body></html>' },
  { path: "style.css", content: "body { color: teal; }" }, { path: "app.js", content: "document.title = 'Offline'" },
];
const app = { boardId, clientTimestamp, mutationId: "app-1", name: "Local App", files };
const placement = (placementId: string) => ({ placementId, x: 4, y: 12, width: 640, height: 400 });
type Item = BoardElement & { artifactId: string; artifactRevisionId: string; elementRevision: number };
type Mutation = { placement: Item; revision: { revisionId: string; revisionNumber: number; document: Record<string, unknown> }; replayed: boolean; boardRevision: number };
type Pin = { artifactId: string; revisionId: string };
const pin = (item: Item): Pin => ({ artifactId: item.artifactId, revisionId: item.artifactRevisionId });
const target = (item: Item) => ({ ...pin(item), placementId: item.id, elementRevision: item.elementRevision });
const contextFor = (client: LocalCanvasStore, readOnly = false) => ({ mode: "local" as const, client, projectId: "local", readOnly });

function local(testContext: TestContext, path = ":memory:", readOnly = false) {
  const client = new LocalCanvasStore(path, readOnly);
  const context = contextFor(client, readOnly);
  testContext.after(() => client.close());
  const invoke = (name: string, args: object = {}) => callCanvasMcpTool(name, args, context);
  async function call<Value>(name: string, args: object = {}): Promise<Value> {
    const response = await invoke(name, args);
    const content = response.content[0]!.text;
    assert.equal(response.isError, undefined, `${name}: ${content.slice(0, 600)}`);
    return JSON.parse(content) as Value;
  }
  async function reject(name: string, args: object, code: string) {
    const response = await invoke(name, args);
    assert.equal(response.isError, true);
    assert.equal(JSON.parse(response.content[0]!.text).error.code, code, response.content[0]!.text);
  }
  const mutate = (data: object, board = boardId) => call<Mutation>("mutate_artifact", { boardId: board, mutation: { clientTimestamp, mutationId: randomUUID(), ...data } });
  const create = (canvasId = boardId) => call<{ replayed: boolean }>("create_canvas", { canvasId, title: "Offline" });
  return { client, context, invoke, call, reject, mutate, create };
}

test("offline Agent creates, reads, saves, places, pins, forks and restores exact revisions across canvases", async testContext => {
  const { call, reject, mutate, create, context } = local(testContext);
  assert.equal(toolsFor(context).length, 22);
  assert.equal(toolsFor(context).some(tool => tool.name === "create_agent_task"), false);
  assert.deepEqual((await call<{ canvases: unknown[] }>("open_canvas")).canvases, []);
  assert.equal((await create()).replayed, false);
  assert.equal((await create()).replayed, true);
  const first = await call<Mutation>("create_app", app);
  const replay = await call<Mutation>("create_app", { ...app });
  assert.equal(replay.replayed, true);
  assert.equal(replay.revision.revisionId, first.revision.revisionId);
  await reject("create_app", { ...app, name: "Different" }, "idempotency_conflict");
  const source = pin(first.placement);
  const uri = `canvas://artifacts/${source.artifactId}/revisions/${source.revisionId}`;
  const read = await handleMcpPayload({ jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } }, context);
  const contents = (read.body as { result: { contents: Array<{ text: string }> } }).result.contents;
  assert.deepEqual(JSON.parse(contents[0]!.text).revision.document.files, files);
  const other = randomUUID(); await create(other);
  const placed = await mutate({ operation: "place", source, placement: placement("linked") }, other);
  const save = { operation: "save", target: target(first.placement), expectedHeadRevisionId: source.revisionId,
    document: { ...first.revision.document, name: "Second" }, resources: [], keepPreviousPlacement: placement("previous") };
  const second = await mutate(save);
  assert.equal(second.revision.revisionNumber, 2);
  const stale = (mutation: object) => ({ boardId, mutation: { clientTimestamp, mutationId: randomUUID(), ...mutation } });
  await reject("mutate_artifact", stale(save), "placement_changed");
  await reject("mutate_artifact", { ...stale({ ...save, target: target(placed.placement) }), boardId: other }, "artifact_head_changed");
  const pinned = await mutate({ operation: "pin", target: target(second.placement), revisionId: source.revisionId });
  await reject("mutate_artifact", stale({ ...save, target: target(pinned.placement), expectedHeadRevisionId: second.revision.revisionId }), "historical_pin_requires_fork");
  const fork = await mutate({ operation: "fork", source, placement: placement("fork"), name: "Copy" });
  assert.notEqual(fork.placement.artifactId, source.artifactId);
  const restored = await mutate({ operation: "restore", target: target(pinned.placement), sourceRevisionId: source.revisionId, expectedHeadRevisionId: second.revision.revisionId });
  assert.equal(restored.revision.revisionNumber, 3);
  assert.deepEqual(restored.revision.document, first.revision.document);
  const versions = await call<{ items: Array<{ revisionNumber: number }>; nextCursor: string }>("list_resource_revisions", { artifactId: source.artifactId, limit: 2 });
  assert.deepEqual(versions.items.map(item => item.revisionNumber), [3, 2]);
  const tail = await call<{ items: Array<{ revisionId: string }> }>("list_resource_revisions", { artifactId: source.artifactId, cursor: versions.nextCursor });
  assert.equal(tail.items[0]?.revisionId, source.revisionId);
  const moved = await mutate({ operation: "update", target: target(restored.placement), patch: { x: 33, width: 780, bookmarked: true } });
  assert.equal(moved.placement.transform.x, 33);
  assert.equal(moved.placement.bookmarked, true);
  await mutate({ operation: "remove", target: target(moved.placement) });
  assert.deepEqual((await call<Mutation>("get_resource_revision", source)).revision.document.files, files);
  const html = await call<{ base64: string }>("get_artifact_export", { ...source, format: "html" });
  assert.match(Buffer.from(html.base64, "base64").toString(), /canvas-html-app/u);
  const zip = await call<{ base64: string }>("get_artifact_export", { ...source, format: "zip" });
  const archive = unzipSync(Buffer.from(zip.base64, "base64"));
  for (const file of files) assert.equal(Buffer.from(archive[file.path]!).toString(), file.content);
  await call("delete_canvas", { boardId, confirm: true });
  await reject("get_canvas", { boardId }, "workspace_not_found");
  assert.equal((await call<{ board: BoardDocument }>("open_canvas")).board.id, other);
});

test("layout and exact history actions are atomic, reject stale retries and preserve immutable resources", async testContext => {
  const { call, reject, create, mutate } = local(testContext);
  await create();
  const first = await call<Mutation>("create_app", app);
  const change = { action: "create_frame", name: "Group", frame: { x: 30, y: 20, width: 1500, height: 1000 },
    children: [{ elementId: first.placement.id, x: 24, y: 50 }], expectedBoardRevision: 1, idempotencyKey: "frame", clientTimestamp };
  const frame = await call<{ board: BoardDocument; organization: { frameId: string } }>("organize_canvas", { boardId, change });
  const frameId = frame.organization.frameId;
  assert.equal(frame.board.elements[first.placement.id]!.parentId, frameId);
  assert.equal((await call<{ replayed: boolean }>("organize_canvas", { boardId, change })).replayed, true);
  await reject("organize_canvas", { boardId, change: { ...change, idempotencyKey: "stale" } }, "board_changed");
  const history = () => call<{ nextUndo: { expectedTransactionId: string; originalTransactionId: string; available: boolean }; nextRedo: { expectedTransactionId: string; originalTransactionId: string; available: boolean } }>("list_board_history", { boardId });
  const { nextUndo } = await history();
  assert.equal(nextUndo.available, true);
  const undo = { boardId, action: "undo", mutationId: "back", expectedTransactionId: nextUndo.expectedTransactionId, originalTransactionId: nextUndo.originalTransactionId };
  await call("mutate_board_history", undo);
  assert.equal((await call<{ replayed: boolean }>("mutate_board_history", undo)).replayed, true);
  await reject("mutate_board_history", { ...undo, mutationId: "again" }, "history_changed");
  const { nextRedo } = await history();
  assert.equal(nextRedo.available, true);
  await call("mutate_board_history", { ...undo, action: "redo", mutationId: "forward", expectedTransactionId: nextRedo.expectedTransactionId });
  const board = (await call<{ board: BoardDocument }>("get_canvas", { boardId })).board;
  assert.equal(board.elements[first.placement.id]!.parentId, frameId);
  const draft = await call<{ document: object }>("new_document", { name: "Duplicate", kind: "blank", artifactId: "uncommitted" });
  const duplicate = { operation: "create", document: draft.document, resources: [], placement: placement(first.placement.id) };
  await reject("mutate_artifact", { boardId, mutation: { ...duplicate, mutationId: "bad", clientTimestamp } }, "placement_id_reused");
  assert.equal((await call<{ items: unknown[] }>("list_resources")).items.length, 1);
  assert.equal((await mutate({ ...duplicate, placement: placement("unique") })).revision.revisionNumber, 1);
});

test("all six native starters round-trip through admission and the offline deliverable builders", async testContext => {
  const { call, create, mutate } = local(testContext);
  await create();
  for (const [kind, formats] of Object.entries({ blank: [], html: ["html", "zip"], diagram: ["svg"], ui: ["html", "zip", "docx", "pptx", "xlsx"], poster: ["poster"], scene: ["scene"] })) {
    const draft = await call<{ document: Record<string, unknown> }>("new_document", { kind, name: `Test ${kind}`, artifactId: `doc-${kind}` });
    if (kind === "poster") {
      const fonts = (draft.document["content"] as { scene: { fonts: Record<string, unknown> } }).scene.fonts;
      assert.ok("noto-regular" in fonts && "noto-bold" in fonts);
    }
    if (kind === "ui") {
      assert.ok(draft.document["experience"]);
      assert.equal(evaluateUiPrototype(draft.document as unknown as UiPrototypeDocument).automatedStatus, "passed");
    }
    const saved = await mutate({ operation: "create", placement: placement(kind), document: draft.document, resources: [] });
    const source = pin(saved.placement);
    assert.equal((await call<Mutation>("get_resource_revision", source)).revision.document.kind, kind);
    for (const format of formats) {
      const tool = format === "poster" || format === "scene" ? "export_native_source" : "get_artifact_export";
      const file = await call<{ base64: string; sizeBytes: number; filename?: string }>(tool, { ...source, format });
      assert.ok(file.sizeBytes > 0, format);
      assert.equal(Buffer.from(file.base64, "base64").length, file.sizeBytes);
      if (kind === "diagram" && format === "svg") {
        assert.equal(file.filename, "Test-diagram.svg");
      }
    }
  }
  const cjkDiagramDraft = await call<{ document: Record<string, unknown> }>("new_document", { kind: "diagram", name: "订单支付时序图", artifactId: "doc-diagram-cjk" });
  const cjkDiagramSaved = await mutate({ operation: "create", placement: placement("diagram-cjk"), document: cjkDiagramDraft.document, resources: [] });
  const cjkDiagramExport = await call<{ base64: string; sizeBytes: number; filename?: string }>("get_artifact_export", { ...pin(cjkDiagramSaved.placement), format: "svg" });
  assert.equal(cjkDiagramExport.filename, "订单支付时序图.svg");
  const subApp = await call<Mutation>("create_app", {
    boardId,
    clientTimestamp,
    mutationId: "app-subdir",
    name: "Subdir App",
    entrypoint: "pages/index.html",
    files: [
      { path: "pages/index.html", content: "<!doctype html><html><head><title>Nested</title></head><body>Nested Page</body></html>" },
      { path: "assets/styles/main.css", content: "body { margin: 0; }" },
    ],
  });
  assert.equal(subApp.revision.document["entrypoint"], "pages/index.html");
});

test("uploads require exact proof and read-only sessions cannot write, even by direct RPC", async testContext => {
  const { client, call, invoke, reject } = local(testContext);
  const payload = { uploadId: "asset", mediaType: "image/png", dataBase64: "AQID" };
  const { resource } = await call<{ resource: { hash: string } }>("upload_artifact_resource", payload);
  const { hash } = resource;
  await reject("upload_artifact_resource", { ...payload, dataBase64: "YQ==" }, "upload_conflict");
  await reject("read_artifact_resource", { hash, source: { kind: "upload", uploadId: "other" } }, "resource_not_found");
  await assert.rejects(invoke("read_artifact_resource", { hash }), McpInvalidParamsError);
  assert.equal((await call<{ base64: string }>("read_artifact_resource", { hash, source: { kind: "upload", uploadId: "asset" } })).base64, payload.dataBase64);
  const readOnly = contextFor(client, true);
  assert.ok(toolsFor(readOnly).every(tool => tool.annotations.readOnlyHint));
  const denied = await handleMcpPayload({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "create_canvas", arguments: { canvasId: boardId, title: "Denied" } } }, readOnly);
  assert.match(JSON.stringify(denied.body), /read_only/u);
  assert.deepEqual((await call<{ canvases: unknown[] }>("list_canvases")).canvases, []);
});

test("sandboxed rendering returns real images, documents and a controlled App interaction report", { timeout: 120_000 }, async testContext => {
  const { call, create, mutate, invoke, reject } = local(testContext);
  await create();
  const created = await call<Mutation>("create_app", { ...app, files: [{ path: "index.html", content:
    '<!doctype html><html><body><button onclick="this.textContent=42">Start</button></body></html>' }] });
  const source = pin(created.placement);
  const inspected = await invoke("inspect_app", { ...source, viewport: { width: 390, height: 844 }, probes: [
    { type: "click", selector: "button", expect: { state: "text", selector: "button", value: "42" } },
  ] });
  assert.equal(inspected.isError, undefined, inspected.content[0].text);
  const report = JSON.parse(inspected.content[0].text);
  assert.equal(report.probes[0].status, "passed");
  assert.equal(report.screenshots[0].width, 390);
  assert.equal(report.screenshots[0].base64, undefined);
  assert.notEqual(report.screenshots[0].sha256, report.screenshots[1].sha256);
  assert.deepEqual(inspected.content.map(item => item.type), ["text", "image", "image"]);
  await reject("inspect_app", { ...source, probes: [{ type: "unsupported" }] }, "invalid_render_request");
  const pdf = await call<{ base64: string }>("render_artifact", { ...source, format: "pdf" });
  assert.equal(Buffer.from(pdf.base64, "base64").subarray(0, 5).toString(), "%PDF-");
  for (const kind of ["html", "diagram", "poster", "scene"]) {
    let target = source;
    if (kind !== "html") {
      const draft = await call<{ document: object }>("new_document", { kind, name: `Render ${kind}`, artifactId: `render-${kind}` });
      target = pin((await mutate({ operation: "create", placement: placement(kind), document: draft.document, resources: [] })).placement);
    }
    const rendered = await invoke("render_artifact", { ...target, format: "png" });
    assert.equal(rendered.isError, undefined, `${kind}: ${rendered.content[0].text}`);
    const image = rendered.content[1];
    assert.ok(image?.type === "image" && image.mimeType === "image/png");
    assert.equal(Buffer.from(image.data, "base64").subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    if (kind === "poster") {
      const file = await call<{ base64: string; kind: string }>("render_artifact", { ...target, format: "jpeg", asFile: true });
      assert.equal(file.kind, "binary");
      assert.equal(Buffer.from(file.base64, "base64").subarray(0, 2).toString("hex"), "ffd8");
    }
  }
});

test("a workspace survives reopening and refuses unrelated databases", async () => {
  const directory = mkdtempSync(join(tmpdir(), "canvas-mcp-"));
  try {
    const path = join(directory, "canvas.sqlite");
    const client = new LocalCanvasStore(path);
    try { await client.createCanvas("local", { canvasId: boardId, title: "Offline", intent: "" }); }
    finally { client.close(); }
    const reader = new LocalCanvasStore(path, true);
    try {
      assert.equal((await reader.listCanvases()).canvases[0]?.canvasId, boardId);
      await assert.rejects(reader.deleteCanvas("local", boardId), /readonly/iu);
    } finally { reader.close(); }
    const unrelated = join(directory, "other.sqlite");
    const other = new DatabaseSync(unrelated); other.exec("CREATE TABLE unrelated(id INTEGER)"); other.close();
    assert.throws(() => new LocalCanvasStore(unrelated), /workspace/u);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
