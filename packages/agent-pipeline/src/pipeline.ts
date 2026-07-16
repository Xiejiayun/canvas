import type {
  AgentTask,
  CandidateRevision,
  CandidateSet,
} from "@societas/agent-contracts";
import { validateCandidateRevision, validateCandidateSet } from "@societas/agent-contracts";
import type { ID } from "@societas/board-schema";

import { PipelineRejected, reject } from "./errors.js";

export type ProposedRevision = Omit<CandidateRevision, "candidateSetId">;

export interface ProviderResult {
  revision: ProposedRevision;
}

export interface BasePin {
  snapshotId: ID;
  boardSequence: number;
}

export type ProviderFn = (
  task: AgentTask,
) => ProviderResult | Promise<ProviderResult>;

export interface GenerateCandidateInput {
  task: AgentTask;
  base: BasePin;
  provider: ProviderFn;
}

export interface GeneratedCandidate {
  candidateSet: CandidateSet;
  revision: CandidateRevision;
}

const CANDIDATE_SET_ID_SUFFIX = "candidate-set";

function candidateSetId(task: AgentTask): ID {
  return `${task.id}:${CANDIDATE_SET_ID_SUFFIX}`;
}

function assembleCandidateSet(
  task: AgentTask,
  base: BasePin,
  revisionId: ID,
): CandidateSet {
  return {
    id: candidateSetId(task),
    taskId: task.id,
    baseSnapshotId: base.snapshotId,
    baseBoardSequence: base.boardSequence,
    visibility: "private",
    completeness: "complete",
    previewModeHint: "overlay",
    state: "ready",
    revisionIds: [revisionId],
  };
}

export async function generateCandidate(
  input: GenerateCandidateInput,
): Promise<GeneratedCandidate> {
  const { task, base, provider } = input;
  const setId = candidateSetId(task);
  const proposal = await provider(task);
  const revision: CandidateRevision = {
    ...proposal.revision,
    candidateSetId: setId,
  };

  try {
    validateCandidateRevision(revision);
  } catch (error) {
    if (error instanceof PipelineRejected) throw error;
    reject("invalid_provider_output", "provider proposed an invalid candidate revision", {
      taskId: task.id,
      cause: error instanceof Error ? error.message : String(error),
    });
  }

  if (revision.proposedOperations.length === 0) {
    reject("empty_candidate_set", "candidate revision proposes no operations", {
      taskId: task.id,
    });
  }

  const candidateSet = assembleCandidateSet(task, base, revision.id);
  validateCandidateSet(candidateSet);
  return { candidateSet, revision };
}
