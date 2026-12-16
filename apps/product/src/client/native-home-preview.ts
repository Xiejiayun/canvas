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
  | { mode: "web"; actorId: string; projectId?: string; fetcher?: typeof fetch }
  | { mode: "desktop"; actorId: string; api: LocalArtifactStorageApi }): HomeNativeThumbnailResolver {
  return (sessionId, workspace) => {
    if (!sessionId || !workspace.projectId || !options.actorId) return undefined;
    if (options.mode === "desktop") return {
      scope: { actorId: options.actorId, projectId: workspace.projectId, desktopSessionId: sessionId },
      port: createDesktopNativeArtifactPort(options.api, sessionId),
    };
    const boardId = workspace.boardId ?? sessionId;
    return { scope: { actorId: options.actorId, projectId: workspace.projectId }, port: createNativeArtifactHttpPort(workspace.projectId, boardId, options.fetcher) };
  };
}
