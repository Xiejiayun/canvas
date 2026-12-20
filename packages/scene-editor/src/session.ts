import {
  applyOperations, cloneDocument, createEmptyDocument, createDeskDocument, snapshotToValue,
  validateDocument, createAssetImport, verifyAssetBytes, valuesEqual, newId, SCENE_LIMITS,
  decodeDraft, encodeDraft, importNative, digest, ownBuffer,
  migrateLegacyToPrototype, migrateToSketch, migrateToRevolve, migrateToConstraint, migrateToBoolean,
  migrateToComponent, migrateToAssembly, migrateToMechanism, migrateToSpace,
  type SceneDocument, type SceneOperation, type NativeArchiveSource,
} from '@societas/scene-core';
import type {SceneContext, SceneEditorDraft, SceneEditorHost, SceneResourceRef} from './host.js';
import {bytesBase64, readEnvelope} from './draft-envelope.js';

export interface EditorState {
  document: SceneDocument; selected: string[]; readOnly: boolean; compare: boolean; thumbnail: boolean;
  dirty: boolean; saving: boolean; restoring: boolean; status: string; error: string | null; draftMessage: string | null;
  draft: SceneEditorDraft | null; remote: {document: SceneDocument; context: SceneContext} | null;
  baseRevisionId: string; undoCount: number; redoCount: number; revision: number; contextRevision: number; title: string; compatibilityError: string | null;
}
interface HistoryEntry {document: SceneDocument; journal: SceneOperation[][]}

/** Owns one Placement's editable document; renderer resources never become authority. */
export class SceneSession {
  private listeners = new Set<() => void>();
  private undoStack: HistoryEntry[] = [];
  private redoStack: HistoryEntry[] = [];
  private journal: SceneOperation[][] = [];
  private saved: SceneDocument;
  private pending = new Map<string, Uint8Array>();
  private bytes = new Map<string, Uint8Array | null>();
  private verifiedAssets = new Set<string>();
  private backupTimer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;
  private draftUnread = false;
  private backupQueue: Promise<void> = Promise.resolve();
  private fieldPending = false;
  private gesturePending = false;
  private pendingForms = new Set<object>();
  get pendingInput(): boolean {return this.fieldPending || this.gesturePending || this.pendingForms.size > 0;}
  set pendingInput(value: boolean) {this.fieldPending = value;}
  setGesturePending(active: boolean): void {
    if (this.gesturePending === active || this.disposed) return;
    this.gesturePending = active;
    this.update({});
  }
  get hasPendingForms(): boolean {return this.pendingForms.size > 0;}
  setPendingForm(owner: object, pending: boolean): void {
    if (this.pendingForms.has(owner) === pending || this.disposed) return;
    if (pending) this.pendingForms.add(owner); else this.pendingForms.delete(owner);
    this.update({});
  }
  state: EditorState;

