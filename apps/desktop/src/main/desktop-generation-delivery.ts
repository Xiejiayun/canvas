import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { readArtifactDocument, collectArtifactResourceRefs, parseArtifactResourceBindings, type ArtifactPlacementMutation } from "@societas/editable-artifact-contracts";
import { validateArtifactResourceRef } from "@societas/blob-store-contracts";
import { isDiagramType } from "@societas/prototype-artifacts";
import { prototypeDocumentForContext, prototypeFromGeneratedDocument, type ArtifactDocument } from "../../../product/src/shared/artifact-projection";
import { generationProgressFields, prototypeSize, type Prototype } from "../../../product/src/client/model";
import { parseGenerationProgress } from "../../../product/src/client/generation-progress";
import { parseDesktopGenerationInput } from "./desktop-model-service.js";
import type { DesktopGenerationRecord } from "../shared/generation-recovery.js";
import type { WorkspaceSnapshotRecord } from "./local-session-store.js";

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The retained generation presentation is invalid; its record is preserved.");
  return value as Record<string, unknown>;
};
const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const content = (prototype: unknown) => Object.fromEntries(Object.entries(object(prototype)).filter(([key]) => !["x", "y", "locked", "frameId", "bookmarked", "activePageId"].includes(key)));

/** Check the renderer's edit description against the actual normalized model input. */
export function desktopGenerationBase(input: ReturnType<typeof parseDesktopGenerationInput>, presentation: { surface: string; request: Record<string, unknown> }): Prototype | undefined {
  if (input.artifactEdit === undefined) return undefined;
  const current = object(presentation.request["currentPrototype"]) as unknown as Prototype;
  if (presentation.surface !== "canvas" || current.artifactId !== input.prototypeId || typeof current.id !== "string"
    || !isDeepStrictEqual(json(prototypeDocumentForContext(current)), json(input.artifactEdit.document))) throw new Error("The original target does not match the retained edit request.");
  return current;
}

