import assert from "node:assert/strict";
import { test } from "node:test";

import {
  CodeProjectValidationError,
  validateCodeProjectArtifact,
  validateCodeProjectManifest,
  validateCodeProjectRevision,
} from "../src/index.js";

const digest = (character: string): string => `sha256:${character.repeat(64)}`;

function manifest(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    framework: "react",
    buildTool: "vite",
    language: "typescript",
    packageManager: "pnpm",
    packageManagerVersion: "10.33.0",
    runtime: "node",
    runtimeVersion: "24.4.1",
    executorImageDigest: digest("a"),
    dependencyManifestPath: "package.json",
    lockfilePath: "pnpm-lock.yaml",
    entrypoints: [{ name: "app", path: "src/main.tsx", kind: "application" }],
    environment: [{ name: "PUBLIC_API_BASE", type: "url", required: false }],
    runtimeCapability: "client-react-vite-typescript",
  };
}

function revision(): Record<string, unknown> {
  return {
    revisionId: "revision-1",
    artifactId: "artifact-1",
    projectId: "project-1",
    revisionNumber: 1,
    tree: [
      { path: "package.json", mode: "text", blobHash: digest("b"), mediaType: "application/json", sizeBytes: 2 },
      { path: "pnpm-lock.yaml", mode: "text", blobHash: digest("c"), mediaType: "text/yaml", sizeBytes: 2 },
      { path: "src/main.tsx", mode: "text", blobHash: digest("d"), mediaType: "text/typescript-jsx", sizeBytes: 20 },
    ],
    treeHash: digest("e"),
    manifestHash: digest("f"),
    manifest: manifest(),
    assetBlobHashes: [digest("1")],
    provenance: {
      source: "agent",
      inputRevisionIds: ["prototype-revision-1"],
      toolDigests: { generator: digest("2") },
      recipeDigest: digest("3"),
    },
    createdBy: "actor-1",
    createdAt: "2026-07-18T05:00:00Z",
  };
}

function invalid(fn: () => unknown, code?: CodeProjectValidationError["code"]): void {
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof CodeProjectValidationError);
    if (code !== undefined) assert.equal(error.code, code);
    return true;
  });
}

test("artifact identity is closed and owns no mutable current revision", () => {
  const artifact = {
    artifactId: "artifact-1",
    projectId: "project-1",
    kind: "code_project",
    createdBy: "actor-1",
    createdAt: "2026-07-18T05:00:00Z",
  };
  assert.doesNotThrow(() => validateCodeProjectArtifact(artifact));
  invalid(() => validateCodeProjectArtifact({ ...artifact, currentRevisionId: "revision-1" }), "unexpected_field");
});

test("manifest pins the P0 toolchain and contains schema-only environment fields", () => {
  assert.doesNotThrow(() => validateCodeProjectManifest(manifest()));
  invalid(
    () =>
      validateCodeProjectManifest({
        ...manifest(),
        environment: [{ name: "API_TOKEN", type: "string", required: true, value: "secret" }],
      }),
    "unexpected_field",
  );
});

test("revision accepts a normalized content-addressed root tree", () => {
  assert.doesNotThrow(() => validateCodeProjectRevision(revision()));
});

test("successors require exactly one non-self parent and roots require none", () => {
  invalid(() => validateCodeProjectRevision({ ...revision(), revisionNumber: 2 }), "missing_field");
  invalid(() => validateCodeProjectRevision({ ...revision(), parentRevisionId: "revision-0" }), "invariant_violation");
  invalid(
    () =>
      validateCodeProjectRevision({
        ...revision(),
        revisionNumber: 2,
        parentRevisionId: "revision-1",
      }),
    "invariant_violation",
  );
  assert.doesNotThrow(() =>
    validateCodeProjectRevision({
      ...revision(),
      revisionId: "revision-2",
      revisionNumber: 2,
      parentRevisionId: "revision-1",
    }),
  );
});

test("tree paths are normalized, unique, sorted, and manifest-pinned", () => {
  const base = revision();
  const tree = base["tree"] as Record<string, unknown>[];
  invalid(() => validateCodeProjectRevision({ ...base, tree: [tree[1], tree[0], tree[2]] }), "invariant_violation");
  invalid(
    () => validateCodeProjectRevision({ ...base, tree: [{ ...tree[0], path: "../package.json" }, ...tree.slice(1)] }),
    "invalid_value",
  );
  invalid(() => validateCodeProjectRevision({ ...base, tree: tree.slice(1) }), "invariant_violation");
  invalid(
    () =>
      validateCodeProjectRevision({
        ...base,
        tree: tree.map((entry) =>
          entry["path"] === "src/main.tsx" ? { ...entry, mode: "binary" } : entry,
        ),
      }),
    "invariant_violation",
  );
});

test("digest, capability, environment, and root objects are closed", () => {
  invalid(() => validateCodeProjectRevision({ ...revision(), treeHash: "not-a-digest" }), "invalid_value");
  invalid(() => validateCodeProjectManifest({ ...manifest(), runtimeCapability: "server" }), "invalid_value");
  invalid(
    () => validateCodeProjectManifest({ ...manifest(), environment: [{ name: "lowercase", type: "string", required: true }] }),
    "invalid_value",
  );
  invalid(() => validateCodeProjectRevision({ ...revision(), dataRevisionId: "data-1" }), "unexpected_field");
});