  constructor(public host: SceneEditorHost, public context: SceneContext, document: SceneDocument, options: {thumbnail?: boolean; initialDraft?: SceneEditorDraft | null} = {}) {
    if (!context.revisionId || !context.placementId) throw new Error('Scene 缺少正式版本或 Placement 标识');
    document = cloneDocument(validateDocument(document)); this.saved = cloneDocument(document);
    this.draftUnread = !!options.initialDraft;
    this.state = {document, selected: [], readOnly: context.readOnly || !!options.thumbnail, compare: false, thumbnail: !!options.thumbnail,
      dirty: false, saving: false, restoring: false, status: '已保存', error: null, draftMessage: null, draft: options.initialDraft ?? null,
      remote: null, baseRevisionId: context.revisionId, undoCount: 0, redoCount: 0, revision: 0, contextRevision: 0, compatibilityError: null, title: context.title};
  }
  subscribe = (listener: () => void): (() => void) => {this.listeners.add(listener); return () => {this.listeners.delete(listener);};};
  getSnapshot = (): EditorState => this.state;
  private live(): void {if (this.disposed) throw new Error('Scene 会话已关闭');}
  private update(patch: Partial<EditorState>): void {if (this.disposed) return; this.state = {...this.state, ...patch}; for (const listener of this.listeners) listener();}
  report(error: unknown): void {this.update({error: error instanceof Error ? error.message : String(error)});}
  clearError(): void {this.update({error: null});}
  select(ids: string[]): void {
    const selected = [...new Set(ids)].filter(id => this.state.document.scene.nodes[id]);
    if (this.hasPendingForms && !valuesEqual(selected, this.state.selected)) {this.report(new Error('请先应用或重置表单修改，再切换对象')); return;}
    this.update({selected});
  }
  get profile(): 'legacy' | 'prototype' | 'sketch' | 'revolve' | 'constraint' | 'boolean' | 'component' | 'assembly' | 'mechanism' | 'space' {
    return ({1: 'legacy', 2: 'prototype', 3: 'sketch', 4: 'revolve', 5: 'constraint', 6: 'boolean', 7: 'component', 8: 'assembly', 9: 'mechanism', 10: 'space'} as const)[this.state.document.version];
  }
  assertSupportedContract(document = this.state.document): void {
    this.live(); if (this.state.compatibilityError) throw new Error(this.state.compatibilityError);
    // Constructors, replacements and operations validate geometry. This guard
    // checks the host contract without reevaluating every Boolean on each action.
    if (!Number.isInteger(document.version) || document.version < 1 || document.version > 10) throw new Error('不支持的 Scene 文档版本');
  }
  /** Canvas saves the upgraded document as a new revision; the original stays in history. */
  upgradeToLatest(): void {
    this.editable(); if (this.pendingInput) throw new Error('请先完成输入，再启用完整建模');
    if (this.state.document.version === 10) return;
    this.replace(migrateToSpace(this.state.document));
  }
  private get writeBlocked(): boolean {return this.state.readOnly || this.state.saving || this.state.restoring || this.draftUnread;}
  private editable(): void {this.assertSupportedContract(); if (this.writeBlocked) throw new Error('当前文档为只读、正在保存或草稿尚未恢复');}
  private unchangedForReplacement(start: EditorState): void {
    this.editable();
    if (this.state.revision !== start.revision || this.state.contextRevision !== start.contextRevision || this.state.remote !== start.remote || this.pendingInput) throw new Error('读取期间场景已发生变化；当前内容已保留，请重新导入或恢复草稿');
  }
  private changed(next: SceneDocument): void {
    const dirty = !valuesEqual(next, this.saved);
    this.update({document: next, dirty, selected: this.state.selected.filter(id => next.scene.nodes[id]), revision: this.state.revision + 1,
      undoCount: this.undoStack.length, redoCount: this.redoStack.length, status: dirty ? '未保存' : '已保存', error: null});
    this.pruneBytes(); this.scheduleBackup();
  }
  private pruneBytes(): void {
    const retained = new Set([this.saved, this.state.document, ...this.undoStack.map(entry => entry.document), ...this.redoStack.map(entry => entry.document)]
      .flatMap(doc => Object.values(doc.scene.assets).map(asset => asset.sha256)));
    for (const hash of this.bytes.keys()) if (!retained.has(hash)) this.bytes.delete(hash);
    for (const hash of this.pending.keys()) if (!retained.has(hash)) this.pending.delete(hash);
  }
  apply(operations: SceneOperation[]): void {
    this.editable(); const result = applyOperations(this.state.document, operations); if (!result.changed) return;
    this.undoStack.push({document: this.state.document, journal: this.journal}); if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = []; this.journal = [...this.journal, operations]; this.changed(result.document);
  }
  replace(document: SceneDocument, assets: Map<string, Uint8Array> = new Map()): void {
    this.editable(); const next = cloneDocument(validateDocument(document));
    const retired = new Set([...this.state.document.scene.retiredNodeIds, ...next.scene.retiredNodeIds]);
    for (const id of Object.keys(this.state.document.scene.nodes)) if (!next.scene.nodes[id]) retired.add(id);
    if (Object.keys(next.scene.nodes).some(id => retired.has(id))) throw new Error('导入内容复用了已删除对象的 ID；请导入到新文档，以免评论指向其他对象');
    next.scene.retiredNodeIds = [...retired];
    if (next.version !== 1 && this.state.document.version !== 1) {
      const retiredParameters = new Set([...this.state.document.scene.retiredParameterIds, ...next.scene.retiredParameterIds]);
      for (const id of Object.keys(this.state.document.scene.parameters)) if (!next.scene.parameters[id]) retiredParameters.add(id);
      if (Object.keys(next.scene.parameters).some(id => retiredParameters.has(id))) throw new Error('导入内容复用了已删除参数的 ID；请导入到新文档');
      next.scene.retiredParameterIds = [...retiredParameters];
    }
    if ('components' in next.scene && 'components' in this.state.document.scene) {
      const retiredComponents = new Set([...this.state.document.scene.retiredComponentIds, ...next.scene.retiredComponentIds]);
      for (const id of Object.keys(this.state.document.scene.components)) if (!next.scene.components[id]) retiredComponents.add(id);
      if (Object.keys(next.scene.components).some(id => retiredComponents.has(id))) throw new Error('导入内容复用了已删除组件定义的 ID；请导入到新文档');
      next.scene.retiredComponentIds = [...retiredComponents];
    }
    if ('joints' in next.scene && 'joints' in this.state.document.scene) {
      const previous = this.state.document.scene;
      for (const [id, joint] of Object.entries(next.scene.joints)) {
        if (previous.joints[id] && previous.joints[id]!.type !== joint.type) throw new Error('导入内容改变了已有运动副的类型但复用了 ID；请导入到新文档');
      }
      for (const [active, tombstones, label] of [['componentFrames', 'retiredFrameIds', '基准'], ['joints', 'retiredJointIds', '运动副']] as const) {
        const retired = new Set([...previous[tombstones], ...next.scene[tombstones]]);
        for (const id of Object.keys(previous[active])) if (!next.scene[active][id]) retired.add(id);
        if (Object.keys(next.scene[active]).some(id => retired.has(id))) throw new Error(`导入内容复用了已删除${label}的 ID；请导入到新文档`);
        next.scene[tombstones] = [...retired];
      }
    }
    if ('sketches' in next.scene && 'sketches' in this.state.document.scene) {
      const previous = this.state.document.scene, retiredSketches = new Set([...previous.retiredSketchIds, ...next.scene.retiredSketchIds]);
      for (const id of Object.keys(previous.sketches)) if (!next.scene.sketches[id]) retiredSketches.add(id);
      if (Object.keys(next.scene.sketches).some(id => retiredSketches.has(id))) throw new Error('导入内容复用了已删除轮廓的 ID；请导入到新文档');
      next.scene.retiredSketchIds = [...retiredSketches];
      for (const [id, sketch] of Object.entries(next.scene.sketches)) {
        const before = previous.sketches[id]; if (!before) continue;
        const retired = new Set([...before.retiredPrimitiveIds, ...sketch.retiredPrimitiveIds]);
        for (const primitiveId of Object.keys(before.primitives)) if (!sketch.primitives[primitiveId]) retired.add(primitiveId);
        if (Object.keys(sketch.primitives).some(primitiveId => retired.has(primitiveId))) throw new Error('导入内容复用了已删除图元的 ID；请导入到新文档');
        sketch.retiredPrimitiveIds = [...retired];
      }
    }
    if ('sketchConstraints' in next.scene && 'sketchConstraints' in this.state.document.scene) {
      for (const [id, before] of Object.entries(this.state.document.scene.sketchConstraints)) {
        if (!next.scene.sketches[id]) continue;
        const system = next.scene.sketchConstraints[id];
        if (!system) throw new Error('导入内容移除了已有轮廓的约束系统；请导入到新文档');
        for (const [constraintId, constraint] of Object.entries(system.constraints)) {
          if (before.constraints[constraintId] && before.constraints[constraintId]!.type !== constraint.type) throw new Error('导入内容改变了已有约束的类型但复用了 ID；请导入到新文档');
        }
        for (const [active, tombstones, label] of [['constraints', 'retiredConstraintIds', '约束'], ['constructionLines', 'retiredConstructionIds', '构造线']] as const) {
          const retired = new Set([...before[tombstones], ...system[tombstones]]);
          for (const itemId of Object.keys(before[active])) if (!system[active][itemId]) retired.add(itemId);
          if (Object.keys(system[active]).some(itemId => retired.has(itemId))) throw new Error(`导入内容复用了已删除${label}的 ID；请导入到新文档`);
          system[tombstones] = [...retired];
        }
      }
    }
    validateDocument(next);

    // Reject an import before it replaces the document if its original bytes
    // cannot fit the recoverable native draft envelope.
    encodeDraft(next, new Map([...this.pending, ...assets]));
    this.undoStack.push({document: this.state.document, journal: this.journal}); if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = []; this.journal = [];
    for (const [hash, data] of assets) {this.pending.set(hash, data.slice()); this.bytes.set(hash, data.slice());}
    this.changed(next);
  }
  template(): void {
    if (Object.keys(this.state.document.scene.nodes).length || this.state.document.version !== 1 && Object.keys(this.state.document.scene.parameters).length || 'sketches' in this.state.document.scene && Object.keys(this.state.document.scene.sketches).length || 'components' in this.state.document.scene && Object.keys(this.state.document.scene.components).length) throw new Error('桌面样例仅可应用到空场景；请新建文档或先删除已有对象');
    const desk = cloneDocument(createDeskDocument());
    const identities = new Map(Object.keys(desk.scene.nodes).map(id => [id, newId()]));
    desk.scene.nodes = Object.fromEntries(Object.entries(desk.scene.nodes).map(([id, node]) => [identities.get(id)!, { ...node, parentId: node.parentId ? identities.get(node.parentId)! : null }]));
    this.replace(this.profile === 'space' ? migrateToSpace(desk) : this.profile === 'mechanism' ? migrateToMechanism(desk) : this.profile === 'assembly' ? migrateToAssembly(desk) : this.profile === 'component' ? migrateToComponent(desk) : this.profile === 'boolean' ? migrateToBoolean(desk) : this.profile === 'constraint' ? migrateToConstraint(desk) : this.profile === 'revolve' ? migrateToRevolve(desk) : this.profile === 'sketch' ? migrateToSketch(desk) : this.profile === 'prototype' ? migrateLegacyToPrototype(desk) : desk);
  }
  async templateFromArchive(read: () => Promise<Uint8Array | NativeArchiveSource>): Promise<void> {
    this.editable();
    if (this.state.document.version !== 1 || Object.keys(this.state.document.scene.nodes).length) throw new Error('日光客厅请载入到空白 Scene 文档');
    const start = this.state;
    const source = await read();
    const result = await importNative(source), document = result.document;
    if (document.version !== 1) throw new Error('不支持的场景样例版本');
    // A template creates new objects. Remap every reference, including GLB
    // instance identities, so reloading it cannot revive retired comment targets.
    const nodes = new Map(Object.keys(document.scene.nodes).map(id => [id, newId()]));
    const materials = new Map(Object.keys(document.scene.materials).map(id => [id, newId()]));
    const assets = new Map(Object.keys(document.scene.assets).map(id => [id, newId()]));
    document.scene.nodes = Object.fromEntries(Object.entries(document.scene.nodes).map(([id, source]) => {
      const node = { ...source, parentId: source.parentId ? nodes.get(source.parentId)! : null };
      if (node.kind === 'primitive') node.materialId = materials.get(node.materialId)!;
      if (node.kind === 'asset-instance') node.assetId = assets.get(node.assetId)!;
      if (node.kind === 'asset-node') node.instanceId = nodes.get(node.instanceId)!;
      return [nodes.get(id)!, node];
    }));
    document.scene.materials = Object.fromEntries(Object.entries(document.scene.materials).map(([id, value]) => [materials.get(id)!, value]));
    document.scene.assets = Object.fromEntries(Object.entries(document.scene.assets).map(([id, value]) => [assets.get(id)!, value]));
    document.scene.retiredNodeIds = [];
    this.unchangedForReplacement(start);
    if (this.state.contextRevision !== start.contextRevision) throw new Error('载入期间宿主状态已变化，请重新载入样例');
    this.replace(document, result.assets);
  }
  undo(): void {this.editable(); const previous = this.undoStack.pop(); if (!previous) return; this.redoStack.push({document: this.state.document, journal: this.journal}); this.journal = previous.journal; this.changed(previous.document);}
  redo(): void {this.editable(); const next = this.redoStack.pop(); if (!next) return; this.undoStack.push({document: this.state.document, journal: this.journal}); this.journal = next.journal; this.changed(next.document);}
  async importFile(file: File, sceneIndex?: number, options: {migrateLegacy?: boolean; migrateSketch?: boolean; migrateRevolve?: boolean; migrateConstraint?: boolean; migrateBoolean?: boolean; migrateComponent?: boolean; migrateAssembly?: boolean; migrateMechanism?: boolean; migrateSpace?: boolean} = {}): Promise<void> {
    this.editable(); const start = this.state;
    if (file.size > SCENE_LIMITS.downloadBytes) throw new Error('文件超过 16 MiB 上限');
    const bytes = new Uint8Array(await file.arrayBuffer()); this.unchangedForReplacement(start);
    if (/\.zip$/i.test(file.name)) {
      if (Object.keys(this.state.document.scene.nodes).length || this.state.document.version !== 1 && Object.keys(this.state.document.scene.parameters).length || 'sketches' in this.state.document.scene && Object.keys(this.state.document.scene.sketches).length || 'components' in this.state.document.scene && Object.keys(this.state.document.scene.components).length) throw new Error('原生项目包请导入到空白 Scene 文档，已有内容不会被覆盖');
      const result = await importNative(bytes); this.unchangedForReplacement(start);
      const migrate = options.migrateSpace ? migrateToSpace : options.migrateMechanism ? migrateToMechanism : options.migrateAssembly ? migrateToAssembly
        : options.migrateComponent ? migrateToComponent : options.migrateBoolean ? migrateToBoolean : options.migrateConstraint ? migrateToConstraint
        : options.migrateRevolve ? migrateToRevolve : options.migrateSketch ? migrateToSketch : options.migrateLegacy ? migrateLegacyToPrototype : undefined;
      this.replace(migrate ? migrate(result.document) : result.document, result.assets); return;
    }
    if (Object.values(options).some(Boolean)) throw new Error('旧 Scene 副本迁移仅接受原生 ZIP');
    const result = await createAssetImport(bytes, file.name, {...(sceneIndex === undefined ? {} : {sceneIndex})}); this.unchangedForReplacement(start);
    const hash = result.operation.asset.sha256;
    encodeDraft(applyOperations(this.state.document, [result.operation]).document, new Map([...this.pending, [hash, bytes]]));
    this.apply([result.operation]); this.pending.set(hash, bytes.slice()); this.bytes.set(hash, bytes.slice()); this.select([result.instanceId]); this.scheduleBackup();
  }
  get canRecoverAsset(): boolean {
    return !this.writeBlocked && Object.values(this.state.document.scene.assets).some(asset => {
      const cached = this.bytes.get(asset.sha256);
      return cached === null || (cached === undefined && !asset.blob);
    });
  }
  async recoverAsset(file: File): Promise<void> {
    this.editable(); const start = this.state;
    if (file.size > SCENE_LIMITS.glbBytes) throw new Error('模型超过 8 MiB 导入上限');
    const bytes = new Uint8Array(await file.arrayBuffer()), hash = await digest(bytes);
    const matching = Object.values(start.document.scene.assets).filter(value => value.sha256 === hash);
    if (!matching.length) throw new Error('文件哈希与当前场景缺失资产不匹配');
    for (const asset of matching) await verifyAssetBytes(asset, bytes);
    this.unchangedForReplacement(start); this.bytes.set(hash, bytes.slice()); this.pending.set(hash, bytes.slice());
    this.update({revision: this.state.revision + 1, error: null, status: '已恢复模型文件，请保存'}); this.scheduleBackup();
  }
  async readAsset(hash: string): Promise<Uint8Array> {
    this.live(); const matching = Object.values(this.state.document.scene.assets).filter(value => value.sha256 === hash), asset = matching[0];
    if (!asset) throw new Error('场景没有引用此模型');
    let bytes = this.bytes.get(hash);
    if (!bytes) {
      if (!asset.blob) throw new Error('未提交模型的本地字节缺失，请重新选择原文件并核对 SHA-256');
      try {
        bytes = Uint8Array.from(await this.host.resolveResource({...asset.blob}));
        if (bytes.length !== asset.byteLength || await digest(bytes) !== hash) throw new Error('模型大小或哈希校验失败');
      } catch (error) {
        if (!this.disposed && !this.bytes.has(hash)) this.bytes.set(hash, null);
        throw error;
      }
    }
    for (const candidate of matching) {
      const identity = JSON.stringify([hash, candidate.byteLength, candidate.contentType, candidate.metadata]);
      if (!this.verifiedAssets.has(identity)) {await verifyAssetBytes(candidate, bytes); this.live(); this.verifiedAssets.add(identity);}
    }
    this.live(); const recovered = this.bytes.get(hash) === null; this.bytes.set(hash, bytes.slice());
    if (recovered && this.state.error) this.update({});
    return bytes.slice();
  }
  async save(): Promise<void> {
    this.editable(); if (this.pendingInput) throw new Error('请先完成输入或变换操作，再保存');
    if (!this.state.dirty) return;
    if (this.state.remote) throw new Error('存在外部版本，请先处理版本冲突');
    this.update({saving: true, status: '保存中…', error: null});
    const captured = cloneDocument(this.state.document), baseRevisionId = this.state.baseRevisionId, editSequence = this.state.revision;
    let committedRevision: string | null = null;
    try {
      await this.backup();
      const uploaded = new Map<string, SceneResourceRef>();
      for (const asset of Object.values(captured.scene.assets)) {
        const already = uploaded.get(asset.sha256); if (already) {asset.blob = {...already}; continue;}
        if (asset.blob) continue;
        const bytes = this.pending.get(asset.sha256) ?? this.bytes.get(asset.sha256); if (!bytes) throw new Error('未提交模型字节缺失，无法保存');
        await verifyAssetBytes(asset, bytes); this.live();
        const reference = {...await this.host.stageResource({asset: structuredClone(asset), bytes: bytes.slice(), sha256: asset.sha256})};
        if (reference.kind !== 'canvas-resource' || reference.hash !== `sha256:${asset.sha256}` || reference.sizeBytes !== asset.byteLength || reference.mediaType !== asset.contentType) throw new Error('宿主返回的资产与上传内容不一致');
        asset.blob = reference; uploaded.set(asset.sha256, reference);
      }
      this.live(); snapshotToValue(captured);
      const committed = await this.host.saveContent(captured, {baseRevisionId, editSequence, placementId: this.context.placementId}); this.live();
      if (typeof committed.revisionId !== 'string' || !committed.revisionId) throw new Error('宿主返回了无效版本标识');
      committedRevision = committed.revisionId; this.saved = cloneDocument(captured); this.journal = [];
      const promoteReferences = (document: SceneDocument): SceneDocument => {
        if (!uploaded.size) return document;
        let next: SceneDocument | undefined;
        for (const [id, asset] of Object.entries(document.scene.assets)) {
          const ref = uploaded.get(asset.sha256);
          if (ref && asset.blob?.hash !== ref.hash) {
            // History snapshots are immutable. Copy only entries that actually
            // acquire a committed CAS reference, retaining all other snapshots.
            next ??= cloneDocument(document);
            next.scene.assets[id]!.blob = {...ref};
          }
        }
        return next ?? document;
      };
      this.undoStack = this.undoStack.map(entry => ({document: promoteReferences(entry.document), journal: []}));
      this.redoStack = this.redoStack.map(entry => ({document: promoteReferences(entry.document), journal: []}));
      for (const asset of Object.values(captured.scene.assets)) this.pending.delete(asset.sha256);
      // The host may deliver an acknowledgement while the CAS request is awaited.
      const observedRemote = this.getSnapshot().remote;
      const remote = observedRemote?.context.revisionId === committed.revisionId ? null : observedRemote;
      this.context = {...this.context, revisionId: committed.revisionId};
      this.update({document: captured, revision: this.state.revision + 1, baseRevisionId: committed.revisionId, dirty: false, status: '已保存', error: null, draft: null, draftMessage: null, remote});
      await this.backup();
    } catch (error) {
      this.update({status: committedRevision ? '版本已保存，但本地草稿保存失败' : /conflict|冲突|current pointer|base revision/i.test(String(error)) ? '版本冲突 · 草稿已保留' : '保存失败 · 草稿已保留'});
      this.report(error); throw error;
    } finally {this.update({saving: false});}
  }
  acceptExternal(document: SceneDocument, context: SceneContext): boolean {
    this.live();
    if (context.placementId !== this.context.placementId) throw new Error('不能在同一会话中切换 Placement');
    try {
      document = cloneDocument(validateDocument(document));
    } catch (error) {
      this.update({contextRevision: this.state.contextRevision + 1, readOnly: true, compatibilityError: error instanceof Error ? error.message : String(error)}); throw error;
    }
    this.update({contextRevision: this.state.contextRevision + 1, compatibilityError: null, readOnly: context.readOnly || this.state.thumbnail, title: context.title});
    if (context.revisionId === this.state.baseRevisionId) {this.context = {...context}; return true;}
    if (this.state.dirty || this.state.saving || this.pendingInput || this.state.restoring || this.draftUnread) {this.update({remote: {document, context: {...context}}, status: '发现新版本 · 本地草稿已保留'}); return false;}
    this.adopt(document, context); return true;
  }
  private adopt(document: SceneDocument, context: SceneContext): void {
    this.context = {...context}; this.saved = cloneDocument(document); this.undoStack = []; this.redoStack = []; this.journal = [];
    this.update({document: cloneDocument(document), baseRevisionId: context.revisionId, selected: [], dirty: false, remote: null, undoCount: 0, redoCount: 0, revision: this.state.revision + 1, status: '已载入最新版本', error: null}); this.pruneBytes();
  }
  adoptLatest(): void {this.editable(); const remote = this.state.remote; if (!remote) return; this.adopt(remote.document, remote.context); this.scheduleBackup();}
  rebase(): void {
    this.editable(); const remote = this.state.remote; if (!remote) return;
    const journal = this.journal, replayFailure = '本地修改无法完整重放；草稿已保留，请先导出草稿后加载最新版本';
    let replayed = cloneDocument(this.saved);
    try {for (const batch of journal) replayed = applyOperations(replayed, batch).document;} catch (cause) {throw new Error(replayFailure, {cause});}
    if (!valuesEqual(replayed, this.state.document)) throw new Error(replayFailure);
    let candidate = cloneDocument(remote.document); for (const batch of journal) candidate = applyOperations(candidate, batch).document;
    // Keep resources retained by the local operation journal through adoption.
    const localBytes = new Map(this.bytes), pending = new Map(this.pending);
    this.adopt(remote.document, remote.context); this.journal = journal; this.bytes = localBytes; this.pending = pending;
    this.undoStack.push({document: remote.document, journal: []}); this.changed(candidate);
  }
  async restoreDraft(): Promise<void> {
    this.live(); const draft = this.state.draft; if (!draft) return;
    if (this.state.saving || this.state.restoring || this.pendingInput) throw new Error('请完成当前输入或保存操作');
    this.update({restoring: true});
    try {
      const bytes = readEnvelope(draft, this.context.placementId), result = await decodeDraft(bytes); this.live();
      if (draft.baseRevisionId !== this.state.baseRevisionId) throw new Error('草稿来自其他版本；请下载原始草稿，不能覆盖当前版本');
      for (const [hash, data] of result.assets) {this.bytes.set(hash, data.slice()); if (Object.values(result.document.scene.assets).some(asset => asset.sha256 === hash && !asset.blob)) this.pending.set(hash, data.slice());}
      this.undoStack = valuesEqual(result.document, this.saved) ? [] : [{document: this.saved, journal: []}]; this.redoStack = []; this.journal = [];
      this.draftUnread = false;
      const missing = result.missingAssets.map(id => result.document.scene.assets[id]!.name).join('、');
      this.update({document: result.document, dirty: !valuesEqual(result.document, this.saved), revision: this.state.revision + 1, undoCount: this.undoStack.length, redoCount: 0, draft: null,
        status: missing ? '草稿对象已恢复 · 模型文件缺失' : '本地草稿已恢复', error: missing ? `模型文件缺失：${missing}。请重新选择原文件并核对 SHA-256。` : null});
    } catch (error) {this.draftUnread = true; this.report(error); throw error;}
    finally {this.update({restoring: false});}
  }
  async downloadOriginalDraft(): Promise<void> {
    const draft = this.state.draft; if (!draft) throw new Error('没有待恢复的原始草稿');
    await this.host.download({filename: 'scene-original-draft.zip', contentType: 'application/zip', bytes: ownBuffer(readEnvelope(draft, this.context.placementId))});
  }
  captureDraft(): SceneEditorDraft {
    this.live(); if (this.draftUnread || this.state.restoring) throw new Error('原始草稿尚未恢复，宿主必须保留原始快照');
    if (this.pendingInput) throw new Error('请先完成输入或变换操作，再捕获草稿');
    return {format: 'canvas-scene-editor-draft/1', placementId: this.context.placementId, baseRevisionId: this.state.baseRevisionId, editSequence: this.state.revision,
      bytesBase64: bytesBase64(encodeDraft(this.state.document, this.pending))};
  }
  private scheduleBackup(): void {if (this.backupTimer) clearTimeout(this.backupTimer); this.backupTimer = setTimeout(() => {
    if (this.disposed) return;
    // A field or transform gesture has not committed to the document yet.
    if (this.pendingInput) {this.scheduleBackup(); return;}
    void this.backup().catch(error => this.report(error));
  }, 450);}
  async backup(): Promise<void> {
    this.live(); if (this.state.readOnly) return;
    if (this.backupTimer) clearTimeout(this.backupTimer); this.backupTimer = undefined;
    const draft = this.captureDraft(), document = cloneDocument(this.state.document), dirty = this.state.dirty;
    const complete = Object.values(document.scene.assets).every(asset => asset.blob !== null);
    const write = this.backupQueue.then(() => this.host.saveDraft(complete ? document : null, {draft, dirty, resourceState: complete ? 'complete' : 'local-only',
      placementId: this.context.placementId, baseRevisionId: draft.baseRevisionId, editSequence: draft.editSequence}));
    this.backupQueue = write.catch(() => {});
    try {await write; if (this.state.revision === draft.editSequence) this.update({draftMessage: dirty ? '草稿已备份到此浏览器' : null});}
    catch (error) {this.update({draftMessage: `草稿保存失败：${error instanceof Error ? error.message : String(error)}`}); throw error;}
  }
  dispose(): void {if (this.backupTimer) clearTimeout(this.backupTimer); this.disposed = true; this.listeners.clear(); this.bytes.clear(); this.pending.clear(); this.verifiedAssets.clear();}
}
export {createEmptyDocument};
