import {
  ContextContractRejected,
  validateProjectContextRevision,
  type ProjectContextRevision,
} from "@societas/project-context";
import {
  ProjectContextStoreError,
  type ProjectContextSaveInput,
  type ProjectContextSaveResult,
} from "@societas/persistence-postgres";

export interface ProjectContextReadPort {
  getCurrent(projectId: string): Promise<ProjectContextRevision | undefined>;
}

export interface ProjectContextSavePort {
  save(input: ProjectContextSaveInput): Promise<ProjectContextSaveResult>;
}

export interface ProjectContextHandlerConfig {
  tenantId: string;
  projectId: string;
  boardId: string;
  actorId: string;
  authorizeProject(projectId: string): boolean;
  now(): string;
  newId(): string;
}

type HandlerResponse = { statusCode: number; body: unknown };

class ProjectContextRequestError extends Error {}

function rejection(statusCode: number, code: string, message: string, detail?: Record<string, unknown>): HandlerResponse {
  return { statusCode, body: { rejection: { code, message, ...(detail === undefined ? {} : { detail }) } } };
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new ProjectContextRequestError(`${path} must be an object`);
  return value as Record<string, unknown>;
}

function exact(value: Record<string, unknown>, fields: readonly string[], path: string): void {
  const allowed = new Set(fields);
  const unexpected = Object.keys(value).find((field) => !allowed.has(field));
  if (unexpected !== undefined) throw new ProjectContextRequestError(`${path}.${unexpected} is not allowed`);
}

function nonNegativeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) throw new ProjectContextRequestError(`${path} must be a non-negative safe integer`);
  return Number(value);
}

function requiredString(value: unknown, path: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new ProjectContextRequestError(`${path} must be a non-empty string`);
  return value.trim();
}

function route(path: string): string | undefined {
  const pathname = path.split("?", 1)[0] ?? "";
  const match = /^\/api\/projects\/([^/]+)\/context$/u.exec(pathname);
  if (match === null) return undefined;
  try {
    const projectId = decodeURIComponent(match[1]!);
    return projectId.length === 0 ? undefined : projectId;
  } catch {
    return undefined;
  }
}

export function createProjectContextHandler(
  reader: ProjectContextReadPort,
  saver: ProjectContextSavePort,
  config: ProjectContextHandlerConfig,
) {
  return async (raw: unknown): Promise<HandlerResponse> => {
    try {
      const request = record(raw, "request");
      // Native-capable clients attach this transport metadata to every API request.
      exact(request, ["method", "path", "body", "artifactCapabilities"], "request");
      const method = requiredString(request["method"], "request.method");
      const path = requiredString(request["path"], "request.path");
      const projectId = route(path);
      if (projectId === undefined || !config.authorizeProject(projectId) || projectId !== config.projectId) {
        return rejection(404, "project_context_not_found", "Project context was not found");
      }
      if (method === "GET") {
        if (request["body"] !== undefined) return rejection(400, "invalid_request", "GET context requests cannot contain a body");
        const context = await reader.getCurrent(projectId);
        return context === undefined
          ? rejection(404, "project_context_not_found", "Project context was not found")
          : { statusCode: 200, body: { context } };
      }
      if (method !== "POST") return rejection(405, "method_not_allowed", "Project context supports GET and POST");
      const body = record(request["body"], "request.body");
      exact(body, [
        "expectedRevisionNumber", "expectedBoardRevision", "idempotencyKey", "projectGoals", "targetAudiences",
        "brandVoice", "semanticRationale", "accessibilityPolicy", "forbiddenPatterns", "designSystemRevisionId",
      ], "request.body");
      const expectedRevisionNumber = nonNegativeInteger(body["expectedRevisionNumber"], "request.body.expectedRevisionNumber");
      const expectedBoardRevision = nonNegativeInteger(body["expectedBoardRevision"], "request.body.expectedBoardRevision");
      const idempotencyKey = requiredString(body["idempotencyKey"], "request.body.idempotencyKey");
      const current = await reader.getCurrent(projectId);
      const currentNumber = current?.revisionNumber ?? 0;
      if (currentNumber !== expectedRevisionNumber && currentNumber !== expectedRevisionNumber + 1) {
        return rejection(409, "project_context_changed", "Project context changed", {
          expectedRevisionNumber,
          currentRevisionNumber: currentNumber,
        });
      }
      const createdAt = config.now();
      const revision: ProjectContextRevision = {
        id: config.newId(),
        projectId,
        revisionNumber: expectedRevisionNumber + 1,
        ...(expectedRevisionNumber === 0 ? {} : {
          parentRevisionId: currentNumber === expectedRevisionNumber ? current!.id : current!.parentRevisionId!,
        }),
        projectGoals: body["projectGoals"] as string[],
        targetAudiences: body["targetAudiences"] as string[],
        brandVoice: body["brandVoice"] as string[],
        semanticRationale: body["semanticRationale"] as ProjectContextRevision["semanticRationale"],
        accessibilityPolicy: body["accessibilityPolicy"] as ProjectContextRevision["accessibilityPolicy"],
        forbiddenPatterns: body["forbiddenPatterns"] as string[],
        ...(body["designSystemRevisionId"] === undefined ? {} : {
          designSystemRevisionId: body["designSystemRevisionId"] as string,
        }),
        createdBy: config.actorId,
        createdAt,
      };
      validateProjectContextRevision(revision);
      const result = await saver.save({
        projectContext: { revision, expectedRevisionNumber, actorId: config.actorId, idempotencyKey },
        board: {
          boardId: config.boardId,
          expectedBoardRevision,
          context: {
            tenantId: config.tenantId,
            actor: { actorId: config.actorId, actorType: "human" },
            transactionId: config.newId(),
            acceptedAt: createdAt,
            snapshotId: config.newId(),
            outboxEventId: config.newId(),
            correlationId: `project-context-save:${idempotencyKey}`,
          },
        },
      });
      return result.status === "conflict"
        ? rejection(409, "project_context_board_conflict", "Board changed before Project context could be bound", { rejection: result.board.rejection })
        : { statusCode: 200, body: { context: result.revision, boardTransaction: result.board.transaction } };
    } catch (error) {
      if (error instanceof ProjectContextStoreError) {
        const status = error.code === "conflicting_record" ? 409 : error.code === "missing_record" ? 404 : 422;
        return rejection(status, `project_context_${error.code}`, error.message, error.detail);
      }
      if (error instanceof ProjectContextRequestError || error instanceof ContextContractRejected) {
        return rejection(400, "invalid_request", error.message);
      }
      throw error;
    }
  };
}
