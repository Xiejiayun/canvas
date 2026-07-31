export type ResearchSourceKind = "note";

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

export interface ResearchSourceRevision {
  id: string;
  sourceId: string;
  projectId: string;
  revisionNumber: number;
  parentRevisionId?: string;
  kind: ResearchSourceKind;
  title: string;
  contentHash: string;
  mediaType: "text/plain;charset=utf-8";
  sizeBytes: number;
  searchExcerpt: string;
  createdBy: string;
  createdAt: string;
}

export interface ResearchSourceRecord {
  source: ResearchSource;
  revision: ResearchSourceRevision;
}

export interface ResearchSourceSearchResult extends ResearchSourceRecord {
  rank: number;
}
