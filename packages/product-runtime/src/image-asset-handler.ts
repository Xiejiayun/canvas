import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import type { Artifact, ArtifactRevision, ImageRecipe, Provenance } from "@societas/artifacts";
import {
  ImageArtifactStoreError,
  type PostgresImageArtifactStore,
  type StoredImageArtifactRevision,
  type WriteImageArtifactRevisionInput,
} from "@societas/persistence-postgres";

import { inspectImageBytes } from "./workflow-image-provider.js";

export interface ImageAssetHandlerConfig {
  projectId: string;
  actorId: string;
  authorizeProject(projectId: string): boolean;
}

export interface ImageAssetHandlerIdentity {
  now(): string;
}

interface RequestEnvelope {
  method: string;
  path: string;
  body?: unknown;
}

export interface ImageAssetHandlerResponse {
  statusCode: number;
  body: unknown;
  headers?: Record<string, string>;
}

const DEFAULT_IDENTITY: ImageAssetHandlerIdentity = { now: () => new Date().toISOString() };

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function closed(value: unknown, fields: readonly string[]): Record<string, unknown> | undefined {
  const item = object(value);
  const allowed = new Set(fields);
  return item !== undefined && Reflect.ownKeys(item).every((key) => typeof key === "string" && allowed.has(key)) ? item : undefined;
}

function request(value: unknown): RequestEnvelope | undefined {
  const item = closed(value, ["method", "path", "body"]);
  return item === undefined || typeof item["method"] !== "string" || typeof item["path"] !== "string"
    ? undefined
    : { method: item["method"], path: item["path"], ...(item["body"] === undefined ? {} : { body: item["body"] }) };
}

function decode(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  try {
    const decoded = decodeURIComponent(value);
    return decoded.length > 0 && decoded.length <= 240 && !decoded.includes("/") ? decoded : undefined;
  } catch {
    return undefined;
  }
}

function rejection(statusCode: number, code: string, message: string): ImageAssetHandlerResponse {
  return { statusCode, body: { rejection: { code, message } } };
}

function stableId(prefix: string, projectId: string, actorId: string, idempotencyKey: string): string {
  const digest = createHash("sha256").update(`${prefix}\u0000${projectId}\u0000${actorId}\u0000${idempotencyKey}`).digest("hex").slice(0, 32);
  return `${prefix}:${digest}`;
}

function bytes(value: unknown): Uint8Array | undefined {
  if (typeof value !== "string" || value.length < 4 || value.length > 28_000_000 || value.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(value)) return undefined;
  const decoded = Buffer.from(value, "base64");
  return decoded.length > 0 && decoded.length <= 20_000_000 ? decoded : undefined;
}

export function imageAssetView(record: StoredImageArtifactRevision): Record<string, unknown> {
  return {
    schemaVersion: 1,
    artifactId: record.artifact.id,
    revisionId: record.revision.id,
    revisionNumber: record.revision.revisionNumber,
    contentUrl: `/api/projects/${encodeURIComponent(record.artifact.projectId)}/image-assets/${encodeURIComponent(record.revision.id)}/content`,
    mediaType: record.mediaType,
    width: record.width,
    height: record.height,
    sizeBytes: record.sizeBytes,
    contentHash: record.revision.contentHash,
    recipe: structuredClone(record.revision.recipe),
    provenance: structuredClone(record.revision.provenance),
    createdAt: record.revision.createdAt,
  };
}

function storeStatus(error: unknown): ImageAssetHandlerResponse {
  if (error instanceof ImageArtifactStoreError) {
    if (error.code === "conflicting_record") return rejection(409, "image_asset_conflict", error.message);
    if (error.code === "missing_record") return rejection(404, "image_asset_not_found", "Image asset was not found.");
    return rejection(422, "image_asset_invalid", error.message);
  }
  return rejection(500, "image_asset_failed", error instanceof Error ? error.message : "Image asset request failed.");
}

