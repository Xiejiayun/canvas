import {
  validateCandidateRevision,
  validateCandidateSet,
  type CandidateRevision,
  type CandidateSet,
} from "@societas/agent-contracts";
import type { ID } from "@societas/board-schema";
import { reject } from "./errors.js";
import type {
  AppendCandidateRevisionInput,
  CandidateStore,
  CreateCandidateSetInput,
  ShareCandidateSetInput,
  TransitionCandidateSetInput,
} from "./types.js";
import {
  parseAppendCandidateRevisionInput,
  parseCreateCandidateSetInput,
  parseShareCandidateSetInput,
  parseTransitionCandidateSetInput,
} from "./validators.js";

interface StoredCandidateSet {
  candidateSet: CandidateSet;
  creatorActorId: ID;
}

interface IdempotencyRecord {
  requestHash: string;
  resultId: ID;
}

const VALID_TRANSITIONS: Readonly<Record<CandidateSet["state"], readonly CandidateSet["state"][]>> = {
  draft: ["ready"],
  ready: ["applied", "discarded", "expired"],
  applied: [],
  discarded: [],
  expired: [],
};

function clone<T>(value: T): T {
  return structuredClone(value);
}

export class InMemoryCandidateStore implements CandidateStore {
  readonly #candidateSets = new Map<ID, StoredCandidateSet>();
  readonly #revisions = new Map<ID, CandidateRevision>();
  readonly #createIdempotency = new Map<string, IdempotencyRecord>();
  readonly #appendIdempotency = new Map<string, IdempotencyRecord>();

