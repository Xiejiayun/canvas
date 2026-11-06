import type { ArtifactPlacementMutationResult, NativeArtifactDocument } from "@societas/editable-artifact-contracts";
import type { LocalArtifactStorageApi } from "../../../desktop/src/shared/artifact-storage";
import type { NativeArtifactPort } from "./native-artifact-api";
import type { NativeDraftScope, NativeDraftStore } from "./native-artifact-drafts";
import type { ResourceSource } from "./resource-library";
import type { NativeEditRequest, NativeEditSubmissionAcknowledgement } from "./native-edit-request";
import { createDesktopNativeUserReviewPort } from "./native-user-review-api";

export interface NativeArtifactWorkspace {
  scope: Omit<NativeDraftScope, "placementId" | "artifactId">;
  port: NativeArtifactPort;
  store: NativeDraftStore;
  create(kind: "poster" | "scene"): Promise<void>;
  fromScene?(source: ResourceSource): Promise<string>;
  edit?(request: NativeEditRequest): Promise<NativeEditSubmissionAcknowledgement>;
  saved(receipt: ArtifactPlacementMutationResult, document: NativeArtifactDocument): Promise<void>;
}
export function createDesktopNativeArtifactPort(api: LocalArtifactStorageApi, sessionId: string): NativeArtifactPort {
  return {
    reviews: createDesktopNativeUserReviewPort(api, sessionId),
    async stage(resource, bytes, uploadId) { await api.stageResource({ sessionId, resource, bytes, uploadId }); },
    async read(resource, source) {
      if (source.kind === "draft") throw new Error("桌面恢复资源来自完整本机草稿，不能读取 Web 私有草稿。");
      return api.readResource({ sessionId, resource, source });
    },
    mutate: mutation => api.mutate({ sessionId, mutation }),
  };
}
