import type { ResearchFolderRecord, ResearchSourceRecord } from "@societas/research-sources";
import { ResearchFolderStoreError, type CreateResearchFolderInput } from "@societas/persistence-postgres";

type Response = { statusCode: number; body: unknown };

export interface ResearchFolderPort {
  create(input: CreateResearchFolderInput): Promise<ResearchFolderRecord>;
  get(projectId: string, folderId: string): Promise<ResearchFolderRecord | undefined>;
  list(projectId: string): Promise<ResearchFolderRecord[]>;
}

export interface ResearchFolderHandlerConfig {
  projectId: string;
  actorId: string;
  authorizeProject(projectId: string): boolean;
  now(): string;
  newId(): string;
}

const reject = (statusCode: number, code: string, message: string): Response => ({
  statusCode,
  body: { rejection: { code, message } },
});

const object = (value: unknown): Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("invalid");
  return value as Record<string, unknown>;
};

export function createResearchFolderHandler(
  folderPort: ResearchFolderPort,
  sourceHandler: (raw: unknown) => Promise<Response>,
  config: ResearchFolderHandlerConfig,
) {
  return async (raw: unknown): Promise<Response> => {
    try {
      const request = object(raw);
      if (Object.keys(request).some((key) => !["method", "path", "body"].includes(key))) {
        return reject(400, "invalid_research_folder_request", "Research folder request is not closed");
      }
      const method = String(request["method"] ?? "");
      const url = new URL(String(request["path"] ?? ""), "http://canvas.local");
      const match = /^\/api\/projects\/([^/]+)\/research-folders(?:\/([^/]+))?$/u.exec(url.pathname);
      if (match === null) return reject(404, "research_folder_not_found", "Research folder was not found");

      const projectId = decodeURIComponent(match[1]!);
      const folderId = match[2] === undefined ? undefined : decodeURIComponent(match[2]);
      if (projectId !== config.projectId || !config.authorizeProject(projectId)) {
        return reject(404, "research_folder_not_found", "Research folder was not found");
      }
      if (method === "GET") {
        if (request["body"] !== undefined) {
          return reject(400, "invalid_research_folder_request", "GET requests cannot contain a body");
        }
        if (folderId !== undefined) {
          const record = await folderPort.get(projectId, folderId);
          return record === undefined
            ? reject(404, "research_folder_not_found", "Research folder was not found")
            : { statusCode: 200, body: record };
        }
        return { statusCode: 200, body: { folders: await folderPort.list(projectId) } };
      }
      if (method !== "POST" || folderId !== undefined) {
        return reject(405, "method_not_allowed", "Research folders support collection POST and GET reads");
      }

      const body = object(request["body"]);
      if (Object.keys(body).some((key) => !["name", "files", "idempotencyKey"].includes(key))) {
        return reject(400, "invalid_research_folder_request", "Research folder body is not closed");
      }
      const name = typeof body["name"] === "string" ? body["name"].trim() : "";
      const idempotencyKey = typeof body["idempotencyKey"] === "string" ? body["idempotencyKey"].trim() : "";
      if (
        name.length < 1 ||
        name.length > 120 ||
        idempotencyKey.length < 1 ||
        idempotencyKey.length > 200 ||
        !Array.isArray(body["files"]) ||
        body["files"].length < 1 ||
        body["files"].length > 10
      ) {
        return reject(
          400,
          "invalid_research_folder_request",
          "Folder requires a name, idempotency key, and 1 to 10 files",
        );
      }

      const sources: ResearchSourceRecord[] = [];
      for (let index = 0; index < body["files"].length; index += 1) {
        const file = object(body["files"][index]);
        if (Object.keys(file).some((key) => !["fileName", "mediaType", "contentBase64"].includes(key))) {
          return reject(400, "invalid_research_folder_request", `files[${index}] is not closed`);
        }
        const response = await sourceHandler({
          method: "POST",
          path: `/api/projects/${encodeURIComponent(projectId)}/research-sources`,
          body: { kind: "file", ...file, idempotencyKey: `${idempotencyKey}:file:${index}` },
        });
        if (response.statusCode !== 201) return response;
        sources.push(response.body as ResearchSourceRecord);
      }

      const createdAt = config.now();
      const id = config.newId();
      const revisionId = config.newId();
      const members = sources.map((source, index) => ({
        ordinal: index,
        sourceId: source.source.id,
        sourceRevisionId: source.revision.id,
        fileName: source.revision.kind === "file" ? source.revision.fileName : "",
        contentHash: source.revision.contentHash,
      }));
      const record = await folderPort.create({
        folder: {
          id,
          projectId,
          name,
          currentRevisionId: revisionId,
          currentRevisionNumber: 1,
          createdBy: config.actorId,
          createdAt,
          updatedAt: createdAt,
        },
        revision: {
          id: revisionId,
          folderId: id,
          projectId,
          revisionNumber: 1,
          members,
          createdBy: config.actorId,
          createdAt,
        },
        actorId: config.actorId,
        idempotencyKey,
      });
      return { statusCode: 201, body: { ...record, sources } };
    } catch (error) {
      if (error instanceof ResearchFolderStoreError) {
        const status = error.code === "conflicting_record" ? 409 : error.code === "corrupt_record" ? 500 : 422;
        return reject(status, `research_folder_${error.code}`, error.message);
      }
      return reject(
        400,
        "invalid_research_folder_request",
        error instanceof Error ? error.message : String(error),
      );
    }
  };
}
