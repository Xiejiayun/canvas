export const RESEARCH_FILE_MEDIA_TYPES = [
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
] as const;

export type ResearchFileMediaType = (typeof RESEARCH_FILE_MEDIA_TYPES)[number];
export type ResearchSourceKind = "note" | "file";

export interface ResearchSource {
  id: string;
  projectId: string;
  kind: ResearchSourceKind;
  title: string;
  currentRevisionId: string;
  currentRevisionNumber: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface ResearchSourceRevisionBase {
  id: string;
  sourceId: string;
  projectId: string;
  revisionNumber: number;
  parentRevisionId?: string;
  title: string;
  contentHash: string;
  sizeBytes: number;
  searchExcerpt: string;
  createdBy: string;
  createdAt: string;
}

export interface ResearchNoteRevision extends ResearchSourceRevisionBase {
  kind: "note";
  mediaType: "text/plain;charset=utf-8";
}

export interface ResearchFileRevision extends ResearchSourceRevisionBase {
  kind: "file";
  fileName: string;
  mediaType: ResearchFileMediaType;
}

export type ResearchSourceRevision = ResearchNoteRevision | ResearchFileRevision;

export interface ResearchSourceRecord {
  source: ResearchSource;
  revision: ResearchSourceRevision;
}

export interface ResearchSourceSearchResult extends ResearchSourceRecord {
  rank: number;
}
