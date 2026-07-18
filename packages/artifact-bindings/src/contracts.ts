import type { ID, ISODateTime } from "@societas/board-schema";

export type BindingSemanticOwner = "spec" | "code" | "shared";
export type BindingState = "clean" | "drifted" | "unmapped" | "conflicted";
export type SymbolFingerprint = string;

export interface CodeSymbolReference {
  path: string;
  symbolName: string;
  exportName?: string;
  fingerprint: SymbolFingerprint;
}

export interface ArtifactBinding {
  bindingId: ID;
  projectId: ID;
  branchId: ID;
  specRevisionId: ID;
  codeRevisionId: ID;
  specEntityId: ID;
  semanticOwner: BindingSemanticOwner;
  symbolFingerprint: SymbolFingerprint;
  state: BindingState;
  codeSymbol?: CodeSymbolReference;
  candidateCodeSymbols?: CodeSymbolReference[];
  createdBy: ID;
  createdAt: ISODateTime;
}

export type { ID, ISODateTime } from "@societas/board-schema";
