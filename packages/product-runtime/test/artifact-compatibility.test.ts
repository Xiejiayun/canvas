import assert from "node:assert/strict";
import test from "node:test";
import type { BoardDocument, BoardElement } from "@societas/board-schema";
import { ARTIFACT_CLIENT_CAPABILITIES, type EditableArtifactDocument } from "@societas/editable-artifact-contracts";
import { initialPosterScene } from "@societas/poster-core";
import { createEmptyDocument } from "@societas/scene-core";
import { generateDemoPrototype, generateDemoHtmlPrototype, PrototypeArtifactValidationError } from "@societas/prototype-artifacts";
import {
  ARTIFACT_CAPABILITIES_MAX_BYTES, ArtifactCompatibilityError,
  assertWorkspaceArtifactCompatibility, parseArtifactCapabilitiesHeader,
} from "../src/artifact-compatibility.js";

const now = "2026-10-30T00:00:00.000Z";
const envelope = { schemaVersion: 1 as const, prototypeId: "artifact", name: "Artifact", createdAt: now, updatedAt: now };
const poster = (): EditableArtifactDocument => ({ ...envelope, kind: "poster", content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } });
const scene = (): EditableArtifactDocument => ({ ...envelope, kind: "scene", content: createEmptyDocument() });
function boardWith(type = "ui"): BoardDocument {
  return {
    id: "board", projectId: "project", schemaVersion: 1, boardRevision: 1, contextRevisionId: "context", createdAt: now, updatedAt: now,
    elements: { placement: { id: "placement", type, schemaVersion: 1, elementRevision: 1, transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 }, opacity: 1, visible: true, locked: false, createdBy: "human", updatedBy: "human", artifactId: "artifact", artifactRevisionId: "revision", width: 100, height: 100 } as BoardElement },
    orderByParent: { root: ["placement"] },
  };
}
const reader = (document: unknown) => ({ async getRevision() { return { artifactId: "artifact", projectId: "project", document }; } });
const rejectsWith = (code: string) => (error: unknown) => error instanceof ArtifactCompatibilityError && error.code === code;

test("capability header is optional, bounded, singular and strictly parsed", () => {
  assert.equal(parseArtifactCapabilitiesHeader(undefined), undefined);
  assert.deepEqual(parseArtifactCapabilitiesHeader(JSON.stringify(ARTIFACT_CLIENT_CAPABILITIES)), ARTIFACT_CLIENT_CAPABILITIES);
  const json = JSON.stringify({ protocolVersion: 1, documentVersions: {} });
  assert.ok(parseArtifactCapabilitiesHeader(json.padEnd(ARTIFACT_CAPABILITIES_MAX_BYTES, " ")));
  for (const value of [null, "", "null", "[]", "{}", "{", [json, json], `${json},${json}`, json.padEnd(ARTIFACT_CAPABILITIES_MAX_BYTES + 1, " "), JSON.stringify({ protocolVersion: 2, documentVersions: {} }), JSON.stringify({ protocolVersion: 1, documentVersions: { audio: [1] } })]) {
    assert.throws(() => parseArtifactCapabilitiesHeader(value), rejectsWith("invalid_artifact_capabilities"));
  }
});

test("absent capabilities preserve all four legacy document kinds", async () => {
  for (const document of [
    generateDemoPrototype({ kind: "web", prototypeId: "artifact", intent: "Tasks", now }),
    generateDemoHtmlPrototype({ kind: "web", prototypeId: "artifact", intent: "Tasks", now }),
    generateDemoPrototype({ kind: "diagram", prototypeId: "artifact", intent: "Tasks", now }),
    { ...envelope, kind: "blank" },
  ]) await assertWorkspaceArtifactCompatibility(reader(document), boardWith(document.kind === "diagram" ? "diagram" : "ui"), "project", undefined);
});

test("the full Board includes native pins even though the legacy projection omits them", async () => {
  for (const [type, document] of [["poster", poster()], ["model3d", scene()]] as const) {
    const board = boardWith(type);
    await assert.rejects(assertWorkspaceArtifactCompatibility(reader(document), board, "project", undefined), rejectsWith("artifact_client_upgrade_required"));
    await assert.rejects(assertWorkspaceArtifactCompatibility(reader(document), board, "project", { protocolVersion: 1, documentVersions: { ui: [1] } }), rejectsWith("artifact_client_upgrade_required"));
    await assertWorkspaceArtifactCompatibility(reader(document), board, "project", ARTIFACT_CLIENT_CAPABILITIES);
  }
});

test("unknown elements and future documents remain read-only even for a fully capable client", async () => {
  for (const type of ["unknown", "future-placement"]) {
    await assert.rejects(assertWorkspaceArtifactCompatibility(reader(scene()), boardWith(type), "project", ARTIFACT_CLIENT_CAPABILITIES), rejectsWith("artifact_client_upgrade_required"));
  }
  for (const document of [{ ...scene(), schemaVersion: 2 }, { ...envelope, kind: "audio", content: { tracks: [] } }]) {
    await assert.rejects(assertWorkspaceArtifactCompatibility(reader(document), boardWith(), "project", ARTIFACT_CLIENT_CAPABILITIES), rejectsWith("artifact_client_upgrade_required"));
  }
});

