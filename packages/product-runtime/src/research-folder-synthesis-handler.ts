import { createHash } from "node:crypto";

import {
  validateResearchFolderSynthesisAnalyses,
  type ResearchFolderRecord,
  type ResearchFolderSynthesisMemberAnalysis,
  type ResearchSourceRecord,
} from "@societas/research-sources";
import {
  ResearchSourceStoreError,
  researchNoteExcerpt,
  type FindResearchFolderSynthesisReplayInput,
  type IngestResearchFolderSynthesisInput,
  type ResearchSourceContent,
} from "@societas/persistence-postgres";

import type { ResearchFolderSynthesisProvider } from "./research-folder-synthesis-provider.js";

type Response = { statusCode: number; body: unknown };

export interface ResearchFolderSynthesisFolderPort {
  get(projectId: string, folderId: string): Promise<ResearchFolderRecord | undefined>;
}

export interface ResearchFolderSynthesisSourcePort {
  findFolderSynthesisReplay(input: FindResearchFolderSynthesisReplayInput): Promise<ResearchSourceRecord | undefined>;
  ingestFolderSynthesis(input: IngestResearchFolderSynthesisInput): Promise<ResearchSourceRecord>;
  listFolderSyntheses(projectId: string, folderId: string): Promise<ResearchSourceRecord[]>;
  listFolderSynthesisAnalyses(
    projectId: string,
    synthesisRevisionId: string,
  ): Promise<ResearchFolderSynthesisMemberAnalysis[]>;
  readContent(projectId: string, sourceId: string, actorId: string): Promise<ResearchSourceContent | undefined>;
  readRevisionContent(
    projectId: string,
    sourceId: string,
    revisionId: string,
    actorId: string,
  ): Promise<ResearchSourceContent | undefined>;
}

export interface ResearchFolderSynthesisHandlerConfig {
  projectId: string;
  actorId: string;
  authorizeProject(projectId: string): boolean;
  allowedModelIds: string[];
  defaultModelId: string;
  timeoutMs: number;
  now(): string;
  newId(): string;
}

class ProviderFailure extends Error {}

const reject = (statusCode: number, code: string, message: string): Response => ({
  statusCode,
  body: { rejection: { code, message } },
});

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("invalid");
  return value as Record<string, unknown>;
}

function hash(bytes: Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

function boundedMemberText(text: string, maximum: number): string {
  const projection = text.slice(0, maximum);
  const finalCodeUnit = projection.charCodeAt(projection.length - 1);
  return finalCodeUnit >= 0xd800 && finalCodeUnit <= 0xdbff ? projection.slice(0, -1) : projection;
}

async function mapWithConcurrency<T, U>(
  values: T[],
  concurrency: number,
  action: (value: T, index: number) => Promise<U>,
): Promise<U[]> {
  const results = new Array<U>(values.length);
  let nextIndex = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (nextIndex < values.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await action(values[index]!, index);
    }
  }));
  return results;
}

