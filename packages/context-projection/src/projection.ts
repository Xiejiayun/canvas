// Capability-scoped context projection (DESIGN.md §9.2).
//
// Builds the minimal context an Agent provider is allowed to see for a task:
// only the selected elements, the adjacency strictly needed to reason about them
// (ancestor frames/groups and the direct children of selected containers), the
// pinned context/design-system revisions, and the operation set that is the
// intersection of what the selection permits and what the capability contract
// allows. The Agent never receives the full board document.
//
// Media is passed by short-lived signed reference (via an injected signer), never
// as an embedded blob. The builder is a pure function: no clock, randomness, or
// network — the signer is injected so signing stays deterministic in tests.

import type { SelectionProjection } from "@societas/agent-contracts";
import type {
  BoardDocument,
  BoardElement,
  ID,
} from "@societas/board-schema";
import { ROOT_PARENT, isContainerType } from "@societas/board-schema";

import { reject } from "./errors.js";

// Element types whose payload is backed by an artifact revision. Their pixels /
// bytes live behind a signed reference; the projection carries only the pinned
// artifact revision ids plus the signer's short-lived ref, never the blob.
const ARTIFACT_BACKED_TYPES = new Set<string>([
  "image",
  "diagram",
  "ui",
  "video",
  "model3d",
]);

export interface SignedMediaRef {
  artifactId: ID;
  artifactRevisionId: ID;
  ref: string;
}

// The capability face this builder needs: the operation types the capability
// contract permits. Kept minimal so the package does not depend on the runtime
// capability registry; the caller passes the resolved contract's allowlist.
export interface CapabilityAllowlist {
  allowedOperationTypes: readonly string[];
}

// Injected signer. Given the pinned artifact revision, returns an opaque
// short-lived reference string. The builder never inspects or fabricates it.
export type MediaSigner = (input: {
  artifactId: ID;
  artifactRevisionId: ID;
}) => string;

export interface ProjectedElement {
  id: ID;
  type: string;
  elementRevision: number;
  parentId?: ID;
  selected: boolean;
}

export interface VisibleFrameSummary {
  id: ID;
  childCount: number;
}

export interface ContextProjection {
  boardId: ID;
  baseBoardRevision: number;
  pinnedContextRevisionId: ID;
  pinnedDesignSystemRevisionId?: ID;
  selectedElementIds: readonly ID[];
  allowedOperationTypes: readonly string[];
  elements: readonly ProjectedElement[];
  visibleFrames: readonly VisibleFrameSummary[];
  mediaRefs: readonly SignedMediaRef[];
}

export interface BuildProjectionInput {
  board: BoardDocument;
  selection: SelectionProjection;
  capability: CapabilityAllowlist;
  signMedia: MediaSigner;
}

function requireElement(board: BoardDocument, id: ID): BoardElement {
  const element = board.elements[id];
  if (element === undefined) {
    reject("unknown_selected_element", "selected element is not on the board", {
      elementId: id,
    });
  }
  return element;
}

// Ancestor chain up to (excluding) the root, so the Agent can reason about the
// containing frames/groups of a selection without seeing unrelated subtrees.
function collectAncestors(
  board: BoardDocument,
  element: BoardElement,
  into: Set<ID>,
): void {
  let parentId = element.parentId;
  while (parentId !== undefined && parentId !== ROOT_PARENT) {
    if (into.has(parentId)) return;
    into.add(parentId);
    const parent = board.elements[parentId];
    if (parent === undefined) return;
    parentId = parent.parentId;
  }
}

function orderedChildren(board: BoardDocument, containerId: ID): readonly ID[] {
  return board.orderByParent[containerId] ?? [];
}

function intersectAllowlist(
  selection: SelectionProjection,
  capability: CapabilityAllowlist,
): string[] {
  const capabilityAllowed = new Set<string>(capability.allowedOperationTypes);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const type of selection.allowedOperationTypes) {
    if (capabilityAllowed.has(type) && !seen.has(type)) {
      seen.add(type);
      result.push(type);
    }
  }
  return result;
}

export function buildContextProjection(
  input: BuildProjectionInput,
): ContextProjection {
  const { board, selection, capability, signMedia } = input;

  if (selection.pinnedContextRevisionId !== board.contextRevisionId) {
    reject("stale_context_pin", "pinned context revision no longer matches the board", {
      pinned: selection.pinnedContextRevisionId,
      current: board.contextRevisionId,
    });
  }
  if (
    selection.pinnedDesignSystemRevisionId !== undefined &&
    selection.pinnedDesignSystemRevisionId !== board.designSystemRevisionId
  ) {
    reject(
      "stale_design_system_pin",
      "pinned design-system revision no longer matches the board",
      {
        pinned: selection.pinnedDesignSystemRevisionId,
        current: board.designSystemRevisionId ?? null,
      },
    );
  }

  const allowedOperationTypes = intersectAllowlist(selection, capability);
  if (allowedOperationTypes.length === 0) {
    reject(
      "empty_operation_allowlist",
      "no operation type is permitted by both the selection and the capability",
    );
  }

  const selectedSet = new Set<ID>(selection.selectedElementIds);
  const included = new Set<ID>();
  for (const id of selection.selectedElementIds) {
    const element = requireElement(board, id);
    included.add(id);
    collectAncestors(board, element, included);
    if (isContainerType(element.type)) {
      for (const childId of orderedChildren(board, id)) {
        included.add(childId);
      }
    }
  }

  const elements: ProjectedElement[] = [];
  const visibleFrames: VisibleFrameSummary[] = [];
  const mediaRefs: SignedMediaRef[] = [];
  for (const id of included) {
    const element = board.elements[id];
    if (element === undefined) continue;
    const projected: ProjectedElement = {
      id: element.id,
      type: element.type,
      elementRevision: element.elementRevision,
      selected: selectedSet.has(element.id),
    };
    if (element.parentId !== undefined) projected.parentId = element.parentId;
    elements.push(projected);

    if (element.type === "frame") {
      visibleFrames.push({
        id: element.id,
        childCount: orderedChildren(board, element.id).length,
      });
    }
    if (
      ARTIFACT_BACKED_TYPES.has(element.type) &&
      "artifactId" in element &&
      "artifactRevisionId" in element
    ) {
      const artifactId = (element as { artifactId: ID }).artifactId;
      const artifactRevisionId = (element as { artifactRevisionId: ID })
        .artifactRevisionId;
      mediaRefs.push({
        artifactId,
        artifactRevisionId,
        ref: signMedia({ artifactId, artifactRevisionId }),
      });
    }
  }

  elements.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  visibleFrames.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  mediaRefs.sort((left, right) =>
    left.artifactId < right.artifactId ? -1 : left.artifactId > right.artifactId ? 1 : 0,
  );

  const projection: ContextProjection = {
    boardId: board.id,
    baseBoardRevision: board.boardRevision,
    pinnedContextRevisionId: selection.pinnedContextRevisionId,
    selectedElementIds: [...selection.selectedElementIds],
    allowedOperationTypes,
    elements,
    visibleFrames,
    mediaRefs,
  };
  if (selection.pinnedDesignSystemRevisionId !== undefined) {
    projection.pinnedDesignSystemRevisionId = selection.pinnedDesignSystemRevisionId;
  }
  return projection;
}