  async createCandidateSet(rawInput: unknown): Promise<CandidateSet> {
    const input = parseCreateCandidateSetInput(rawInput);
    const scope = `${input.creatorActorId}:${input.idempotencyKey}`;
    const replay = this.#createIdempotency.get(scope);
    if (replay !== undefined) {
      this.#assertSameRequest(replay, input.requestHash, scope);
      return this.#cloneStoredSet(replay.resultId);
    }
    if (this.#candidateSets.has(input.id)) {
      reject("candidate_set_exists", "candidate set id already exists", {
        candidateSetId: input.id,
      });
    }
    const candidateSet: CandidateSet = {
      id: input.id,
      taskId: input.taskId,
      baseSnapshotId: input.baseSnapshotId,
      baseBoardSequence: input.baseBoardSequence,
      visibility: "private",
      completeness: input.completeness,
      previewModeHint: input.previewModeHint,
      state: "draft",
      revisionIds: [],
    };
    validateCandidateSet(candidateSet);
    this.#candidateSets.set(input.id, {
      candidateSet: clone(candidateSet),
      creatorActorId: input.creatorActorId,
    });
    this.#createIdempotency.set(scope, {
      requestHash: input.requestHash,
      resultId: input.id,
    });
    return clone(candidateSet);
  }

  async appendCandidateRevision(rawInput: unknown): Promise<CandidateRevision> {
    const input = parseAppendCandidateRevisionInput(rawInput);
    const scope = `${input.actorId}:${input.candidateSetId}:${input.idempotencyKey}`;
    const replay = this.#appendIdempotency.get(scope);
    if (replay !== undefined) {
      this.#assertSameRequest(replay, input.requestHash, scope);
      return this.#cloneStoredRevision(replay.resultId);
    }
    const stored = this.#requireSet(input.candidateSetId);
    this.#requireCreator(stored, input.actorId);
    if (stored.candidateSet.state !== "draft" && stored.candidateSet.state !== "ready") {
      reject("candidate_set_terminal", "candidate revisions cannot be appended to a terminal set", {
        candidateSetId: input.candidateSetId,
        state: stored.candidateSet.state,
      });
    }
    if (this.#revisions.has(input.revision.id)) {
      reject("candidate_revision_exists", "candidate revision id already exists", {
        candidateRevisionId: input.revision.id,
      });
    }
    const previousId = stored.candidateSet.revisionIds.at(-1);
    const revision: CandidateRevision = {
      ...clone(input.revision),
      candidateSetId: input.candidateSetId,
      revisionNumber: stored.candidateSet.revisionIds.length + 1,
      ...(previousId === undefined ? {} : { parentRevisionId: previousId }),
    };
    validateCandidateRevision(revision);
    const updatedSet: CandidateSet = {
      ...stored.candidateSet,
      revisionIds: [...stored.candidateSet.revisionIds, revision.id],
    };
    validateCandidateSet(updatedSet);
    this.#revisions.set(revision.id, clone(revision));
    stored.candidateSet = clone(updatedSet);
    this.#appendIdempotency.set(scope, {
      requestHash: input.requestHash,
      resultId: revision.id,
    });
    return clone(revision);
  }

  async transitionCandidateSet(rawInput: unknown): Promise<CandidateSet> {
    const input = parseTransitionCandidateSetInput(rawInput);
    const stored = this.#requireSet(input.candidateSetId);
    this.#requireCreator(stored, input.actorId);
    const currentState = stored.candidateSet.state;
    if (!VALID_TRANSITIONS[currentState].includes(input.targetState)) {
      reject("invalid_state_transition", "candidate set state transition is not allowed", {
        candidateSetId: input.candidateSetId,
        currentState,
        targetState: input.targetState,
      });
    }
    if (input.targetState === "ready" && stored.candidateSet.revisionIds.length === 0) {
      reject("invalid_state_transition", "a candidate set must contain a revision before ready", {
        candidateSetId: input.candidateSetId,
        currentState,
        targetState: input.targetState,
      });
    }
    const updated: CandidateSet = {
      ...stored.candidateSet,
      state: input.targetState,
    };
    validateCandidateSet(updated);
    stored.candidateSet = clone(updated);
    return clone(updated);
  }

  async shareCandidateSet(rawInput: unknown): Promise<CandidateSet> {
    const input = parseShareCandidateSetInput(rawInput);
    const stored = this.#requireSet(input.candidateSetId);
    this.#requireCreator(stored, input.actorId);
    if (stored.candidateSet.visibility === "shared") {
      return clone(stored.candidateSet);
    }
    const shared: CandidateSet = {
      ...stored.candidateSet,
      visibility: "shared",
    };
    validateCandidateSet(shared);
    stored.candidateSet = clone(shared);
    return clone(shared);
  }

  async getCandidateSet(
    candidateSetId: ID,
    requesterActorId: ID,
  ): Promise<CandidateSet | undefined> {
    const stored = this.#candidateSets.get(candidateSetId);
    if (stored === undefined) return undefined;
    this.#requireVisible(stored, requesterActorId);
    return clone(stored.candidateSet);
  }

  async getCandidateRevision(
    revisionId: ID,
    requesterActorId: ID,
  ): Promise<CandidateRevision | undefined> {
    const revision = this.#revisions.get(revisionId);
    if (revision === undefined) return undefined;
    const stored = this.#requireSet(revision.candidateSetId);
    this.#requireVisible(stored, requesterActorId);
    return clone(revision);
  }

  async listCandidateSetsForTask(
    taskId: ID,
    requesterActorId: ID,
  ): Promise<CandidateSet[]> {
    return [...this.#candidateSets.values()]
      .filter(
        (stored) =>
          stored.candidateSet.taskId === taskId &&
          this.#isVisible(stored, requesterActorId),
      )
      .map((stored) => clone(stored.candidateSet))
      .sort((left, right) => left.id.localeCompare(right.id));
  }

  async listCandidateRevisions(
    candidateSetId: ID,
    requesterActorId: ID,
  ): Promise<CandidateRevision[]> {
    const stored = this.#requireSet(candidateSetId);
    this.#requireVisible(stored, requesterActorId);
    return stored.candidateSet.revisionIds.map((revisionId) =>
      this.#cloneStoredRevision(revisionId),
    );
  }

  #requireSet(candidateSetId: ID): StoredCandidateSet {
    const stored = this.#candidateSets.get(candidateSetId);
    if (stored === undefined) {
      reject("candidate_set_not_found", "candidate set does not exist", {
        candidateSetId,
      });
    }
    return stored;
  }

  #requireCreator(stored: StoredCandidateSet, actorId: ID): void {
    if (stored.creatorActorId !== actorId) {
      reject("candidate_mutation_forbidden", "only the candidate creator may mutate it", {
        candidateSetId: stored.candidateSet.id,
        actorId,
      });
    }
  }

  #isVisible(stored: StoredCandidateSet, requesterActorId: ID): boolean {
    return (
      stored.creatorActorId === requesterActorId ||
      stored.candidateSet.visibility === "shared"
    );
  }

  #requireVisible(stored: StoredCandidateSet, requesterActorId: ID): void {
    if (!this.#isVisible(stored, requesterActorId)) {
      reject("candidate_not_visible", "candidate is private to its creator", {
        candidateSetId: stored.candidateSet.id,
        requesterActorId,
      });
    }
  }

  #assertSameRequest(
    record: IdempotencyRecord,
    requestHash: string,
    scope: string,
  ): void {
    if (record.requestHash !== requestHash) {
      reject("idempotency_key_reused", "idempotency key was reused with a different request", {
        scope,
      });
    }
  }

  #cloneStoredSet(candidateSetId: ID): CandidateSet {
    return clone(this.#requireSet(candidateSetId).candidateSet);
  }

  #cloneStoredRevision(revisionId: ID): CandidateRevision {
    const revision = this.#revisions.get(revisionId);
    if (revision === undefined) {
      reject("candidate_revision_not_found", "candidate revision does not exist", {
        revisionId,
      });
    }
    return clone(revision);
  }
}
