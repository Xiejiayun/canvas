import { createHash } from "node:crypto";

import {
  RESEARCH_FILE_MEDIA_TYPES,
  type ResearchFileMediaType,
  type ResearchFolderRecord,
  type ResearchSourceRecord,
} from "@societas/research-sources";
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

const MAX_RESEARCH_FILE_BYTES = 5 * 1024 * 1024;
const MAX_RESEARCH_FILE_BASE64_LENGTH = 7_000_000;

interface ValidatedFolderFile {
  fileName: string;
  mediaType: ResearchFileMediaType;
  contentBase64: string;
  contentHash: string;
}

function validateFolderFile(rawFile: unknown, index: number): ValidatedFolderFile | Response {
  const file = object(rawFile);
  if (Object.keys(file).some((key) => !["fileName", "mediaType", "contentBase64"].includes(key))) {
    return reject(400, "invalid_research_folder_request", `files[${index}] is not closed`);
  }
  const rawName = file["fileName"];
  if (typeof rawName !== "string" || rawName.trim().length === 0 || rawName.length > 120) {
    return reject(400, "invalid_research_folder_request", `files[${index}].fileName must be a non-empty string of at most 120 characters`);
  }
  const fileName = rawName.trim();
  const rawMediaType = file["mediaType"];
  if (typeof rawMediaType !== "string" || !RESEARCH_FILE_MEDIA_TYPES.includes(rawMediaType as ResearchFileMediaType)) {
    return reject(422, "research_file_media_type_unsupported", `files[${index}].mediaType must be plain text, Markdown, CSV, or JSON`);
  }
  const encoded = file["contentBase64"];
  if (
    typeof encoded !== "string"
    || encoded.trim().length === 0
    || encoded.length > MAX_RESEARCH_FILE_BASE64_LENGTH
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(encoded)
  ) {
    return reject(400, "invalid_research_folder_request", `files[${index}].contentBase64 must be canonical base64`);
  }
  const buffer = Buffer.from(encoded, "base64");
  if (buffer.toString("base64") !== encoded) {
    return reject(400, "invalid_research_folder_request", `files[${index}].contentBase64 must be canonical base64`);
  }
  if (buffer.byteLength > MAX_RESEARCH_FILE_BYTES) {
    return reject(400, "invalid_research_folder_request", `files[${index}].contentBase64 exceeds maximum size of ${MAX_RESEARCH_FILE_BYTES} bytes`);
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    return reject(400, "invalid_research_folder_request", `files[${index}].contentBase64 must encode valid UTF-8 text`);
  }
  const contentHash = `sha256:${createHash("sha256").update(buffer).digest("hex")}`;
  return {
    fileName,
    mediaType: rawMediaType as ResearchFileMediaType,
    contentBase64: encoded,
    contentHash,
  };
}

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

      // Validate every file upfront (shape, mediaType, canonical base64, size, UTF-8, hash, uniqueness)
      // so a validation failure on file #k never leaves orphaned sources 1..k-1 behind.
      const validatedFiles: ValidatedFolderFile[] = [];
      const seenFileNames = new Set<string>();
      for (let index = 0; index < body["files"].length; index += 1) {
        const result = validateFolderFile(body["files"][index], index);
        if ("statusCode" in result) return result;
        const normalizedName = result.fileName.toLowerCase();
        if (seenFileNames.has(normalizedName)) {
          return reject(
            400,
            "invalid_research_folder_request",
            `files[${index}].fileName "${result.fileName}" is duplicated in the folder`,
          );
        }
        seenFileNames.add(normalizedName);
        validatedFiles.push(result);
      }

      const sources: ResearchSourceRecord[] = [];
      for (let index = 0; index < validatedFiles.length; index += 1) {
        const file = validatedFiles[index]!;
        const response = await sourceHandler({
          method: "POST",
          path: `/api/projects/${encodeURIComponent(projectId)}/research-sources`,
          body: {
            kind: "file",
            fileName: file.fileName,
            mediaType: file.mediaType,
            contentBase64: file.contentBase64,
            idempotencyKey: `${idempotencyKey}:file:${index}`,
          },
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
