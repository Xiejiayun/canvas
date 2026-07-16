import type {
  BoardDocument,
  ID,
  Precondition,
} from "@societas/board-schema";

export interface EntityReadState {
  entityType: "artifact" | "context" | "designSystem";
  entityId: ID;
  revisionId?: ID;
  contentHash?: string;
}

export interface BuildBoardReadModelOptions {
  baseDocument?: BoardDocument;
  entityStates?: readonly EntityReadState[];
}

export interface BoardReadModel {
  boardSequence: number;
  boardRevision: number;
  document: BoardDocument;
  elementRevision(id: ID): number | undefined;
  entityRevision(
    entityType: Precondition["entityType"],
    entityId: ID,
  ): number | undefined;
  entityRevisionId(
    entityType: Precondition["entityType"],
    entityId: ID,
  ): ID | undefined;
  entityContentHash(
    entityType: Precondition["entityType"],
    entityId: ID,
  ): string | undefined;
}
