// The minimal persistence face the agent-task application service consumes.
//
// This is the *consumer* view of the port surface owned by packages/persistence-ports
// (task #23). It is declared structurally here so agent-service compiles and tests in
// isolation with an in-memory test double, and binds to the concrete port package by
// structural compatibility once #23 fixes its exported interface. agent-service depends
// only on these read/write capabilities — nothing about a concrete DB driver leaks in.

import type { AgentTask, CandidateRevision, CandidateSet } from "@societas/agent-contracts";
import type { BoardDocument, BoardTransaction, ID } from "@societas/board-schema";

// A verified base the candidate is computed against: the snapshot id plus the board
// sequence it represents. Apply re-checks against this exact base.
export interface BoardBase {
  snapshotId: ID;
  boardSequence: number;
  document: BoardDocument;
}

// The persistence capabilities agent-service needs. All methods are synchronous in
// the MVP contract surface (the in-memory reference adapter is synchronous); a real
// adapter wraps a transaction boundary around each write. agent-service never reaches
// past this interface into storage internals.
export interface AgentPersistencePort {
  // Load the current board plus the base (snapshot id + sequence) the candidate must
  // be computed against. Returns undefined when the board does not exist.
  loadBoardBase(boardId: ID): BoardBase | undefined;

  // Persist a newly created task in its initial state.
  saveTask(task: AgentTask): void;

  // Load a previously saved task, or undefined when unknown.
  getTask(taskId: ID): AgentTask | undefined;

  // Persist a candidate set and its revisions atomically (proposed, non-canonical).
  saveCandidateSet(candidateSet: CandidateSet, revisions: readonly CandidateRevision[]): void;

  // Load a previously saved candidate set, or undefined when unknown.
  getCandidateSet(candidateSetId: ID): CandidateSet | undefined;

  // Replace the stored state of a candidate set (share/apply/discard transitions).
  updateCandidateSet(candidateSet: CandidateSet): void;

  // Append an accepted canonical transaction. Only reached on a successful apply; the
  // Agent path never calls this except through the injected rebase/apply gate result.
  appendTransaction(transaction: BoardTransaction): void;
}
