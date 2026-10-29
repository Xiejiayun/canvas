import {
  RESEARCH_FILE_MEDIA_TYPES,
  type ResearchFileMediaType,
  type ResearchSource,
  type ResearchSourceKind,
  type ResearchSourceRevision,
} from "./types.js";

export class ResearchSourceContractError extends Error {
  constructor(readonly path: string, message: string) {
    super(`${path}: ${message}`);
    this.name = "ResearchSourceContractError";
  }
}

function fail(path: string, message: string): never {
  throw new ResearchSourceContractError(path, message);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) fail(path, "must be an object");
  return value as Record<string, unknown>;
}

function closed(value: Record<string, unknown>, allowed: readonly string[], path: string): void {
  const unexpected = Object.keys(value).find((key) => !allowed.includes(key));
  if (unexpected !== undefined) fail(`${path}.${unexpected}`, "is not allowed");
}

function text(value: unknown, path: string, maximum: number): string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > maximum) {
    fail(path, `must be a non-empty string of at most ${maximum} characters`);
  }
  return value;
}

function timestamp(value: unknown, path: string): string {
  const result = text(value, path, 64);
  const parsed = new Date(result);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== result) fail(path, "must be a canonical UTC timestamp");
  return result;
}

function positiveInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) fail(path, "must be a positive safe integer");
  return Number(value);
}

function nonNegativeInteger(value: unknown, path: string): number {
  if (!Number.isSafeInteger(value) || Number(value) < 0) fail(path, "must be a non-negative safe integer");
  return Number(value);
}

function hash(value: unknown, path: string): string {
  if (typeof value !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(value)) fail(path, "must be a lowercase sha256 digest");
  return value;
}

function sourceKind(value: unknown, path: string): ResearchSourceKind {
  if (
    value !== "note"
    && value !== "file"
    && value !== "web_page"
    && value !== "youtube_transcript"
    && value !== "folder_synthesis"
  ) fail(path, "is unsupported");
  return value;
}

function fileName(value: unknown, path: string): string {
  const result = text(value, path, 120);
  if (result !== result.trim() || result === "." || result === ".." || /[\\/]/u.test(result)
    || Array.from(result).some(character => character.charCodeAt(0) < 0x20)) {
    fail(path, "must be a plain file name without path separators or control characters");
  }
  return result;
}

function fileMediaType(value: unknown, path: string): ResearchFileMediaType {
  if (typeof value !== "string" || !RESEARCH_FILE_MEDIA_TYPES.includes(value as ResearchFileMediaType)) {
    fail(path, "is unsupported");
  }
  return value as ResearchFileMediaType;
}

function webUrl(value: unknown, path: string): string {
  const result = text(value, path, 2_048);
  let parsed: URL;
  try {
    parsed = new URL(result);
  } catch {
    return fail(path, "must be an absolute HTTP(S) URL");
  }
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username !== "" || parsed.password !== "") {
    fail(path, "must be an absolute HTTP(S) URL without credentials");
  }
  if (parsed.toString() !== result) fail(path, "must be canonical");
  return result;
}

export function validateResearchSource(value: unknown): ResearchSource {
  const input = record(value, "source");
  closed(input, ["id", "projectId", "kind", "title", "currentRevisionId", "currentRevisionNumber", "createdBy", "createdAt", "updatedAt"], "source");
  const kind = sourceKind(input["kind"], "source.kind");
  const createdAt = timestamp(input["createdAt"], "source.createdAt");
  const updatedAt = timestamp(input["updatedAt"], "source.updatedAt");
  if (Date.parse(updatedAt) < Date.parse(createdAt)) fail("source.updatedAt", "cannot precede createdAt");
  return {
    id: text(input["id"], "source.id", 240),
    projectId: text(input["projectId"], "source.projectId", 240),
    kind,
    title: text(input["title"], "source.title", 120),
    currentRevisionId: text(input["currentRevisionId"], "source.currentRevisionId", 240),
    currentRevisionNumber: positiveInteger(input["currentRevisionNumber"], "source.currentRevisionNumber"),
    createdBy: text(input["createdBy"], "source.createdBy", 240),
    createdAt,
    updatedAt,
  };
}

