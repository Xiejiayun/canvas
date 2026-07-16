import {
  reject,
  validateAgentTask,
  validateCandidateRevision,
  validateSelectionProjection,
  type AgentTask,
  type CandidateRevision,
  type SelectionProjection,
} from "@societas/agent-contracts";
import type { BoardOperation, Precondition } from "@societas/board-schema";

import { CapabilityRegistry } from "./capability-registry.js";

export interface DeterministicFakeProviderOptions {
  attemptNumber?: number;
  providerId?: string;
  modelOrAgentId?: string;
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function sameProjection(left: SelectionProjection, right: SelectionProjection): boolean {
  return (
    sameStrings(left.selectedElementIds, right.selectedElementIds) &&
    left.pinnedContextRevisionId === right.pinnedContextRevisionId &&
    left.pinnedDesignSystemRevisionId === right.pinnedDesignSystemRevisionId &&
    sameStrings(left.allowedOperationTypes, right.allowedOperationTypes)
  );
}

function createOperations(
  task: AgentTask,
  projection: SelectionProjection,
  attemptNumber: number,
): BoardOperation[] {
  if (
    projection.selectedElementIds.length === 0 ||
    !projection.allowedOperationTypes.includes("transformElements")
  ) {
    return [];
  }
  return [
    {
      operationId: `fake-operation:${task.id}:attempt:${attemptNumber}:transform`,
      schemaVersion: 1,
      type: "transformElements",
      transforms: projection.selectedElementIds.map((elementId) => ({
        elementId,
        transform: { x: 0, y: 0, scaleX: 1, scaleY: 1, rotation: 0 },
      })),
    },
  ];
}

function createPreconditions(task: AgentTask, projection: SelectionProjection): Precondition[] {
  const preconditions: Precondition[] = [
    {
      entityType: "board",
      entityId: task.boardId,
      expectedRevision: task.baseBoardRevision,
    },
    {
      entityType: "context",
      entityId: projection.pinnedContextRevisionId,
      expectedRevisionId: projection.pinnedContextRevisionId,
    },
  ];
  if (projection.pinnedDesignSystemRevisionId !== undefined) {
    preconditions.push({
      entityType: "designSystem",
      entityId: projection.pinnedDesignSystemRevisionId,
      expectedRevisionId: projection.pinnedDesignSystemRevisionId,
    });
  }
  return preconditions;
}

export class DeterministicFakeProvider {
  readonly #registry: CapabilityRegistry;
  readonly #attemptNumber: number;
  readonly #providerId: string;
  readonly #modelOrAgentId: string;

  constructor(
    registry: CapabilityRegistry,
    options: DeterministicFakeProviderOptions = {},
  ) {
    const attemptNumber = options.attemptNumber ?? 1;
    if (!Number.isSafeInteger(attemptNumber) || attemptNumber < 1) {
      reject("invalid_field_value", "attemptNumber must be a positive safe integer");
    }
    if (options.providerId !== undefined && options.providerId === "") {
      reject("invalid_field_value", "providerId must be non-empty when provided");
    }
    if (options.modelOrAgentId !== undefined && options.modelOrAgentId === "") {
      reject("invalid_field_value", "modelOrAgentId must be non-empty when provided");
    }
    this.#registry = registry;
    this.#attemptNumber = attemptNumber;
    this.#providerId = options.providerId ?? "deterministic-fake-provider";
    this.#modelOrAgentId = options.modelOrAgentId ?? "deterministic-fake-v1";
  }

  generate(task: AgentTask, selectionProjection: SelectionProjection): CandidateRevision {
    validateAgentTask(task);
    validateSelectionProjection(selectionProjection);
    if (!sameProjection(task.selectionProjection, selectionProjection)) {
      reject(
        "invalid_field_value",
        "selectionProjection must exactly match the projection pinned on AgentTask",
      );
    }
    if (
      task.contextRevisionId !== selectionProjection.pinnedContextRevisionId ||
      task.designSystemRevisionId !== selectionProjection.pinnedDesignSystemRevisionId
    ) {
      reject("invalid_field_value", "AgentTask revision pins must match SelectionProjection");
    }
    const contract = this.#registry.get(task.capability);
    const allowed = new Set<string>(contract.allowedOperationTypes);
    for (const operationType of selectionProjection.allowedOperationTypes) {
      if (!allowed.has(operationType)) {
        reject(
          "unsupported_enum_value",
          "SelectionProjection operation type is not allowed by the capability contract",
          { capability: task.capability, operationType },
        );
      }
    }

    const attemptId = `fake-attempt:${task.id}:${this.#attemptNumber}`;
    const candidate: CandidateRevision = {
      id: `fake-candidate-revision:${task.id}:${this.#attemptNumber}:1`,
      candidateSetId: `fake-candidate-set:${task.id}:${this.#attemptNumber}`,
      revisionNumber: 1,
      proposedOperations: createOperations(task, selectionProjection, this.#attemptNumber),
      proposedArtifactRevisions: [],
      preconditions: createPreconditions(task, selectionProjection),
      previewRefs: [],
      validation: {
        status: "valid",
        messages: [`validated against capability contract ${contract.contractVersion}`],
      },
      provenance: {
        source: "agent-apply",
        taskId: task.id,
        attemptId,
        providerId: this.#providerId,
        modelOrAgentId: this.#modelOrAgentId,
      },
    };
    validateCandidateRevision(candidate);
    return candidate;
  }
}