export function projectDesktopGenerationDelivery(record: DesktopGenerationRecord, resolution: "original" | "copy") {
  if (record.state !== "completed" || record.result === undefined) throw new Error("The original generation has no saved completed result.");
  const generation = parseDesktopGenerationInput(record.input["generation"]);
  const presentation = object(record.input["presentation"]), request = object(presentation["request"]);
  const base = desktopGenerationBase(generation, { surface: String(presentation["surface"]), request });
  if (resolution === "copy" && base === undefined) throw new Error("Only a retained edit can be delivered as an independent copy.");
  const parsed = readArtifactDocument(record.result["document"]);
  if (parsed.status !== "supported") throw new Error("The saved result cannot be read by this version of Canvas.");
  const source = parsed.document;
  const kind = source.kind === "html" || source.kind === "ui" ? source.preset : source.kind;
  if (source.prototypeId !== generation.prototypeId || kind !== (isDiagramType(generation.artifactKind) ? "diagram" : generation.artifactKind)) throw new Error("The saved result does not match the original requested artifact.");
  const anchor = object(request["anchor"]);
  if (!Number.isFinite(anchor["x"]) || !Number.isFinite(anchor["y"])) throw new Error("The original result position is invalid.");
  const id = resolution === "copy" ? `recovered:${createHash("sha256").update(JSON.stringify([record.scope, record.id])).digest("hex").slice(0, 32)}` : generation.prototypeId;
  const document = { ...source, prototypeId: id };
  const position = base === undefined ? { x: Number(anchor["x"]), y: Number(anchor["y"]) }
    : { x: base.x + (resolution === "copy" ? prototypeSize(base).width + 80 : 0), y: base.y };
  const progress = record.result["progress"] === undefined ? undefined : parseGenerationProgress(record.result["progress"]);
  if (progress?.steps.some(step => step.status !== "complete" && step.status !== "skipped")) throw new Error("The saved result has unfinished generation checks.");
  const prototype: Prototype = { ...prototypeFromGeneratedDocument(document as unknown as ArtifactDocument, id, position), generationId: record.id,
    ...(progress === undefined ? {} : generationProgressFields(progress)) };
  const placeholderId = request["placeholderId"];
  const stripPlaceholder = (snapshot: WorkspaceSnapshotRecord): WorkspaceSnapshotRecord => ({ ...snapshot,
    prototypes: snapshot.prototypes.filter(value => {
      const item = object(value);
      return !(item["id"] === placeholderId && item["retainedSubmissionId"] === placeholderId && item["artifactRevisionId"] === undefined);
    }),
  });
  const conversations = (snapshot: WorkspaceSnapshotRecord): WorkspaceSnapshotRecord => {
    const entries = [
      { id: `${record.id}:prompt`, role: "user", text: presentation["surface"] === "home" ? request["intent"] : request["prompt"], createdAt: record.createdAt },
      { id: `${record.id}:result`, role: "assistant", text: resolution === "copy" ? `已将原生成结果另存为 ${prototype.title} 的独立副本。` : base === undefined ? `已保存 ${prototype.title}。` : `已将原生成结果保存到 ${prototype.title}。`, createdAt: record.updatedAt,
        ...(progress === undefined ? {} : { generationProgress: { steps: progress.steps, sources: progress.sources, ...(progress.tools === undefined ? {} : { tools: progress.tools }), ...(progress.warnings === undefined ? {} : { warnings: progress.warnings }) } }),
      },
    ];
    return { ...snapshot, conversations: [...snapshot.conversations, ...entries.filter(entry => !snapshot.conversations.some(value => object(value)["id"] === entry.id))] };
  };
  const merge = (raw: WorkspaceSnapshotRecord): WorkspaceSnapshotRecord => {
    const snapshot = stripPlaceholder(raw);
    // Compatibility with results saved by the earlier renderer path: preserve
    // subsequent edits once its generation identity is already in the Canvas.
    if (snapshot.prototypes.some(value => object(value)["generationId"] === record.id)) return conversations(snapshot);
    let accepted = prototype;
    if (base !== undefined && resolution === "original") {
      const current = snapshot.prototypes.map(object).find(value => value["id"] === base.id);
      if (current === undefined || !isDeepStrictEqual(json(content(current)), json(content(base)))) throw new Error("原作品已改变或被删除。原结果仍保留，可以另存为独立副本。");
      accepted = { ...base, ...prototype, id: base.id, artifactId: base.artifactId, artifactRevisionId: base.artifactRevisionId, version: base.version + 1,
        x: Number(current["x"]), y: Number(current["y"]), locked: current["locked"] === true,
        frameId: current["frameId"] as string | undefined, bookmarked: current["bookmarked"] as boolean | undefined,
        ...(base.kind === "diagram" && prototype.kind === "diagram" ? { width: base.width, height: base.height } : {}),
        ...((prototype.kind === "web" || prototype.kind === "mobile") && prototype.pages.some(page => page.id === current["activePageId"]) ? { activePageId: String(current["activePageId"]) } : {}),
      } as Prototype;
      return conversations({ ...snapshot, prototypes: snapshot.prototypes.map(value => object(value)["id"] === base.id ? accepted : value) });
    }
    if (snapshot.prototypes.some(value => object(value)["id"] === accepted.id || object(value)["artifactId"] === accepted.artifactId)
      || snapshot.frames?.some(value => object(value)["id"] === accepted.id)) throw new Error("The original result identity is already used in this Canvas; its saved result is preserved.");
    return conversations({ ...snapshot, prototypes: [...snapshot.prototypes, accepted] });
  };
  let nativeMutation: ArtifactPlacementMutation | undefined;
  if (prototype.kind === "poster" || prototype.kind === "scene") {
    const refs = collectArtifactResourceRefs(prototype.document), receipts = record.result["generatedResources"] ?? [];
    if (!Array.isArray(receipts) || receipts.length !== refs.length || (refs.length > 0 || record.result["resourceSessionId"] !== undefined) && record.result["resourceSessionId"] !== record.scope.sessionId) throw new Error("The saved native resources do not belong to the original Canvas.");
    const resources = parseArtifactResourceBindings(receipts.map(raw => {
      const item = object(raw), resource = item["resource"], binding = object(item["binding"]);
      validateArtifactResourceRef(resource);
      const ref = refs.find(ref => ref.hash === resource.hash);
      if (ref === undefined || ref.mediaType !== resource.mediaType || ref.sizeBytes !== resource.sizeBytes || binding["hash"] !== resource.hash || object(binding["source"])["kind"] !== "upload") throw new Error("The saved native resource receipt does not match its document.");
      return binding;
    }));
    if (new Set(resources.map(resource => resource.hash)).size !== refs.length) throw new Error("The saved resource receipts must cover every native resource exactly once.");
    nativeMutation = { operation: "create", mutationId: `generation:${prototype.artifactId}`, clientTimestamp: prototype.document.createdAt,
      document: prototype.document, resources, placement: { placementId: prototype.id, x: prototype.x, y: prototype.y, width: prototype.width, height: prototype.height } };
  }
  return { prototype, merge, stripPlaceholder, conversations, nativeMutation };
}
