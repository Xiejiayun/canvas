import type { BoardElement, ID } from "@societas/board-schema";
import type { BoardSnapshotRecord } from "@societas/persistence-ports";

export interface WorkspaceReadPort {
  getLatestBoardSnapshot(boardId: ID): Promise<BoardSnapshotRecord | undefined>;
}

export interface WorkspaceReadConfig {
  projectId: ID;
  boardId: ID;
}

interface HandlerResponse {
  statusCode: number;
  body: unknown;
}

function rejection(statusCode: number, code: string, message: string): HandlerResponse {
  return { statusCode, body: { rejection: { code, message } } };
}

function requestEnvelope(raw: unknown): { method: string; path: string } | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  return typeof record["method"] === "string" && typeof record["path"] === "string"
    ? { method: record["method"], path: record["path"] }
    : undefined;
}

function prototypePlacement(element: BoardElement): Record<string, unknown> | undefined {
  if (element.type !== "ui" && element.type !== "diagram") return undefined;
  return {
    elementId: element.id,
    kind: element.type,
    artifactId: element.artifactId,
    artifactRevisionId: element.artifactRevisionId,
    width: element.width,
    height: element.height,
    transform: element.transform,
    opacity: element.opacity,
    visible: element.visible,
    locked: element.locked,
  };
}

export function createWorkspaceReadHandler(
  port: WorkspaceReadPort,
  config: WorkspaceReadConfig,
) {
  return async (raw: unknown): Promise<HandlerResponse> => {
    const request = requestEnvelope(raw);
    if (request === undefined) {
      return rejection(400, "invalid_workspace_request", "Workspace request is malformed.");
    }

    const path = request.path.split("?", 1)[0] ?? "";
    const match = /^\/api\/projects\/([^/]+)\/workspace$/.exec(path);
    if (request.method !== "GET" || match === null) {
      return rejection(
        501,
        "workspace_route_not_available",
        "This product workspace route is not available yet.",
      );
    }

    const encodedProjectId = match[1];
    if (encodedProjectId === undefined) {
      return rejection(400, "invalid_project_id", "Project id is missing.");
    }
    let projectId: string;
    try {
      projectId = decodeURIComponent(encodedProjectId);
    } catch {
      return rejection(400, "invalid_project_id", "Project id is not valid URL encoding.");
    }
    if (projectId !== config.projectId) {
      return rejection(404, "project_not_found", "Project was not found.");
    }

    const snapshot = await port.getLatestBoardSnapshot(config.boardId);
    if (snapshot === undefined || snapshot.document.projectId !== projectId) {
      return rejection(404, "workspace_not_found", "Project workspace was not found.");
    }

    return {
      statusCode: 200,
      body: {
        schemaVersion: 1,
        projectId,
        boardId: config.boardId,
        board: snapshot.document,
        prototypes: Object.values(snapshot.document.elements)
          .map(prototypePlacement)
          .filter((placement) => placement !== undefined),
        generations: [],
        conversation: [],
      },
    };
  };
}
