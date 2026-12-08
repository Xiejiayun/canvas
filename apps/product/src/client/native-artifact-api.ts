import { validateArtifactResourceRef, type ArtifactResourceRef } from "@societas/blob-store-contracts";
import { ARTIFACT_RESOURCE_MAX_BYTES, ARTIFACT_RESOURCE_MEDIA_TYPES, type ArtifactPlacementMutation, type ArtifactPlacementMutationResult, type ArtifactResourceContext, type NativeUserReviewPort } from "@societas/editable-artifact-contracts/browser";
import { ProductApiError } from "./product-adapter";
import { NATIVE_ARTIFACT_HEADERS } from "./native-artifact-capabilities";
import { createNativeUserReviewHttpPort } from "./native-user-review-api";
export interface NativeArtifactPort {
  reviews?: NativeUserReviewPort;
  stage(resource: ArtifactResourceRef, bytes: Uint8Array, uploadId: string): Promise<void>;
  read(resource: ArtifactResourceRef, source: ArtifactResourceContext): Promise<Uint8Array>;
  mutate(mutation: ArtifactPlacementMutation): Promise<ArtifactPlacementMutationResult>;
}
export async function verifyNativeResource(resource: ArtifactResourceRef, bytes: Uint8Array): Promise<void> {
  validateArtifactResourceRef(resource);
  if (resource.sizeBytes !== bytes.length || bytes.length < 1 || bytes.length > ARTIFACT_RESOURCE_MAX_BYTES || !(ARTIFACT_RESOURCE_MEDIA_TYPES as readonly string[]).includes(resource.mediaType)) throw new Error("资源大小或媒体类型不受支持。");
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes).buffer));
  if (`sha256:${Array.from(digest, value => value.toString(16).padStart(2, "0")).join("")}` !== resource.hash) throw new Error("资源字节与已声明的 SHA-256 不一致。");
}
function base64(bytes: Uint8Array): string {
  let text = "";
  for (let offset = 0; offset < bytes.length; offset += 16384) text += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  return btoa(text);
}
function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error("原生资源接口返回无效数据。");
  return value as Record<string, unknown>;
}
export function createNativeArtifactHttpPort(projectId: string, boardId: string, fetcher: typeof fetch = fetch): NativeArtifactPort {
  const base = `/api/projects/${encodeURIComponent(projectId)}`;
  const checked = async (response: Response): Promise<Response> => {
    if (response.ok) return response;
    const body = object(await response.json()), error = object(body["error"] ?? body["rejection"] ?? {});
    throw new ProductApiError(typeof error["message"] === "string" ? error["message"] : `原生资源请求失败 (${response.status})。`, response.status, typeof error["code"] === "string" ? error["code"] : "native_artifact_request_failed");
  };
  return {
    reviews: createNativeUserReviewHttpPort(projectId, fetcher),
    async stage(resource, bytes, uploadId) {
      await verifyNativeResource(resource, bytes);
      const response = await checked(await fetcher(`${base}/artifact-resource-uploads`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ schemaVersion: 1, uploadId, resource, dataBase64: base64(bytes) }) }));
      const body = object(await response.json()), stored = object(body["resource"]);
      if (body["schemaVersion"] !== 1 || body["uploadId"] !== uploadId || stored["hash"] !== resource.hash || stored["sizeBytes"] !== bytes.length || stored["mediaType"] !== resource.mediaType) throw new Error("资源暂存回执与本次上传不一致。");
    },
    async read(resource, source) {
      validateArtifactResourceRef(resource);
      if (resource.sizeBytes < 1 || resource.sizeBytes > ARTIFACT_RESOURCE_MAX_BYTES) throw new Error("资源大小不受支持。");
      const query = new URLSearchParams(source.kind === "upload" ? { uploadId: source.uploadId } : source.kind === "draft" ? { draftId: source.draftId } : { artifactId: source.artifactId, revisionId: source.revisionId });
      const response = await checked(await fetcher(`${base}/artifact-resources/${encodeURIComponent(resource.hash)}?${query}`));
      if (Number(response.headers.get("content-length")) > resource.sizeBytes) { await response.body?.cancel(); throw new Error("资源响应超过声明的大小。"); }
      if (response.body === null) throw new Error("资源响应缺少字节。");
      const reader = response.body.getReader(), bytes = new Uint8Array(resource.sizeBytes);
      let offset = 0;
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          if (offset + chunk.value.length > bytes.length) { await reader.cancel(); throw new Error("资源响应超过声明的大小。"); }
          bytes.set(chunk.value, offset); offset += chunk.value.length;
        }
      } finally { reader.releaseLock(); }
      if (offset !== bytes.length) throw new Error("资源响应不完整。");
      await verifyNativeResource(resource, bytes);
      return bytes;
    },
    async mutate(mutation) {
      const { parseArtifactPlacementMutation } = await import("@societas/editable-artifact-contracts");
      parseArtifactPlacementMutation(mutation);
      const response = await checked(await fetcher(`${base}/artifact-mutations?boardId=${encodeURIComponent(boardId)}`, { method: "POST", headers: { "content-type": "application/json", ...NATIVE_ARTIFACT_HEADERS }, body: JSON.stringify(mutation) }));
      const body = object(await response.json());
      if (body["schemaVersion"] !== 1 || body["mutationId"] !== mutation.mutationId || body["operation"] !== mutation.operation || !Number.isSafeInteger(body["boardRevision"]) || Number(body["boardRevision"]) < 0) throw new Error("保存回执与本次事务不一致。");
      return body as unknown as ArtifactPlacementMutationResult;
    },
  };
}
