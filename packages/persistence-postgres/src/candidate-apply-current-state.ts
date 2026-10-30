import type { CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import type {
  CandidateApplyCurrentState,
  CandidateApplyCurrentStateInput,
  CandidateApplyCurrentStatePort,
} from "@societas/candidate-apply";
import type { BoardDocument, Precondition } from "@societas/board-schema";
import type { CurrentPreconditionState } from "@societas/candidate-conflict";

import { PostgresPersistenceAdapter } from "./adapter.js";
import { loadCandidateArtifactStates } from "./candidate-artifact-state.js";
import { int8ToSafeNumber, PostgresCodecError } from "./codec.js";
import type { SqlExecutor } from "./sql-client.js";

export interface CandidateApplyImmutableStateResolverInput {
  boardId: string;
  document: BoardDocument;
  candidateSet: CandidateSet;
  revisions: CandidateRevision[];
  preconditions: Precondition[];
}

export interface CandidateApplyImmutableStateResolver {
  resolveCurrentStates(
    input: CandidateApplyImmutableStateResolverInput,
  ): Promise<CurrentPreconditionState[]>;
}

function clone<T>(value: T): T {
  return structuredClone(value);
}

function immutablePreconditions(revisions: CandidateRevision[]): Precondition[] {
  return revisions.flatMap((revision) =>
    revision.preconditions
      .filter(
        (precondition) =>
          precondition.entityType === "artifact" ||
          precondition.entityType === "context" ||
          precondition.entityType === "designSystem",
      )
      .map((precondition) => clone(precondition)),
  );
}

export class PostgresCandidateApplyCurrentState
  implements CandidateApplyCurrentStatePort
{
  readonly #tx: SqlExecutor;
  readonly #adapter: PostgresPersistenceAdapter;
  readonly #immutableStateResolver: CandidateApplyImmutableStateResolver;

  constructor(
    tx: SqlExecutor,
    adapter: PostgresPersistenceAdapter,
    immutableStateResolver: CandidateApplyImmutableStateResolver,
    private readonly validateCurrent?: (document: BoardDocument, revisions: CandidateRevision[]) => Promise<void>,
  ) {
    this.#tx = tx;
    this.#adapter = adapter;
    this.#immutableStateResolver = immutableStateResolver;
  }

  async loadCurrentState(
    input: CandidateApplyCurrentStateInput,
  ): Promise<CandidateApplyCurrentState> {
    const head = await this.#tx.query(
      "SELECT current_sequence FROM board_head WHERE board_id = $1 FOR UPDATE",
      [input.boardId],
    );
    const row = head.rows[0] as { current_sequence?: unknown } | undefined;
    if (row?.current_sequence === undefined) {
      throw new PostgresCodecError(
        "board_head row is missing for candidate apply",
        "board_head.current_sequence",
      );
    }
    const currentBoardSequence = int8ToSafeNumber(
      row.current_sequence,
      "board_head.current_sequence",
    );
    const snapshot = await this.#adapter.getLatestBoardSnapshot(input.boardId);
    if (snapshot === undefined || snapshot.boardSequence !== currentBoardSequence) {
      throw new PostgresCodecError(
        "board_head is inconsistent with the latest persisted snapshot",
        "board_head.current_sequence",
      );
    }

    const document = clone(snapshot.document);
    await this.validateCurrent?.(document, input.revisions);
    const preconditions = immutablePreconditions(input.revisions);
    const artifactStates = await loadCandidateArtifactStates(
      this.#tx,
      preconditions,
      true,
    );
    const unresolvedPreconditions = preconditions.filter(
      (precondition) => precondition.entityType !== "artifact",
    );
    const resolvedStates = await this.#immutableStateResolver.resolveCurrentStates({
      boardId: input.boardId,
      document: clone(document),
      candidateSet: clone(input.candidateSet),
      revisions: clone(input.revisions),
      preconditions: clone(unresolvedPreconditions),
    });
    const currentPreconditionStates = [...artifactStates, ...resolvedStates];
    const internalDocument = clone(document);
    return {
      currentBoardSequence,
      board: {
        elementRevision: (id) =>
          internalDocument.elements[id]?.elementRevision,
      },
      currentPreconditionStates: clone(currentPreconditionStates),
    };
  }
}
