import type { ID, ISODateTime } from "@societas/board-schema";

export type SolutionBranchStatus = "active" | "discarded";

export interface SolutionBranch {
  branchId: ID;
  projectId: ID;
  name: string;
  status: SolutionBranchStatus;
  createdFromHeadId?: ID;
  createdBy: ID;
  createdAt: ISODateTime;
  discardedAt?: ISODateTime;
}

export interface SolutionBranchHead {
  headId: ID;
  branchId: ID;
  projectId: ID;
  sequence: number;
  parentHeadId?: ID;
  specRevisionId: ID;
  codeRevisionId: ID;
  designSystemRevisionId: ID;
  requirementSetRevisionId: ID;
  advancedBy: ID;
  advancedAt: ISODateTime;
}

export type { ID, ISODateTime } from "@societas/board-schema";
