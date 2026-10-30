import assert from "node:assert/strict";
import test from "node:test";
import { initialPosterScene } from "@societas/poster-core";
import { parsePlacementMutation, parseArtifactPlacementMutation } from "../src/index.js";

const now = "2026-10-30T00:00:00.000Z";
const target = { placementId: "placement", artifactId: "artifact", revisionId: "r1", elementRevision: 1 };
const base = { mutationId: "stable-write", clientTimestamp: now };
test("native mutation protocol requires an exact resource manifest and explicit previous placement", () => {
  const document = { schemaVersion: 1, kind: "poster", prototypeId: "artifact", name: "Poster", createdAt: now, updatedAt: now,
    content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } };
  const placement = { placementId: "new", x: 0, y: 0, width: 400, height: 300 };
  const create = { ...base, operation: "create", document, placement, resources: [] };
  assert.deepEqual(parseArtifactPlacementMutation(create), create);
  assert.throws(() => parsePlacementMutation(create));
  const save = { ...base, operation: "save", target, expectedHeadRevisionId: "r1", document, resources: [], keepPreviousPlacement: placement };
  assert.deepEqual(parseArtifactPlacementMutation(save), save);
  assert.throws(() => parseArtifactPlacementMutation({ ...save, resources: undefined }));
  assert.throws(() => parseArtifactPlacementMutation({ ...save, keepPreviousPlacement: { ...placement, height: -1 } }));
  assert.throws(() => parseArtifactPlacementMutation({ ...save, resources: [{ hash: `sha256:${"1".repeat(64)}`, source: { kind: "upload", uploadId: "unreferenced" } }] }));
  assert.throws(() => parseArtifactPlacementMutation({ ...create, document: { ...document, schemaVersion: 2 } }));
});
test("placement v1 distinguishes all three identities and requires element CAS", () => {
  const request = { ...base, operation: "pin", target, revisionId: "r2" };
  assert.deepEqual(parsePlacementMutation(request), request);
  for (const invalid of [
    { ...request, target: { ...target, elementRevision: undefined } },
    { ...request, target: { ...target, elementRevision: 0 } },
    { ...request, actorId: "spoof" },
    { ...request, boardId: "spoof" },
    { ...request, artifactCapabilities: { protocolVersion: 1 } },
    { ...request, clientTimestamp: "2026-02-31T00:00:00.000Z" },
  ]) assert.throws(() => parsePlacementMutation(invalid));
});
test("placement DTO rejects native documents and unsafe JSON before cloning", () => {
  const document = { schemaVersion: 1, kind: "blank", prototypeId: "artifact", name: "Blank", createdAt: now, updatedAt: now };
  const request = { ...base, operation: "save", target, expectedHeadRevisionId: "r1", document };
  assert.equal(parsePlacementMutation(request).operation, "save");
  assert.throws(() => parsePlacementMutation({ ...request, document: { ...document, kind: "poster" } }));
  assert.throws(() => parsePlacementMutation({ ...request, document: { ...document, kind: "poster", content: { format: "canvas-poster/1", scene: initialPosterScene(), resources: {} } } }));
  let getterCalled = false;
  const getter = Object.defineProperty({}, "operation", { enumerable: true, get() { getterCalled = true; return "remove"; } });
  assert.throws(() => parsePlacementMutation(getter));
  assert.equal(getterCalled, false);
  assert.throws(() => parsePlacementMutation({ ...base, operation: "update", target, patch: { x: Infinity } }));
  assert.throws(() => parsePlacementMutation({ ...base, operation: "update", target, patch: {} }));
  assert.throws(() => parsePlacementMutation({ ...base, operation: "place", source: { artifactId: "artifact", revisionId: "r1" }, placement: { placementId: "new", x: 0, y: 0, width: 0, height: 100 } }));
});