export function createResearchFolderSynthesisHandler(
  folderPort: ResearchFolderSynthesisFolderPort,
  sourcePort: ResearchFolderSynthesisSourcePort,
  provider: ResearchFolderSynthesisProvider,
  config: ResearchFolderSynthesisHandlerConfig,
) {
  const responseFor = async (
    record: ResearchSourceRecord,
    existingContent?: ResearchSourceContent,
  ): Promise<Response> => {
    const content = existingContent
      ?? await sourcePort.readContent(record.source.projectId, record.source.id, config.actorId);
    if (content === undefined || content.revision.kind !== "folder_synthesis") {
      throw new ResearchSourceStoreError("corrupt_record", "Folder Synthesis content is missing");
    }
    const analyses = await sourcePort.listFolderSynthesisAnalyses(
      record.source.projectId,
      record.revision.id,
    );
    return {
      statusCode: 201,
      body: {
        source: record.source,
        revision: record.revision,
        analyses,
        text: new TextDecoder().decode(content.bytes),
      },
    };
  };

  return async (raw: unknown): Promise<Response> => {
    try {
      const request = object(raw);
      if (Object.keys(request).some((key) => !["method", "path", "body"].includes(key))) {
        return reject(400, "invalid_folder_synthesis_request", "Folder Synthesis request is not closed");
      }
      const method = String(request["method"] ?? "");
      const url = new URL(String(request["path"] ?? ""), "http://canvas.local");
      const match = /^\/api\/projects\/([^/]+)\/research-folders\/([^/]+)\/syntheses(?:\/([^/]+))?$/u.exec(url.pathname);
      if (match === null) return reject(404, "folder_synthesis_not_found", "Folder Synthesis was not found");
      const projectId = decodeURIComponent(match[1]!);
      const folderId = decodeURIComponent(match[2]!);
      const synthesisId = match[3] === undefined ? undefined : decodeURIComponent(match[3]);
      if (projectId !== config.projectId || !config.authorizeProject(projectId)) {
        return reject(404, "folder_synthesis_not_found", "Folder Synthesis was not found");
      }

      if (method === "GET") {
        if (request["body"] !== undefined) {
          return reject(400, "invalid_folder_synthesis_request", "GET requests cannot contain a body");
        }
        if (synthesisId === undefined) {
          if (await folderPort.get(projectId, folderId) === undefined) {
            return reject(404, "research_folder_not_found", "Research folder was not found");
          }
          return {
            statusCode: 200,
            body: { syntheses: await sourcePort.listFolderSyntheses(projectId, folderId) },
          };
        }
        const content = await sourcePort.readContent(projectId, synthesisId, config.actorId);
        if (
          content === undefined
          || content.revision.kind !== "folder_synthesis"
          || content.revision.folderId !== folderId
        ) return reject(404, "folder_synthesis_not_found", "Folder Synthesis was not found");
        const response = await responseFor(content, content);
        return { ...response, statusCode: 200 };
      }
      if (method !== "POST" || synthesisId !== undefined) {
        return reject(405, "method_not_allowed", "Folder Syntheses support collection POST and GET reads");
      }

      const body = object(request["body"]);
      if (
        Object.keys(body).some(
          (key) => !["expectedFolderRevisionId", "title", "instructions", "modelId", "idempotencyKey"].includes(key),
        )
      ) return reject(400, "invalid_folder_synthesis_request", "Folder Synthesis body is not closed");
      const expectedFolderRevisionId = typeof body["expectedFolderRevisionId"] === "string"
        ? body["expectedFolderRevisionId"].trim()
        : "";
      const title = typeof body["title"] === "string" ? body["title"].trim() : "";
      const instructions = typeof body["instructions"] === "string" ? body["instructions"].trim() : "";
      const idempotencyKey = typeof body["idempotencyKey"] === "string" ? body["idempotencyKey"].trim() : "";
      const modelId = body["modelId"] === undefined ? config.defaultModelId : String(body["modelId"]).trim();
      if (
        expectedFolderRevisionId.length < 1
        || expectedFolderRevisionId.length > 240
        || title.length < 1
        || title.length > 120
        || instructions.length < 1
        || instructions.length > 4_000
        || idempotencyKey.length < 1
        || idempotencyKey.length > 240
        || !config.allowedModelIds.includes(modelId)
      ) return reject(400, "invalid_folder_synthesis_request", "Folder Synthesis fields or model are invalid");

      const folder = await folderPort.get(projectId, folderId);
      if (folder === undefined) return reject(404, "research_folder_not_found", "Research folder was not found");
      const replayInput: FindResearchFolderSynthesisReplayInput = {
        projectId,
        actorId: config.actorId,
        idempotencyKey,
        folderId,
        folderRevisionId: expectedFolderRevisionId,
        title,
        instructions,
        providerId: provider.id,
        modelId,
      };
      const replay = await sourcePort.findFolderSynthesisReplay(replayInput);
      if (replay !== undefined) return responseFor(replay);
      if (folder.revision.id !== expectedFolderRevisionId) {
        return reject(409, "research_folder_revision_conflict", "Research folder revision changed before synthesis");
      }

      const providerAbort = new AbortController();
      const signal = AbortSignal.any([providerAbort.signal, AbortSignal.timeout(config.timeoutMs)]);
      const memberContent = await Promise.all(folder.revision.members.map(async (member) => {
        const content = await sourcePort.readRevisionContent(
          projectId,
          member.sourceId,
          member.sourceRevisionId,
          config.actorId,
        );
        if (
          content === undefined
          || content.revision.kind !== "file"
          || content.revision.id !== member.sourceRevisionId
          || content.revision.contentHash !== member.contentHash
          || content.revision.fileName !== member.fileName
        ) throw new ResearchSourceStoreError("corrupt_record", "Pinned Folder member content is missing");
        return { member, text: new TextDecoder().decode(content.bytes) };
      }));
      let analyses: ResearchFolderSynthesisMemberAnalysis[];
      try {
        const providerAnalyses = await mapWithConcurrency(memberContent, 3, async ({ member, text }, ordinal) => {
          const processedText = boundedMemberText(
            text,
            Math.min(120_000, provider.maxMemberCharacters),
          );
          const summary = await provider.summarizeMember({
            fileName: member.fileName,
            contentHash: member.contentHash,
            text: processedText,
            instructions,
            signal,
            modelId,
          });
          return {
            ordinal,
            sourceId: member.sourceId,
            sourceRevisionId: member.sourceRevisionId,
            fileName: member.fileName,
            contentHash: member.contentHash,
            inputCharacters: text.length,
            processedCharacters: processedText.length,
            truncated: processedText.length < text.length,
            summary,
          };
        });
        analyses = validateResearchFolderSynthesisAnalyses(providerAnalyses);
      } catch (error) {
        providerAbort.abort();
        throw new ProviderFailure(error instanceof Error ? error.message : "Folder member synthesis failed");
      }

      let outputText: string;
      try {
        outputText = await provider.synthesize({
          folderName: folder.folder.name,
          instructions,
          analyses,
          signal,
          modelId,
        });
        if (typeof outputText !== "string" || outputText.trim().length === 0 || outputText.length > 60_000) {
          throw new Error("Folder Synthesis provider returned invalid aggregate text");
        }
      } catch (error) {
        throw new ProviderFailure(error instanceof Error ? error.message : "Folder aggregation failed");
      }
      const bytes = new TextEncoder().encode(outputText);
      const createdAt = config.now();
      const sourceId = config.newId();
      const revisionId = config.newId();
      const record = await sourcePort.ingestFolderSynthesis({
        source: {
          id: sourceId,
          projectId,
          kind: "folder_synthesis",
          title,
          currentRevisionId: revisionId,
          currentRevisionNumber: 1,
          createdBy: config.actorId,
          createdAt,
          updatedAt: createdAt,
        },
        revision: {
          id: revisionId,
          sourceId,
          projectId,
          revisionNumber: 1,
          kind: "folder_synthesis",
          title,
          folderId,
          folderRevisionId: expectedFolderRevisionId,
          instructions,
          providerId: provider.id,
          modelId,
          contentHash: hash(bytes),
          mediaType: "text/markdown;charset=utf-8",
          sizeBytes: bytes.byteLength,
          searchExcerpt: researchNoteExcerpt(outputText),
          createdBy: config.actorId,
          createdAt,
        },
        actorId: config.actorId,
        idempotencyKey,
        bytes,
        searchText: outputText,
        analyses,
      });
      return responseFor(record);
    } catch (error) {
      if (error instanceof ResearchSourceStoreError) {
        const status = error.code === "conflicting_record" ? 409 : error.code === "corrupt_record" ? 500 : 422;
        return reject(status, `folder_synthesis_${error.code}`, error.message);
      }
      if (error instanceof ProviderFailure) {
        return reject(502, "folder_synthesis_provider_failed", error.message);
      }
      return reject(
        400,
        "invalid_folder_synthesis_request",
        error instanceof Error ? error.message : String(error),
      );
    }
  };
}
