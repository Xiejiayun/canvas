import type { ArtifactResourceRef } from "@societas/blob-store-contracts";
import { collectNativeResourceRefs, readBrowserArtifactDocument, type ArtifactPlacementMutation, type ArtifactPlacementMutationResult, type ArtifactResourceBinding, type NativeArtifactDocument, type NewPlacement, type PlacementMutationTarget } from "@societas/editable-artifact-contracts/browser";
import { nextClientId } from "./client-id";
import { verifyNativeResource, type NativeArtifactPort } from "./native-artifact-api";
import type { NativeDraftLease, NativeDraftRecord, NativeDraftScope, NativeDraftStore, NativeEditorDraft } from "./native-artifact-drafts";

export interface NativeChangeContext { placementId: string; baseRevisionId: string; editSequence: number }
export interface NativeCheckpointContext extends NativeChangeContext { draft: NativeEditorDraft; dirty: boolean; resourceState: "complete" | "local-only"; cleared?: boolean }
export class StaleNativeSessionError extends Error { constructor() { super("此编辑会话已切换或基准版本已改变，请使用当前实例。"); this.name = "StaleNativeSessionError"; } }
export interface NativeSessionOptions {
  scope: NativeDraftScope;
  document: NativeArtifactDocument;
  target: PlacementMutationTarget;
  expectedHeadRevisionId: string;
  store: NativeDraftStore;
  port: NativeArtifactPort;
  onSaved?(receipt: ArtifactPlacementMutationResult, document: NativeArtifactDocument): Promise<void> | void;
  onCheckpoint?(record: NativeDraftRecord): void;
}
export class NativeArtifactSession {
  readonly generationId = nextClientId("native-editor");
  readonly scope: NativeDraftScope;
  private active = true;
  private checkpointSequence = 0;
  private lease?: NativeDraftLease;
  private recovery?: NativeDraftRecord;
  private target: PlacementMutationTarget;
  private document: NativeArtifactDocument;
  private headRevisionId: string;
  private readonly proofs = new Map<string, ArtifactResourceBinding>();
  private readonly uploads = new Map<string, { id: string; resource: ArtifactResourceRef; bytes: Uint8Array; completedAt?: number }>();
  private attempt?: { key: string; mutation: ArtifactPlacementMutation; receipt?: ArtifactPlacementMutationResult };
  private saving = false;
  constructor(private readonly options: NativeSessionOptions) {
    this.scope = structuredClone(options.scope); this.target = { ...options.target }; this.document = structuredClone(options.document); this.headRevisionId = options.expectedHeadRevisionId;
    if (this.scope.placementId !== this.target.placementId || this.scope.artifactId !== this.target.artifactId || this.document.prototypeId !== this.target.artifactId) throw new Error("编辑会话的资源与摆放身份不一致。");
    for (const resource of collectNativeResourceRefs(this.document)) this.proofs.set(resource.hash, { hash: resource.hash, source: { kind: "revision", artifactId: this.target.artifactId, revisionId: this.target.revisionId } });
  }
  get currentRevisionId(): string { return this.target.revisionId; }
  get initialDraft(): NativeEditorDraft | undefined { return this.recovery?.draft; }
  get recoveryConflict(): boolean { return this.recovery !== undefined && this.recovery.baseRevisionId !== this.target.revisionId; }
  get recoveryRecord(): NativeDraftRecord | undefined { return this.recovery; }
  get historical(): boolean { return this.target.revisionId !== this.headRevisionId; }
  private assertCurrent(context?: NativeChangeContext): void {
    if (!this.active || context !== undefined && (context.placementId !== this.target.placementId || context.baseRevisionId !== this.target.revisionId)) throw new StaleNativeSessionError();
  }
  async open(): Promise<void> {
    this.assertCurrent();
    const lease = await this.options.store.open(this.scope); this.assertCurrent();
    if (lease.draft !== undefined) {
      const record = lease.draft, draft = record.draft;
      if (record.kind !== this.document.kind || draft.placementId !== this.scope.placementId || draft.baseRevisionId !== record.baseRevisionId || draft.editSequence !== record.editSequence || draft.format !== `canvas-${record.kind}-editor-draft/1`) throw new Error("原草稿身份或封装不一致，已保留原始数据，未打开可写编辑器。");
      this.recovery = record;
    }
    this.lease = lease;
  }
  async discardRecovery(): Promise<void> {
    this.assertCurrent();
    if (this.lease === undefined) throw new Error("草稿存储尚未打开。");
    await this.lease.clear(++this.checkpointSequence); this.assertCurrent(); this.recovery = undefined;
  }
  /** Content may be null for new local-only resources; never substitute an older document. */
  async checkpoint(_content: unknown, context: NativeCheckpointContext): Promise<void> {
    this.assertCurrent(context);
    if (this.recoveryConflict) throw new Error("原草稿与当前版本冲突，尚未处理原草稿。");
    if (this.lease === undefined) throw new Error("草稿存储尚未打开，当前编辑仍未保存。");
    if (context.draft.placementId !== context.placementId || context.draft.baseRevisionId !== context.baseRevisionId || context.draft.editSequence !== context.editSequence) throw new Error("编辑器草稿与检查点身份不一致。");
    const record: NativeDraftRecord = { kind: this.document.kind, baseRevisionId: context.baseRevisionId, editSequence: context.editSequence, updatedAt: new Date().toISOString(), draft: structuredClone(context.draft) };
    const sequence = ++this.checkpointSequence;
    await this.lease.write(sequence, record); this.assertCurrent(context);
    if (sequence === this.checkpointSequence) { this.recovery = record; this.options.onCheckpoint?.(record); }
  }
  async stage(resource: ArtifactResourceRef, bytes: Uint8Array): Promise<ArtifactResourceRef> {
    this.assertCurrent(); await verifyNativeResource(resource, bytes); this.assertCurrent();
    // Saving makes revision membership durable; never downgrade it to a 24-hour upload.
    const saved = collectNativeResourceRefs(this.document).find(reference => reference.hash === resource.hash);
    if (this.proofs.get(resource.hash)?.source.kind === "revision" && saved?.mediaType === resource.mediaType && saved.sizeBytes === resource.sizeBytes) return { ...resource };
    let upload = this.uploads.get(resource.hash);
    if (upload !== undefined && (upload.resource.mediaType !== resource.mediaType || upload.resource.sizeBytes !== resource.sizeBytes)) throw new Error("相同资源哈希的声明不一致。");
    if (upload === undefined || upload.completedAt !== undefined && Date.now() - upload.completedAt >= 23 * 60 * 60 * 1000) { upload = { id: nextClientId("native-upload"), resource: { ...resource }, bytes: new Uint8Array(bytes) }; this.uploads.set(resource.hash, upload); }
    if (upload.completedAt === undefined) { await this.options.port.stage(resource, bytes, upload.id); this.assertCurrent(); upload.completedAt = Date.now(); }
    this.proofs.set(resource.hash, { hash: resource.hash, source: { kind: "upload", uploadId: upload.id } });
    return { ...resource };
  }
  async read(resource: ArtifactResourceRef): Promise<Uint8Array> {
    this.assertCurrent();
    const proof = this.proofs.get(resource.hash);
    if (proof === undefined) throw new Error("该资源不属于本次已授权版本或上传。");
    const bytes = await this.options.port.read(resource, proof.source); this.assertCurrent(); return bytes;
  }
  async save(content: NativeArtifactDocument["content"], context: NativeChangeContext, keepPreviousPlacement?: NewPlacement): Promise<{ revisionId: string }> {
    this.assertCurrent(context);
    if (this.recoveryConflict || this.historical) throw new Error("历史版本需要先另存为新资源；冲突草稿不能覆盖当前版本。");
    if (this.saving) throw new Error("此实例正在保存。");
    this.saving = true;
    try {
    const document = { ...this.document, content: structuredClone(content) } as NativeArtifactDocument;
    if (document.kind === "poster" && document.resourceOrigins !== undefined) {
      // Replaced or removed image bytes no longer carry the old Scene provenance.
      document.resourceOrigins = Object.fromEntries(Object.entries(document.resourceOrigins).filter(([assetId, origin]) => document.content.resources[assetId]?.hash === origin.imageHash));
      if (Object.keys(document.resourceOrigins).length === 0) delete document.resourceOrigins;
    }
    const checked = readBrowserArtifactDocument(document);
    if (checked.status !== "supported") throw new Error("该原生文档格式不受支持。");
    for (const resource of collectNativeResourceRefs(document)) {
      const upload = this.uploads.get(resource.hash);
      if (this.proofs.get(resource.hash)?.source.kind === "upload" && upload?.completedAt !== undefined && Date.now() - upload.completedAt >= 23 * 60 * 60 * 1000) await this.stage(resource, upload.bytes);
    }
    this.assertCurrent(context);
    const resources = collectNativeResourceRefs(document).map(resource => {
      const proof = this.proofs.get(resource.hash); if (proof === undefined) throw new Error("新资源尚未完成暂存，未提交版本。"); return proof;
    });
    const key = JSON.stringify({ document, target: this.target, resources, keepPreviousPlacement });
    // Transport failures retry the exact transaction; a retry cannot mint duplicate revisions.
    if (this.attempt?.key !== key) {
      const timestamp = new Date().toISOString(); document.updatedAt = timestamp;
      this.attempt = { key, mutation: { operation: "save", mutationId: nextClientId("native-save"), clientTimestamp: timestamp, document, target: { ...this.target }, expectedHeadRevisionId: this.headRevisionId, resources: structuredClone(resources), ...(keepPreviousPlacement === undefined ? {} : { keepPreviousPlacement: { ...keepPreviousPlacement } }) } };
    }
    const attempt = this.attempt;
      const receipt = attempt.receipt ??= await this.options.port.mutate(attempt.mutation); this.assertCurrent(context);
      const placement = receipt.placement, revision = receipt.revision;
      if (placement === null || !("artifactId" in placement) || !("artifactRevisionId" in placement) || placement.id !== this.target.placementId || placement.artifactId !== this.target.artifactId || revision === undefined || revision.artifactId !== this.target.artifactId || revision.projectId !== this.scope.projectId || placement.artifactRevisionId !== revision.revisionId || revision.document.kind !== this.document.kind || revision.document.prototypeId !== this.target.artifactId) throw new Error("保存回执的实例或版本身份不一致，未更新编辑会话。");
      const contracts = await import("@societas/editable-artifact-contracts");
      const validateDocument: (value: unknown) => void = contracts.validateEditableArtifactDocument;
      validateDocument(revision.document);
      await this.options.onSaved?.(receipt, revision.document as NativeArtifactDocument); this.assertCurrent(context);
      this.document = structuredClone(revision.document) as NativeArtifactDocument;
      this.target = { ...this.target, revisionId: revision.revisionId, elementRevision: placement.elementRevision };
      this.headRevisionId = revision.revisionId; this.attempt = undefined;
      // The editor emits a fresh opaque checkpoint with this base after save resolves.
      this.recovery = undefined;
      for (const resource of collectNativeResourceRefs(this.document)) this.proofs.set(resource.hash, { hash: resource.hash, source: { kind: "revision", artifactId: this.target.artifactId, revisionId: revision.revisionId } });
      this.uploads.clear();
      return { revisionId: revision.revisionId };
    } finally { this.saving = false; }
  }
  /** Capture the last opaque state before a parent unmount; later editor callbacks stay fenced. */
  async closeWithDraft(draft: NativeEditorDraft | null): Promise<void> {
    if (!this.active) return;
    try {
      if (draft === null || this.recoveryConflict || this.historical) return;
      this.assertCurrent(draft);
      if (draft.format !== `canvas-${this.document.kind}-editor-draft/1` || !Number.isSafeInteger(draft.editSequence) || draft.editSequence < 0) throw new Error("关闭时的草稿封装无效，原恢复点已保留。");
      if (this.lease === undefined) throw new Error("本机恢复点尚未准备好，原草稿已保留。");
      const record: NativeDraftRecord = { kind: this.document.kind, baseRevisionId: draft.baseRevisionId, editSequence: draft.editSequence, updatedAt: new Date().toISOString(), draft: structuredClone(draft) };
      const write = this.lease.write(++this.checkpointSequence, record);
      this.active = false;
      await write;
    } finally { this.active = false; }
  }
  close(): void { this.active = false; }
}
