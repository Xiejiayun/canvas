import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Model3DElement, PosterElement } from "@societas/board-schema";
import {
  admitNativeArtifactResources, collectArtifactResourceRefs, parseArtifactPlacementMutation, validatePosterResourceOriginSources,
  type ArtifactLibraryItem, type ArtifactLibraryPage, type ArtifactLibraryPageRequest,
  type ArtifactLibraryRevisionPage, type ArtifactLibraryRevisionRead, type ArtifactLibraryRevisionSummary,
  type ArtifactPlacementMutation, type ArtifactPlacementMutationResult, type ArtifactResourceBinding,
  type EditableArtifactDocument, type EditableArtifactRecord, type EditableArtifactRevisionRecord,
  type NativeArtifactDocument, type NewPlacement,
} from "@societas/editable-artifact-contracts";
import type { PosterContentAdmission } from "@societas/poster-core";
import type { LocalResourceBinding } from "../shared/artifact-storage.js";
import type { WorkspaceSnapshotRecord } from "./local-session-store.js";
import { LocalArtifactResources } from "./local-artifact-resources.js";

type Placement = PosterElement | Model3DElement;
interface Session { project_id: string; account_id: string | null; snapshot_json: string }
interface Board { board_id: string; board_revision: number }
interface PlacementRow { placement_id: string; element_json: string; removed: number }
interface Receipt { request_hash: string; result_json: string }

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}
const hash = (value: unknown) => createHash("sha256").update(canonical(value)).digest("hex");
const object = (value: unknown): Record<string, unknown> | undefined => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
function id(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 240 || [...value].some(character => character.charCodeAt(0) < 32)) throw new Error("Invalid local artifact identity.");
  return value;
}
function native(document: EditableArtifactDocument): NativeArtifactDocument {
  if (document.kind !== "poster" && document.kind !== "scene") throw new Error("Desktop artifact mutations currently require a Poster or Scene document.");
  return document;
}

/** All authoritative native state shares the session DB. Admission runs before the transaction;
 * identities, CAS, resource authorization and exact bytes are checked again under its write lock.
 * Snapshot-only synchronization cannot deliver this protocol until immutable bytes are transported.
 */
export class LocalNativeArtifacts {
  constructor(
    private readonly database: DatabaseSync,
    private readonly resources: LocalArtifactResources,
    private readonly writeSnapshot: (sessionId: string, snapshot: WorkspaceSnapshotRecord) => void,
    private readonly posterAdmission: PosterContentAdmission = {},
  ) {}

  static migrate(database: DatabaseSync): void {
    database.exec(`
      CREATE TABLE desktop_native_artifact (
        project_id TEXT NOT NULL, artifact_id TEXT NOT NULL, record_json TEXT NOT NULL,
        PRIMARY KEY(project_id, artifact_id)
      );
      CREATE TABLE desktop_native_revision (
        project_id TEXT NOT NULL, artifact_id TEXT NOT NULL, revision_id TEXT NOT NULL,
        revision_number INTEGER NOT NULL, record_json TEXT NOT NULL,
        PRIMARY KEY(project_id, artifact_id, revision_id), UNIQUE(project_id, artifact_id, revision_number),
        FOREIGN KEY(project_id, artifact_id) REFERENCES desktop_native_artifact(project_id, artifact_id)
      );
      CREATE TABLE desktop_native_board (
        session_id TEXT PRIMARY KEY, board_id TEXT NOT NULL, board_revision INTEGER NOT NULL,
        FOREIGN KEY(session_id) REFERENCES desktop_session(session_id)
      );
      CREATE TABLE desktop_native_placement (
        session_id TEXT NOT NULL, placement_id TEXT NOT NULL, element_json TEXT NOT NULL,
        removed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(session_id, placement_id),
        FOREIGN KEY(session_id) REFERENCES desktop_session(session_id)
      );
      CREATE TABLE desktop_native_mutation (
        session_id TEXT NOT NULL, mutation_id TEXT NOT NULL, request_hash TEXT NOT NULL,
        result_json TEXT NOT NULL, PRIMARY KEY(session_id, mutation_id),
        FOREIGN KEY(session_id) REFERENCES desktop_session(session_id)
      );
    `);
  }

