import type { CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import type { RebasePreview } from "@societas/candidate-rebase-preview";

export interface CandidatePreviewTransportRequest {
  method: string;
  path: string;
  body?: unknown;
}

export interface DecodedCandidatePreviewRequest {
  boardId: string;
  candidateSetId: string;
}

export interface CandidatePreviewResult {
  candidateSet: CandidateSet;
  revisions: CandidateRevision[];
  preview: RebasePreview;
  artifactDiffs: CandidateArtifactDiff[];
}

export interface CandidateArtifactDiff {
  artifactId: string;
  baseRevisionId: string;
  proposedRevisionId: string;
  changedPageIds: string[];
  changes: Array<{
    objectId: string;
    pageId?: string;
    objectType: "prototype" | "page" | "node" | "edge";
    change: "added" | "removed" | "modified";
    changedFields: string[];
  }>;
}

export interface CandidatePreviewFacade {
  previewCandidateSet(
    boardId: string,
    candidateSetId: string,
    requesterActorId: string,
  ): Promise<CandidatePreviewResult>;
}

export interface CandidatePreviewTrustedDeps {
  requesterActorId: string;
}

export interface CandidatePreviewTransportPorts {
  facade: CandidatePreviewFacade;
  depsFor(request: DecodedCandidatePreviewRequest): CandidatePreviewTrustedDeps;
}

export interface CandidatePreviewRejectionBody {
  code: string;
  message: string;
  path?: string;
  detail?: Record<string, unknown>;
}

export type CandidatePreviewTransportResponse =
  | { statusCode: 200; body: CandidatePreviewResult }
  | { statusCode: 400; body: { rejection: CandidatePreviewRejectionBody } }
  | { statusCode: 422; body: { rejection: CandidatePreviewRejectionBody } };