export function validateResearchSourceRevision(value: unknown): ResearchSourceRevision {
  const input = record(value, "revision");
  closed(input, ["id", "sourceId", "projectId", "revisionNumber", "parentRevisionId", "kind", "title", "fileName", "requestedUrl", "resolvedUrl", "videoId", "videoUrl", "transcriptLanguage", "transcriptKind", "retrievedAt", "folderId", "folderRevisionId", "instructions", "providerId", "modelId", "contentHash", "mediaType", "sizeBytes", "searchExcerpt", "createdBy", "createdAt"], "revision");
  const kind = sourceKind(input["kind"], "revision.kind");
  const id = text(input["id"], "revision.id", 240);
  const revisionNumber = positiveInteger(input["revisionNumber"], "revision.revisionNumber");
  const parentRevisionId = input["parentRevisionId"] === undefined ? undefined : text(input["parentRevisionId"], "revision.parentRevisionId", 240);
  if (parentRevisionId === id) fail("revision.parentRevisionId", "cannot reference this revision");
  if ((revisionNumber === 1) !== (parentRevisionId === undefined)) fail("revision.parentRevisionId", "must be absent only for revision 1");
  const result = {
    id,
    sourceId: text(input["sourceId"], "revision.sourceId", 240),
    projectId: text(input["projectId"], "revision.projectId", 240),
    revisionNumber,
    title: text(input["title"], "revision.title", 120),
    contentHash: hash(input["contentHash"], "revision.contentHash"),
    mediaType: "text/plain;charset=utf-8" as const,
    sizeBytes: nonNegativeInteger(input["sizeBytes"], "revision.sizeBytes"),
    searchExcerpt: typeof input["searchExcerpt"] === "string" && input["searchExcerpt"].length <= 280 ? input["searchExcerpt"] : fail("revision.searchExcerpt", "must be at most 280 characters"),
    createdBy: text(input["createdBy"], "revision.createdBy", 240),
    createdAt: timestamp(input["createdAt"], "revision.createdAt"),
  };
  const lineage = parentRevisionId === undefined ? result : { ...result, parentRevisionId };
  if (kind !== "youtube_transcript" && ["videoId", "videoUrl", "transcriptLanguage", "transcriptKind"].some((field) => input[field] !== undefined)) fail("revision.videoId", "is only allowed for a YouTube transcript");
  if (kind !== "folder_synthesis" && ["folderId", "folderRevisionId", "instructions", "providerId", "modelId"].some((field) => input[field] !== undefined)) fail("revision.folderId", "is only allowed for a Folder Synthesis");
  if (kind === "note") {
    if (input["fileName"] !== undefined) fail("revision.fileName", "is not allowed for a Note");
    if (input["requestedUrl"] !== undefined || input["resolvedUrl"] !== undefined || input["retrievedAt"] !== undefined) fail("revision.requestedUrl", "is not allowed for a Note");
    if (input["mediaType"] !== "text/plain;charset=utf-8") fail("revision.mediaType", "is unsupported");
    return { ...lineage, kind, mediaType: "text/plain;charset=utf-8" };
  }
  if (kind === "file") {
    if (input["requestedUrl"] !== undefined || input["resolvedUrl"] !== undefined || input["retrievedAt"] !== undefined) fail("revision.requestedUrl", "is not allowed for a File");
    return {
      ...lineage,
      kind,
      fileName: fileName(input["fileName"], "revision.fileName"),
      mediaType: fileMediaType(input["mediaType"], "revision.mediaType"),
    };
  }
  if (kind === "youtube_transcript") {
    if (input["fileName"] !== undefined || input["requestedUrl"] !== undefined || input["resolvedUrl"] !== undefined) fail("revision.videoId", "YouTube provenance is mixed with another source kind");
    const videoId = text(input["videoId"], "revision.videoId", 11);
    if (!/^[A-Za-z0-9_-]{11}$/u.test(videoId)) fail("revision.videoId", "is invalid");
    const videoUrl = webUrl(input["videoUrl"], "revision.videoUrl");
    if (videoUrl !== `https://www.youtube.com/watch?v=${videoId}`) fail("revision.videoUrl", "must be canonical for videoId");
    const transcriptLanguage = text(input["transcriptLanguage"], "revision.transcriptLanguage", 35);
    if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/u.test(transcriptLanguage)) fail("revision.transcriptLanguage", "is invalid");
    if (input["transcriptKind"] !== "manual" && input["transcriptKind"] !== "automatic") fail("revision.transcriptKind", "is unsupported");
    if (input["mediaType"] !== "text/plain;charset=utf-8") fail("revision.mediaType", "is unsupported");
    return { ...lineage, kind, videoId, videoUrl, transcriptLanguage, transcriptKind: input["transcriptKind"], retrievedAt: timestamp(input["retrievedAt"], "revision.retrievedAt"), mediaType: "text/plain;charset=utf-8" };
  }
  if (kind === "folder_synthesis") {
    if (
      input["fileName"] !== undefined
      || input["requestedUrl"] !== undefined
      || input["resolvedUrl"] !== undefined
      || input["retrievedAt"] !== undefined
    ) fail("revision.folderId", "Folder Synthesis provenance is mixed with another source kind");
    if (input["mediaType"] !== "text/markdown;charset=utf-8") fail("revision.mediaType", "is unsupported");
    return {
      ...lineage,
      kind,
      folderId: text(input["folderId"], "revision.folderId", 240),
      folderRevisionId: text(input["folderRevisionId"], "revision.folderRevisionId", 240),
      instructions: text(input["instructions"], "revision.instructions", 4_000),
      providerId: text(input["providerId"], "revision.providerId", 240),
      ...(input["modelId"] === undefined ? {} : { modelId: text(input["modelId"], "revision.modelId", 240) }),
      mediaType: "text/markdown;charset=utf-8",
    };
  }
  if (input["fileName"] !== undefined) fail("revision.fileName", "is not allowed for a Web Page");
  if (input["mediaType"] !== "text/html;charset=utf-8") fail("revision.mediaType", "is unsupported");
  return {
    ...lineage,
    kind,
    requestedUrl: webUrl(input["requestedUrl"], "revision.requestedUrl"),
    resolvedUrl: webUrl(input["resolvedUrl"], "revision.resolvedUrl"),
    retrievedAt: timestamp(input["retrievedAt"], "revision.retrievedAt"),
    mediaType: "text/html;charset=utf-8",
  };
}

export function validateResearchSourcePair(sourceValue: unknown, revisionValue: unknown): { source: ResearchSource; revision: ResearchSourceRevision } {
  const source = validateResearchSource(sourceValue);
  const revision = validateResearchSourceRevision(revisionValue);
  if (source.projectId !== revision.projectId || source.id !== revision.sourceId || source.kind !== revision.kind) {
    fail("record", "source and revision identity must match");
  }
  if (source.currentRevisionId !== revision.id || source.currentRevisionNumber !== revision.revisionNumber || source.title !== revision.title) {
    fail("record", "source head must identify the supplied revision");
  }
  return { source, revision };
}