  #session(sessionId: string): Session {
    const row = this.database.prepare("SELECT project_id, account_id, snapshot_json FROM desktop_session WHERE session_id = ? AND archived_at IS NULL").get(id(sessionId)) as Session | undefined;
    if (!row) throw new Error("Local workspace was not found or has been archived.");
    return row;
  }
  #artifact(projectId: string, artifactId: string): EditableArtifactRecord | undefined {
    const row = this.database.prepare("SELECT record_json FROM desktop_native_artifact WHERE project_id = ? AND artifact_id = ?").get(projectId, id(artifactId)) as { record_json: string } | undefined;
    return row ? JSON.parse(row.record_json) as EditableArtifactRecord : undefined;
  }
  #revision(projectId: string, artifactId: string, revisionId: string): EditableArtifactRevisionRecord {
    const row = this.database.prepare("SELECT record_json FROM desktop_native_revision WHERE project_id = ? AND artifact_id = ? AND revision_id = ?").get(projectId, id(artifactId), id(revisionId)) as { record_json: string } | undefined;
    if (!row) throw new Error("Revision was not found in this project and artifact.");
    return JSON.parse(row.record_json) as EditableArtifactRevisionRecord;
  }
  #receipt(sessionId: string, mutationId: string, requestHash: string): ArtifactPlacementMutationResult | undefined {
    const row = this.database.prepare("SELECT request_hash, result_json FROM desktop_native_mutation WHERE session_id = ? AND mutation_id = ?").get(sessionId, mutationId) as Receipt | undefined;
    if (!row) return undefined;
    if (row.request_hash !== requestHash) throw new Error("Mutation id was already used for a different request.");
    return { ...JSON.parse(row.result_json) as ArtifactPlacementMutationResult, replayed: true };
  }
  #bindings(document: EditableArtifactDocument, bindings: ArtifactResourceBinding[]): LocalResourceBinding[] {
    return collectArtifactResourceRefs(document).map(resource => {
      const binding = bindings.find(value => value.hash === resource.hash);
      if (!binding || binding.source.kind === "draft") throw new Error("Local revision resources require an upload or immutable revision binding.");
      return { resource, source: binding.source };
    });
  }
  #inherited(revision: EditableArtifactRevisionRecord): ArtifactResourceBinding[] {
    return collectArtifactResourceRefs(revision.document).map(resource => ({ hash: resource.hash, source: { kind: "revision", artifactId: revision.artifactId, revisionId: revision.revisionId } }));
  }
  #persist(sessionId: string, artifact: EditableArtifactRecord, revision: EditableArtifactRevisionRecord, bindings: ArtifactResourceBinding[]): void {
    this.database.prepare(`INSERT INTO desktop_native_artifact VALUES (?, ?, ?)
      ON CONFLICT(project_id, artifact_id) DO UPDATE SET record_json = excluded.record_json`).run(artifact.projectId, artifact.artifactId, JSON.stringify(artifact));
    // INSERT-only revision records: even an accidental identity collision cannot rewrite history.
    this.database.prepare("INSERT INTO desktop_native_revision VALUES (?, ?, ?, ?, ?)").run(revision.projectId, revision.artifactId, revision.revisionId, revision.revisionNumber, JSON.stringify(revision));
    this.resources.attachRevisionManifest(sessionId, artifact.artifactId, revision.revisionId, collectArtifactResourceRefs(revision.document), this.#bindings(revision.document, bindings));
  }

  async mutate(input: { sessionId: string; mutation: ArtifactPlacementMutation }, transaction?: { beforeWrite(): void; afterWrite(): void }): Promise<ArtifactPlacementMutationResult> {
    const sessionId = id(input.sessionId), mutation = parseArtifactPlacementMutation(input.mutation), initial = this.#session(sessionId);
    const semantic = Object.fromEntries(Object.entries(mutation).filter(([key]) => key !== "clientTimestamp"));
    const requestHash = hash({ projectId: initial.project_id, mutation: semantic });
    const replay = this.#receipt(sessionId, mutation.mutationId, requestHash);
    if (replay && transaction === undefined) return replay;
    const artifactId = "target" in mutation ? mutation.target.artifactId : mutation.operation === "create" ? mutation.document.prototypeId : mutation.source.artifactId;
    let admissionDocument: NativeArtifactDocument | undefined;
    let admissionBindings: ArtifactResourceBinding[] = [];
    if (mutation.operation === "create" || mutation.operation === "save") {
      admissionDocument = native(mutation.document); admissionBindings = mutation.resources;
    } else if (mutation.operation !== "update" && mutation.operation !== "remove") {
      const revisionId = mutation.operation === "restore" ? mutation.sourceRevisionId : mutation.operation === "pin" ? mutation.revisionId : mutation.source.revisionId;
      const source = this.#revision(initial.project_id, artifactId, revisionId);
      admissionDocument = native(source.document); admissionBindings = this.#inherited(source);
    }
    if (admissionDocument && replay === undefined) {
      if (admissionDocument.kind === "poster") await validatePosterResourceOriginSources(admissionDocument, async source => this.#revision(initial.project_id, source.artifactId, source.revisionId));
      const bindings = this.#bindings(admissionDocument, admissionBindings);
      await admitNativeArtifactResources(admissionDocument, async resource => {
        const binding = bindings.find(value => value.resource.hash === resource.hash);
        if (!binding) throw new Error("Resource binding is missing.");
        return this.resources.readResource({ sessionId, resource, source: binding.source });
      }, this.posterAdmission);
    }
    // No SQLite transaction spans await. A different window may have saved/archived during admission.
    this.database.exec("BEGIN IMMEDIATE");
    try {
      transaction?.beforeWrite();
      const current = this.#session(sessionId);
      if (current.project_id !== initial.project_id || current.account_id !== initial.account_id) throw new Error("Local workspace identity changed during resource admission.");
      const accepted = this.#receipt(sessionId, mutation.mutationId, requestHash);
      if (accepted) { transaction?.afterWrite(); this.database.exec("COMMIT"); return accepted; }
      if (admissionDocument) for (const binding of this.#bindings(admissionDocument, admissionBindings)) {
        this.resources.readResource({ sessionId, ...binding });
      }
      const snapshot = JSON.parse(current.snapshot_json) as WorkspaceSnapshotRecord;
      let board = this.database.prepare("SELECT board_id, board_revision FROM desktop_native_board WHERE session_id = ?").get(sessionId) as Board | undefined;
      if (!board) {
        board = { board_id: typeof snapshot["boardId"] === "string" ? id(snapshot["boardId"]) : sessionId, board_revision: Number.isSafeInteger(snapshot["boardRevision"]) && Number(snapshot["boardRevision"]) >= 0 ? Number(snapshot["boardRevision"]) : 0 };
        this.database.prepare("INSERT INTO desktop_native_board VALUES (?, ?, ?)").run(sessionId, board.board_id, board.board_revision);
      }
      let artifact = this.#artifact(current.project_id, artifactId);
      if (mutation.operation === "create") { if (artifact) throw new Error("Artifact identity is already used."); }
      else if (!artifact || artifact.deletedAt || artifact.kind !== "poster" && artifact.kind !== "scene") throw new Error("Native artifact was not found in this project.");
      let target: Placement | undefined;
      if ("target" in mutation) {
        const row = this.database.prepare("SELECT element_json, removed FROM desktop_native_placement WHERE session_id = ? AND placement_id = ?").get(sessionId, mutation.target.placementId) as PlacementRow | undefined;
        target = row && !row.removed ? JSON.parse(row.element_json) as Placement : undefined;
        if (!target || target.artifactId !== artifactId || target.artifactRevisionId !== mutation.target.revisionId || target.elementRevision !== mutation.target.elementRevision) throw new Error("Placement identity, pin or revision changed; reload before writing.");
      }
      const actorId = current.account_id ?? "desktop:local", now = new Date().toISOString();
      let changed = false, revision: EditableArtifactRevisionRecord | undefined, forkedFrom: { artifactId: string; revisionId: string } | undefined;
      const persistPlacement = (element: Placement) => {
        this.database.prepare(`INSERT INTO desktop_native_placement VALUES (?, ?, ?, 0)
          ON CONFLICT(session_id, placement_id) DO UPDATE SET element_json = excluded.element_json`).run(sessionId, element.id, JSON.stringify(element));
        changed = true;
      };
      const place = (placement: NewPlacement, content: EditableArtifactRecord, version: EditableArtifactRevisionRecord) => {
        if (this.database.prepare("SELECT 1 FROM desktop_native_placement WHERE session_id = ? AND placement_id = ?").get(sessionId, placement.placementId)
          || snapshot.prototypes.some(value => object(value)?.["id"] === placement.placementId)
          || snapshot.frames?.some(value => object(value)?.["id"] === placement.placementId)) throw new Error("Placement identity is already used or reserved by a removed placement.");
        if (placement.parentId && !snapshot.frames?.some(value => object(value)?.["id"] === placement.parentId)) throw new Error("Placement parent frame was not found.");
        persistPlacement({ id: placement.placementId, type: content.kind === "poster" ? "poster" : "model3d", schemaVersion: 1, elementRevision: 1,
          artifactId: content.artifactId, artifactRevisionId: version.revisionId, ...(placement.parentId ? { parentId: placement.parentId } : {}),
          width: placement.width, height: placement.height, transform: { x: placement.x, y: placement.y, scaleX: 1, scaleY: 1, rotation: 0 },
          opacity: 1, visible: true, locked: false, createdBy: actorId, updatedBy: actorId });
      };
      const pin = (revisionId: string) => {
        if (target!.artifactRevisionId !== revisionId) {
          target = { ...target!, artifactRevisionId: revisionId, elementRevision: target!.elementRevision + 1, updatedBy: actorId };
          persistPlacement(target);
        }
      };
      if (mutation.operation === "create") {
        const document = { ...native(mutation.document), createdAt: now, updatedAt: now };
        revision = { revisionId: randomUUID(), artifactId, projectId: current.project_id, revisionNumber: 1, status: "kept", document, contentHash: hash(document), createdBy: actorId, createdAt: now };
        artifact = { artifactId, projectId: current.project_id, kind: document.kind, currentRevisionId: revision.revisionId, createdBy: actorId, createdAt: now };
        this.#persist(sessionId, artifact, revision, mutation.resources);
        place(mutation.placement, artifact, revision);
      } else if (mutation.operation === "save" || mutation.operation === "restore") {
        if (artifact!.currentRevisionId !== mutation.expectedHeadRevisionId) throw new Error("Artifact head changed; reload before writing.");
        const head = this.#revision(current.project_id, artifactId, artifact!.currentRevisionId);
        if (mutation.operation === "save" && target!.artifactRevisionId !== head.revisionId) throw new Error("Fork a historical pin before editing its content.");
        if (mutation.operation === "save" && (mutation.document.prototypeId !== artifactId || mutation.document.kind !== artifact!.kind)) throw new Error("Saving cannot change artifact identity or kind.");
        const source = mutation.operation === "restore" ? this.#revision(current.project_id, artifactId, mutation.sourceRevisionId) : head;
        const comparison = mutation.operation === "save" ? { ...mutation.document, createdAt: head.document.createdAt, updatedAt: head.document.updatedAt } : source.document;
        const sameContent = mutation.operation === "restore" ? source.revisionId === head.revisionId : canonical(comparison) === canonical(head.document);
        if (sameContent) {
          revision = head;
          if (mutation.operation === "save") this.resources.attachRevisionManifest(sessionId, artifactId, head.revisionId, collectArtifactResourceRefs(head.document), this.#bindings(head.document, mutation.resources));
          pin(head.revisionId);
        } else {
          const document = mutation.operation === "restore" ? structuredClone(source.document) : { ...mutation.document, createdAt: head.document.createdAt, updatedAt: now };
          revision = { revisionId: randomUUID(), artifactId, projectId: current.project_id, revisionNumber: head.revisionNumber + 1, parentRevisionId: head.revisionId,
            ...(mutation.operation === "restore" ? { restoredFromRevisionId: source.revisionId } : {}), status: "kept", document,
            contentHash: mutation.operation === "restore" ? source.contentHash : hash(document), createdBy: actorId, createdAt: now };
          artifact = { ...artifact!, currentRevisionId: revision.revisionId };
          this.#persist(sessionId, artifact, revision, mutation.operation === "restore" ? this.#inherited(source) : mutation.resources);
          pin(revision.revisionId);
          if (mutation.operation === "save" && mutation.keepPreviousPlacement) place(mutation.keepPreviousPlacement, artifact, head);
        }
      } else if (mutation.operation === "pin") {
        revision = this.#revision(current.project_id, artifactId, mutation.revisionId); pin(revision.revisionId);
      } else if (mutation.operation === "remove") {
        this.database.prepare("UPDATE desktop_native_placement SET removed = 1 WHERE session_id = ? AND placement_id = ?").run(sessionId, target!.id); changed = true;
      } else if (mutation.operation === "update") {
        const { x, y, ...fields } = mutation.patch;
        const next = { ...target!, ...fields, transform: { ...target!.transform, ...(x === undefined ? {} : { x }), ...(y === undefined ? {} : { y }) } };
        if (canonical(next) !== canonical(target)) { target = { ...next, elementRevision: target!.elementRevision + 1, updatedBy: actorId }; persistPlacement(target); }
      } else {
        revision = this.#revision(current.project_id, artifactId, mutation.source.revisionId);
        if (mutation.operation === "fork") {
          forkedFrom = mutation.source;
          const bindings = this.#inherited(revision), forkId = randomUUID(), revisionId = randomUUID();
          const document = { ...revision.document, prototypeId: forkId, name: mutation.name ?? revision.document.name, createdAt: now, updatedAt: now };
          artifact = { artifactId: forkId, projectId: current.project_id, kind: document.kind, currentRevisionId: revisionId, createdBy: actorId, createdAt: now };
          revision = { revisionId, artifactId: forkId, projectId: current.project_id, revisionNumber: 1, status: "kept", document, contentHash: hash(document), createdBy: actorId, createdAt: now };
          this.#persist(sessionId, artifact, revision, bindings);
        }
        place(mutation.placement, artifact!, revision);
      }
      if (changed) {
        board.board_revision++;
        this.database.prepare("UPDATE desktop_native_board SET board_revision = ? WHERE session_id = ?").run(board.board_revision, sessionId);
        this.writeSnapshot(sessionId, this.projectSnapshot(sessionId, snapshot));
      }
      const placementId = "target" in mutation ? mutation.target.placementId : mutation.placement.placementId;
      const row = this.database.prepare("SELECT element_json, removed FROM desktop_native_placement WHERE session_id = ? AND placement_id = ?").get(sessionId, placementId) as PlacementRow | undefined;
      const result: ArtifactPlacementMutationResult = { schemaVersion: 1, mutationId: mutation.mutationId, operation: mutation.operation, replayed: false, changed,
        transactionId: changed ? randomUUID() : null, boardRevision: board.board_revision, placement: row && !row.removed ? JSON.parse(row.element_json) as Placement : null,
        ...(artifact ? { artifact } : {}), ...(revision ? { revision } : {}), ...(forkedFrom ? { forkedFrom } : {}) };
      this.database.prepare("INSERT INTO desktop_native_mutation VALUES (?, ?, ?, ?)").run(sessionId, mutation.mutationId, requestHash, JSON.stringify(result));
      transaction?.afterWrite();
      this.database.exec("COMMIT"); return result;
    } catch (error) { this.database.exec("ROLLBACK"); throw error; }
  }

  /** Ordinary autosave may write conversations and legacy artifacts, but native pins and tombstones
   * only come from the mutation table. Missing native placements are restored into stale snapshots.
   */
  projectSnapshot(sessionId: string, snapshot: WorkspaceSnapshotRecord): WorkspaceSnapshotRecord {
    const board = this.database.prepare("SELECT board_id, board_revision FROM desktop_native_board WHERE session_id = ?").get(sessionId) as Board | undefined;
    const rows = this.database.prepare("SELECT placement_id, element_json, removed FROM desktop_native_placement WHERE session_id = ? ORDER BY rowid").all(sessionId) as unknown as PlacementRow[];
    const registered = new Map(rows.map(row => [row.placement_id, row]));
    const old = this.database.prepare("SELECT snapshot_json FROM desktop_session WHERE session_id = ?").get(sessionId) as { snapshot_json: string } | undefined;
    const prior = old ? (JSON.parse(old.snapshot_json) as WorkspaceSnapshotRecord).prototypes : [];
    const projected = new Map<string, unknown>();
    for (const row of rows) {
      if (row.removed) continue;
      const element = JSON.parse(row.element_json) as Placement, artifact = this.#artifact(snapshot.projectId, element.artifactId);
      if (element.parentId && !snapshot.frames?.some(value => object(value)?.["id"] === element.parentId)) {
        throw new Error("请先移除画框内的原生作品实例，再删除画框。");
      }
      if (!artifact) throw new Error("Native placement artifact is missing.");
      const revision = this.#revision(snapshot.projectId, element.artifactId, element.artifactRevisionId);
      projected.set(row.placement_id, { id: element.id, kind: artifact.kind, artifactId: artifact.artifactId, boardElementId: element.id,
        artifactRevisionId: revision.revisionId, artifactHeadRevisionId: artifact.currentRevisionId, elementRevision: element.elementRevision,
        artifactCreatedAt: revision.document.createdAt, artifactUpdatedAt: revision.document.updatedAt, title: revision.document.name,
        status: revision.status, x: element.transform.x, y: element.transform.y, width: element.width, height: element.height,
        version: revision.revisionNumber, locked: element.locked, ...(element.parentId ? { frameId: element.parentId } : {}),
        ...(element.bookmarked === undefined ? {} : { bookmarked: element.bookmarked }), document: revision.document });
    }
    const prototypes: unknown[] = [];
    for (const value of snapshot.prototypes) {
      const entry = object(value), placementId = entry?.["id"];
      if (typeof placementId === "string" && registered.has(placementId)) {
        if (projected.has(placementId)) { prototypes.push(projected.get(placementId)); projected.delete(placementId); }
      } else {
        if ((entry?.["kind"] === "poster" || entry?.["kind"] === "scene") && !prior.some(previous => canonical(previous) === canonical(value))) throw new Error("Native documents must be committed through the artifact mutation boundary.");
        prototypes.push(value);
      }
    }
    prototypes.push(...projected.values());
    return { ...snapshot, prototypes, ...(board ? { boardId: board.board_id, boardRevision: board.board_revision } : {}) };
  }

  hasNativeState(sessionId: string): boolean {
    return !!this.database.prepare("SELECT 1 FROM desktop_native_board WHERE session_id = ?").get(sessionId);
  }

  #page(page: ArtifactLibraryPageRequest): { offset: number; limit: number } {
    if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > 100 || page.cursor !== undefined && !/^\d{1,9}$/u.test(page.cursor)) throw new Error("Invalid artifact library page.");
    return { offset: Number(page.cursor ?? 0), limit: page.limit };
  }
  #item(projectId: string, artifact: EditableArtifactRecord): ArtifactLibraryItem {
    const revision = this.#revision(projectId, artifact.artifactId, artifact.currentRevisionId);
    const placements: ArtifactLibraryItem["placements"] = [];
    const rows = this.database.prepare(`SELECT placement.placement_id, placement.element_json, board.board_id FROM desktop_native_placement AS placement
      JOIN desktop_session AS session ON placement.session_id = session.session_id JOIN desktop_native_board AS board ON board.session_id = session.session_id
      WHERE session.project_id = ? AND session.archived_at IS NULL AND placement.removed = 0`).all(projectId) as unknown as Array<{ placement_id: string; element_json: string; board_id: string }>;
    for (const row of rows) { const element = JSON.parse(row.element_json) as Placement; if (element.artifactId === artifact.artifactId) placements.push({ boardId: row.board_id, placementId: row.placement_id, revisionId: element.artifactRevisionId }); }
    return { artifactId: artifact.artifactId, kind: artifact.kind, name: revision.document.name, headRevisionId: revision.revisionId, revisionNumber: revision.revisionNumber,
      createdAt: artifact.createdAt, updatedAt: revision.createdAt, documentSupport: "editable", capabilities: { read: true, place: true, fork: true, pin: true }, placements };
  }
  list(input: ArtifactLibraryPageRequest & { sessionId: string }): ArtifactLibraryPage {
    const projectId = this.#session(input.sessionId).project_id, page = this.#page(input);
    const rows = this.database.prepare("SELECT record_json FROM desktop_native_artifact WHERE project_id = ? ORDER BY artifact_id LIMIT ? OFFSET ?").all(projectId, page.limit + 1, page.offset) as unknown as Array<{ record_json: string }>;
    return { schemaVersion: 1, items: rows.slice(0, page.limit).map(row => this.#item(projectId, JSON.parse(row.record_json) as EditableArtifactRecord)), ...(rows.length > page.limit ? { nextCursor: String(page.offset + page.limit) } : {}) };
  }
  #revisionSummary(revision: EditableArtifactRevisionRecord): ArtifactLibraryRevisionSummary {
    return { revisionId: revision.revisionId, revisionNumber: revision.revisionNumber, status: revision.status, createdAt: revision.createdAt,
      ...(revision.parentRevisionId ? { parentRevisionId: revision.parentRevisionId } : {}), ...(revision.restoredFromRevisionId ? { restoredFromRevisionId: revision.restoredFromRevisionId } : {}),
      documentSupport: "editable", capabilities: { read: true, place: true, fork: true, pin: true } };
  }
  listRevisions(input: ArtifactLibraryPageRequest & { sessionId: string; artifactId: string }): ArtifactLibraryRevisionPage {
    const projectId = this.#session(input.sessionId).project_id, artifactId = id(input.artifactId), page = this.#page(input);
    if (!this.#artifact(projectId, artifactId)) throw new Error("Artifact was not found in this project.");
    const rows = this.database.prepare("SELECT record_json FROM desktop_native_revision WHERE project_id = ? AND artifact_id = ? ORDER BY revision_number DESC LIMIT ? OFFSET ?").all(projectId, artifactId, page.limit + 1, page.offset) as unknown as Array<{ record_json: string }>;
    return { schemaVersion: 1, artifactId, items: rows.slice(0, page.limit).map(row => this.#revisionSummary(JSON.parse(row.record_json) as EditableArtifactRevisionRecord)), ...(rows.length > page.limit ? { nextCursor: String(page.offset + page.limit) } : {}) };
  }
  getRevision(input: { sessionId: string; artifactId: string; revisionId: string }): ArtifactLibraryRevisionRead {
    const projectId = this.#session(input.sessionId).project_id, artifact = this.#artifact(projectId, input.artifactId);
    if (!artifact) throw new Error("Artifact was not found in this project.");
    const revision = this.#revision(projectId, artifact.artifactId, input.revisionId);
    return { schemaVersion: 1, artifact: this.#item(projectId, artifact), revision: { ...revision, ...this.#revisionSummary(revision) } };
  }
}
