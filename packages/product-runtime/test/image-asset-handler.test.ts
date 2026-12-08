import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { test } from "node:test";

import type {
  PostgresImageArtifactStore,
  StoredImageArtifactRevision,
  WriteImageArtifactRevisionInput,
} from "@societas/persistence-postgres";

import { createImageAssetHandler } from "../src/index.js";

const NOW = "2026-08-01T05:00:00.000Z";

function png(width = 2, height = 3): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10], 0);
  bytes.set(new TextEncoder().encode("IHDR"), 12);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

test("Image asset handler uploads metadata and serves protected binary content", async () => {
  let stored: StoredImageArtifactRevision | undefined;
  const content = png();
  const store = {
    async writeRevision(input: WriteImageArtifactRevisionInput) {
      stored = {
        artifact: structuredClone(input.artifact),
        revision: structuredClone(input.revision),
        mediaType: input.mediaType,
        width: input.width,
        height: input.height,
        sizeBytes: input.sizeBytes,
      };
      return stored;
    },
    async getRevision(projectId: string, revisionId: string) {
      return stored?.artifact.projectId === projectId && stored.revision.id === revisionId ? stored : undefined;
    },
    async readContent(projectId: string, revisionId: string) {
      const record = stored?.artifact.projectId === projectId && stored.revision.id === revisionId ? stored : undefined;
      return record === undefined ? undefined : { record, bytes: content };
    },
  } as unknown as PostgresImageArtifactStore;
  const handler = createImageAssetHandler(store, {
    projectId: "project-1",
    actorId: "human-1",
    authorizeProject: (projectId) => projectId === "project-1",
  }, { now: () => NOW });

  const uploaded = await handler({
    method: "POST",
    path: "/api/projects/project-1/image-assets/uploads",
    body: {
      idempotencyKey: "upload-1",
      fileName: "pixel.png",
      mediaType: "image/png",
      bytesBase64: Buffer.from(content).toString("base64"),
    },
  });
  assert.equal(uploaded.statusCode, 201);
  const view = uploaded.body as { artifactId: string; revisionId: string; contentUrl: string; width: number; height: number };
  assert.equal(view.width, 2);
  assert.equal(view.height, 3);
  assert.match(view.contentUrl, new RegExp(`${encodeURIComponent(view.revisionId)}/content$`, "u"));
  assert.equal(stored?.revision.provenance.source, "upload");

  const served = await handler({ method: "GET", path: view.contentUrl });
  assert.equal(served.statusCode, 200);
  assert.ok(Buffer.isBuffer(served.body));
  assert.deepEqual(served.body, Buffer.from(content));
  assert.equal(served.headers?.["content-type"], "image/png");
  assert.equal(served.headers?.["content-security-policy"], "default-src 'none'; img-src data:; sandbox");
  assert.equal(served.headers?.["cache-control"], "private, no-store");
  assert.equal(served.headers?.["x-canvas-content-hash"], stored?.revision.contentHash);

  const hidden = await handler({ method: "GET", path: view.contentUrl.replace("project-1", "project-2") });
  assert.equal(hidden.statusCode, 404);
});
