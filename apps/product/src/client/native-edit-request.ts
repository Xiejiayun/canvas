import { validateScopedNativeArtifactEdit } from "@societas/editable-artifact-contracts";
import { isNativePrototype, type Prototype } from "./model";
import type { CreateTaskInput } from "./lifecycle-api";
import type { SubmissionRecoveryDraft } from "./submission-recovery-store";

export interface NativeEditSubmissionAcknowledgement { retained: true }

export interface NativeEditRequest {
  placementId: string;
  artifactId: string;
  revisionId: string;
  goal: string;
  scope: "document" | "page" | "selection";
  pageId?: string;
  objectIds: string[];
}

/** The readable recovery card and executable request describe the same saved source. */
export function nativeEditSubmission(request: NativeEditRequest, target: Prototype | undefined, boardRevision: number | undefined, contextRevisionId: string | undefined, idempotencyKey: string): { input: CreateTaskInput; draft: SubmissionRecoveryDraft } {
  const input = nativeEditTaskInput(request, target, boardRevision, contextRevisionId, idempotencyKey);
  const pageId = input.selectionProjection.selectedPageId;
  return { input, draft: { prompt: request.goal.trim(), images: [], artifactReferences: [],
    target: { label: target!.title, boardElementId: request.placementId, artifactRevisionId: request.revisionId,
      ...(pageId === undefined ? {} : { pageId }),
    },
  } };
}

/** Freeze the editor's saved revision and selection against an authoritative workspace read. */
export function nativeEditTaskInput(request: NativeEditRequest, target: Prototype | undefined, boardRevision: number | undefined, contextRevisionId: string | undefined, idempotencyKey: string): CreateTaskInput {
  if (!isNativePrototype(target) || target.id !== request.placementId || target.boardElementId !== request.placementId || target.placementIdentityUnresolved || target.artifactId !== request.artifactId || target.artifactRevisionId !== request.revisionId) throw new Error("编辑目标已变化。请重新打开并保存当前实例后重试。");
  if (target.artifactHeadRevisionId !== request.revisionId) throw new Error("历史版本需要先另存为独立资源，再请求 AI 编辑。");
  if (boardRevision === undefined || contextRevisionId === undefined) throw new Error("当前画布版本尚未同步，请稍后重试。");
  const goal = request.goal.trim();
  if (goal.length === 0 || goal.length > 10_000) throw new Error("请输入 1–10000 字的编辑要求。");
  const editScope = { scope: request.scope, pageId: request.pageId ?? "", objectIds: [...request.objectIds] };
  // The shared scope validator checks page membership, removed nodes and selection bounds.
  validateScopedNativeArtifactEdit(target.document, target.document, editScope);
  return {
    capability: "native-edit",
    structuredIntent: { goal, scope: editScope.scope },
    selectionProjection: { selectedElementIds: [request.placementId], selectedArtifactRevisionId: request.revisionId,
      ...(editScope.pageId === "" ? {} : { selectedPageId: editScope.pageId }), selectedSemanticObjectIds: editScope.objectIds,
      pinnedContextRevisionId: contextRevisionId, allowedOperationTypes: ["replaceArtifactRevision"] },
    contextRevisionId, baseBoardRevision: boardRevision, visibility: "private", idempotencyKey,
  };
}
