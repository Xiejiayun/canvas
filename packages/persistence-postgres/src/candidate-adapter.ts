import type { CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import type { ID } from "@societas/board-schema";
import {
  parseAppendCandidateRevisionInput,
  parseCreateCandidateSetInput,
  parseShareCandidateSetInput,
  parseTransitionCandidateSetInput,
  type CandidateStore,
} from "@societas/candidate-store";

import * as candidateOps from "./candidate-operations.js";
import type { SqlClient } from "./sql-client.js";

export class PostgresCandidateStore implements CandidateStore {
  readonly #client: SqlClient;

  constructor(client: SqlClient) {
    this.#client = client;
  }

  async createCandidateSet(rawInput: unknown): Promise<CandidateSet> {
    const input = parseCreateCandidateSetInput(rawInput);
    return this.#client.transaction((tx) => candidateOps.createCandidateSet(tx, input));
  }

  async appendCandidateRevision(rawInput: unknown): Promise<CandidateRevision> {
    const input = parseAppendCandidateRevisionInput(rawInput);
    return this.#client.transaction((tx) => candidateOps.appendCandidateRevision(tx, input));
  }

  async transitionCandidateSet(rawInput: unknown): Promise<CandidateSet> {
    const input = parseTransitionCandidateSetInput(rawInput);
    return this.#client.transaction((tx) => candidateOps.transitionCandidateSet(tx, input));
  }

  async shareCandidateSet(rawInput: unknown): Promise<CandidateSet> {
    const input = parseShareCandidateSetInput(rawInput);
    return this.#client.transaction((tx) => candidateOps.shareCandidateSet(tx, input));
  }

  async getCandidateSet(
    candidateSetId: ID,
    requesterActorId: ID,
  ): Promise<CandidateSet | undefined> {
    return this.#client.transaction((tx) =>
      candidateOps.getCandidateSet(tx, candidateSetId, requesterActorId),
    );
  }

  async getCandidateRevision(
    revisionId: ID,
    requesterActorId: ID,
  ): Promise<CandidateRevision | undefined> {
    return this.#client.transaction((tx) =>
      candidateOps.getCandidateRevision(tx, revisionId, requesterActorId),
    );
  }

  async listCandidateSetsForTask(
    taskId: ID,
    requesterActorId: ID,
  ): Promise<CandidateSet[]> {
    return this.#client.transaction((tx) =>
      candidateOps.listCandidateSetsForTask(tx, taskId, requesterActorId),
    );
  }

  async listCandidateRevisions(
    candidateSetId: ID,
    requesterActorId: ID,
  ): Promise<CandidateRevision[]> {
    return this.#client.transaction((tx) =>
      candidateOps.listCandidateRevisions(tx, candidateSetId, requesterActorId),
    );
  }
}
