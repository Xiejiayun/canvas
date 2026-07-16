// Identity and version primitives (DESIGN.md §6.1).

export type ID = string;
export type ISODateTime = string;

export interface RevisionRef {
  revisionId: ID;
  revisionNumber: number;
  contentHash: string;
}

export interface Transform2D {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  rotation: number;
}
