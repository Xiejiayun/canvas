export const RESEARCH_FILE_MEDIA_TYPES = [
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
] as const;

export type ResearchFileMediaType = (typeof RESEARCH_FILE_MEDIA_TYPES)[number];
export type ResearchSourceKind = "note" | "file" | "web_page" | "youtube_transcript" | "folder_synthesis";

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

export interface ResearchWebPageRevision extends ResearchSourceRevisionBase {
  kind: "web_page";
  requestedUrl: string;
  resolvedUrl: string;
  retrievedAt: string;
  mediaType: "text/html;charset=utf-8";
}

export interface ResearchYouTubeTranscriptRevision extends ResearchSourceRevisionBase {
  kind: "youtube_transcript";
  videoId: string;
  videoUrl: string;
  transcriptLanguage: string;
  transcriptKind: "manual" | "automatic";
  retrievedAt: string;
  mediaType: "text/plain;charset=utf-8";
}

export interface ResearchFolderSynthesisRevision extends ResearchSourceRevisionBase {
  kind: "folder_synthesis";
  folderId: string;
  folderRevisionId: string;
  instructions: string;
  providerId: string;
  modelId?: string;
  mediaType: "text/markdown;charset=utf-8";
}

export type ResearchSourceRevision =
  | ResearchNoteRevision
  | ResearchFileRevision
  | ResearchWebPageRevision
  | ResearchYouTubeTranscriptRevision
  | ResearchFolderSynthesisRevision;

export interface ResearchSourceRecord {
  source: ResearchSource;
  revision: ResearchSourceRevision;
}

export interface ResearchSourceSearchResult extends ResearchSourceRecord {
  rank: number;
}