export function createImageAssetHandler(
  store: PostgresImageArtifactStore,
  config: ImageAssetHandlerConfig,
  identity: ImageAssetHandlerIdentity = DEFAULT_IDENTITY,
) {
  return async (raw: unknown): Promise<ImageAssetHandlerResponse> => {
    const envelope = request(raw);
    if (envelope === undefined) return rejection(400, "invalid_image_asset_request", "Image asset request is invalid.");
    const [pathname] = envelope.path.split("?", 1);
    const uploadMatch = /^\/api\/projects\/([^/]+)\/image-assets\/uploads$/u.exec(pathname!);
    const contentMatch = /^\/api\/projects\/([^/]+)\/image-assets\/([^/]+)\/content$/u.exec(pathname!);
    const revisionMatch = /^\/api\/projects\/([^/]+)\/image-assets\/([^/]+)$/u.exec(pathname!);
    const projectId = decode(uploadMatch?.[1] ?? contentMatch?.[1] ?? revisionMatch?.[1]);
    if (projectId === undefined || projectId !== config.projectId || !config.authorizeProject(projectId)) {
      return rejection(404, "image_asset_not_found", "Image asset was not found.");
    }
    try {
      if (uploadMatch !== null && envelope.method === "POST") {
        const body = closed(envelope.body, ["idempotencyKey", "fileName", "mediaType", "bytesBase64"]);
        const idempotencyKey = body?.["idempotencyKey"];
        const fileName = body?.["fileName"];
        const mediaType = body?.["mediaType"];
        const imageBytes = bytes(body?.["bytesBase64"]);
        if (
          body === undefined
          || typeof idempotencyKey !== "string"
          || idempotencyKey.length < 1
          || idempotencyKey.length > 512
          || typeof fileName !== "string"
          || fileName.length < 1
          || fileName.length > 240
          || typeof mediaType !== "string"
          || imageBytes === undefined
        ) return rejection(400, "invalid_image_upload", "Image upload is invalid or exceeds 20 MB.");
        const inspected = inspectImageBytes(imageBytes, mediaType);
        const createdAt = identity.now();
        const artifactId = stableId("image", projectId, config.actorId, idempotencyKey);
        const revisionId = stableId("image-revision", projectId, config.actorId, idempotencyKey);
        const contentHash = `sha256:${createHash("sha256").update(imageBytes).digest("hex")}`;
        const recipe: ImageRecipe = { kind: "image", schemaVersion: 1, sourceBlobId: contentHash, steps: [] };
        const provenance: Provenance = {
          schemaVersion: 1,
          source: "upload",
          toolVersions: { "canvas-image-upload": "1.0.0" },
          inputRevisionIds: [],
          safetyResults: [{ checkId: "image-structure", status: "passed" }],
          recipeSchemaVersion: 1,
        };
        const artifact: Artifact = { id: artifactId, projectId, kind: "image", currentRevisionId: revisionId, createdBy: config.actorId, createdAt };
        const revision: ArtifactRevision = {
          id: revisionId,
          artifactId,
          revisionNumber: 1,
          schemaVersion: 1,
          recipe,
          sourceBlobIds: [contentHash],
          outputBlobIds: [contentHash],
          previewBlobIds: [contentHash],
          metadata: { fileName, mediaType: inspected.mediaType, width: inspected.width, height: inspected.height, sizeBytes: inspected.bytes.length },
          contentHash,
          provenance,
          createdBy: config.actorId,
          createdAt,
        };
        const write: WriteImageArtifactRevisionInput = {
          artifact,
          revision,
          actorId: config.actorId,
          idempotencyKey,
          bytes: inspected.bytes,
          mediaType: inspected.mediaType,
          width: inspected.width,
          height: inspected.height,
          sizeBytes: inspected.bytes.length,
        };
        let saved: StoredImageArtifactRevision;
        try {
          saved = await store.writeRevision(write);
        } catch (error) {
          if (!(error instanceof ImageArtifactStoreError) || error.code !== "conflicting_record") throw error;
          // Upload timestamps are server-generated. A committed retry (including
          // a concurrent first write) must reuse those times, then pass the same
          // strict idempotency hash check for every other field in the store.
          const prior = await store.getRevision(projectId, revisionId);
          if (prior === undefined) throw error;
          saved = await store.writeRevision({
            ...write,
            artifact: { ...artifact, createdAt: prior.artifact.createdAt },
            revision: { ...revision, createdAt: prior.revision.createdAt },
          });
        }
        return { statusCode: 201, body: imageAssetView(saved) };
      }
      const revisionId = decode(contentMatch?.[2] ?? revisionMatch?.[2]);
      if (revisionId === undefined) return rejection(404, "image_asset_not_found", "Image asset was not found.");
      if (contentMatch !== null && envelope.method === "GET") {
        const content = await store.readContent(projectId, revisionId, config.actorId);
        return content === undefined
          ? rejection(404, "image_asset_not_found", "Image asset was not found.")
          : {
            statusCode: 200,
            body: Buffer.isBuffer(content.bytes)
              ? content.bytes
              : Buffer.from(content.bytes.buffer, content.bytes.byteOffset, content.bytes.byteLength),
            headers: {
              "content-type": content.record.mediaType,
              "content-length": String(content.bytes.length),
              "cache-control": "private, no-store",
              "content-security-policy": "default-src 'none'; img-src data:; sandbox",
              "x-content-type-options": "nosniff",
              "x-canvas-content-hash": content.record.revision.contentHash,
            },
          };
      }
      if (revisionMatch !== null && envelope.method === "GET") {
        const record = await store.getRevision(projectId, revisionId);
        return record === undefined
          ? rejection(404, "image_asset_not_found", "Image asset was not found.")
          : { statusCode: 200, body: imageAssetView(record) };
      }
      return rejection(405, "image_asset_method_not_allowed", "Image asset method is not allowed.");
    } catch (error) {
      return storeStatus(error);
    }
  };
}