test("future Board and element schemas remain read-only even for known inline types", async () => {
  const board = boardWith();
  board.schemaVersion = 2;
  await assert.rejects(assertWorkspaceArtifactCompatibility(reader(scene()), board, "project", ARTIFACT_CLIENT_CAPABILITIES), rejectsWith("artifact_client_upgrade_required"));
  for (const type of ["ui", "diagram", "poster", "model3d", "shape", "text", "frame", "group", "image", "video"]) {
    const board = boardWith(type);
    board.elements["placement"]!.schemaVersion = 2;
    await assert.rejects(assertWorkspaceArtifactCompatibility(reader(scene()), board, "project", ARTIFACT_CLIENT_CAPABILITIES), rejectsWith("artifact_client_upgrade_required"));
  }
});

test("supported pinned documents must match their artifact identity and placement type", async () => {
  const blank = { ...envelope, kind: "blank" };
  await assert.rejects(assertWorkspaceArtifactCompatibility(reader({ ...blank, prototypeId: "other" }), boardWith(), "project", undefined), rejectsWith("artifact_reference_unavailable"));
  for (const [type, document] of [["diagram", blank], ["ui", poster()], ["poster", scene()], ["model3d", poster()]] as const) {
    await assert.rejects(assertWorkspaceArtifactCompatibility(reader(document), boardWith(type), "project", ARTIFACT_CLIENT_CAPABILITIES), rejectsWith("artifact_reference_unavailable"));
  }
  // A future document is not interpreted through current placement conventions.
  await assert.rejects(assertWorkspaceArtifactCompatibility(reader({ ...scene(), prototypeId: "other", schemaVersion: 2 }), boardWith("ui"), "project", ARTIFACT_CLIENT_CAPABILITIES), rejectsWith("artifact_client_upgrade_required"));
});

test("multiple placements read one immutable revision while checking each placement type", async () => {
  let reads = 0;
  const document = poster();
  const port = { async getRevision() { reads++; return { artifactId: "artifact", projectId: "project", document }; } };
  const board = boardWith("poster");
  board.elements["second"] = { ...board.elements["placement"]!, id: "second" };
  board.orderByParent["root"]!.push("second");
  await assertWorkspaceArtifactCompatibility(port, board, "project", ARTIFACT_CLIENT_CAPABILITIES);
  assert.equal(reads, 1);
  board.elements["second"]!.type = "model3d";
  await assert.rejects(assertWorkspaceArtifactCompatibility(port, board, "project", ARTIFACT_CLIENT_CAPABILITIES), rejectsWith("artifact_reference_unavailable"));
});

test("incoming and restore documents cannot bypass a legacy-only Board check", async () => {
  const blank = { ...envelope, kind: "blank" };
  await assert.rejects(assertWorkspaceArtifactCompatibility(reader(blank), boardWith(), "project", undefined, [poster()]), rejectsWith("artifact_client_upgrade_required"));
  await assert.rejects(assertWorkspaceArtifactCompatibility(reader(blank), boardWith(), "project", ARTIFACT_CLIENT_CAPABILITIES, [{ ...scene(), schemaVersion: 2 }]), rejectsWith("artifact_client_upgrade_required"));
  await assert.rejects(assertWorkspaceArtifactCompatibility(reader(blank), boardWith(), "project", null), rejectsWith("invalid_artifact_capabilities"));
});

test("missing and foreign pins fail closed while database failures propagate", async () => {
  const document = { ...envelope, kind: "blank" };
  for (const revision of [undefined, { artifactId: "other", projectId: "project", document }, { artifactId: "artifact", projectId: "other", document }]) {
    await assert.rejects(assertWorkspaceArtifactCompatibility({ async getRevision() { return revision; } }, boardWith(), "project", undefined), rejectsWith("artifact_reference_unavailable"));
  }
  await assert.rejects(assertWorkspaceArtifactCompatibility({ async getRevision() { throw new PrototypeArtifactValidationError("kind", "unsupported"); } }, boardWith(), "project", undefined), rejectsWith("artifact_document_unreadable"));
  const unavailable = new Error("database unavailable");
  await assert.rejects(assertWorkspaceArtifactCompatibility({ async getRevision() { throw unavailable; } }, boardWith(), "project", undefined), error => error === unavailable);
});

test("assertWorkspaceArtifactCompatibility batches distinct revisions in one query when getRevisionsBatch is supported", async () => {
  const blank1 = { ...envelope, prototypeId: "art-1", kind: "blank" };
  const blank2 = { ...envelope, prototypeId: "art-2", kind: "blank" };
  const board = boardWith("ui");
  board.elements["placement"] = { ...board.elements["placement"]!, artifactId: "art-1", artifactRevisionId: "rev-1" } as BoardElement;
  board.elements["second"] = { ...board.elements["placement"]!, id: "second", artifactId: "art-2", artifactRevisionId: "rev-2" } as BoardElement;
  board.orderByParent["root"] = ["placement", "second"];
  let batchCalls = 0;
  let singleCalls = 0;
  const batchReader = {
    async getRevision() {
      singleCalls++;
      return undefined;
    },
    async getRevisionsBatch(ids: readonly string[]) {
      batchCalls++;
      assert.deepEqual(ids, ["rev-1", "rev-2"]);
      return new Map([
        ["rev-1", { artifactId: "art-1", projectId: "project", document: blank1 }],
        ["rev-2", { artifactId: "art-2", projectId: "project", document: blank2 }],
      ]);
    },
  };
  await assertWorkspaceArtifactCompatibility(batchReader, board, "project", undefined);
  assert.equal(batchCalls, 1);
  assert.equal(singleCalls, 0);
});
