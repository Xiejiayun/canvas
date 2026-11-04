import type { LocalArtifactStorageApi } from "../../../desktop/src/shared/artifact-storage";
import type { WorkspaceSnapshot } from "./model";
import { createNativeArtifactHttpPort, type NativeArtifactPort } from "./native-artifact-api";
import { createDesktopNativeArtifactPort } from "./native-artifact-workspace";
import type { NativeThumbnailScope } from "./native-thumbnail-cache";

export type HomePreviewIdentity = Pick<WorkspaceSnapshot, "projectId" | "boardId">;
export interface HomeNativeThumbnailSource { scope: NativeThumbnailScope; port: NativeArtifactPort }
export type HomeNativeThumbnailResolver = (sessionId: string, workspace: HomePreviewIdentity) => HomeNativeThumbnailSource | undefined;

/** Home may preview many sessions while a different Canvas is open. */
export function createHomeNativeThumbnailResolver(options:
  | { mode: "web"; actorId: string; projectId: string; fetcher?: typeof fetch }
  | { mode: "desktop"; actorId: string; api: LocalArtifactStorageApi }): HomeNativeThumbnailResolver {
  return (sessionId, workspace) => {
    if (!sessionId || !workspace.projectId) return undefined;
    if (options.mode === "desktop") return {
      scope: { actorId: options.actorId, projectId: workspace.projectId, desktopSessionId: sessionId },
      port: createDesktopNativeArtifactPort(options.api, sessionId),
    };
    if (workspace.projectId !== options.projectId || workspace.boardId !== sessionId) return undefined;
    return { scope: { actorId: options.actorId, projectId: options.projectId }, port: createNativeArtifactHttpPort(options.projectId, sessionId, options.fetcher) };
  };
}
