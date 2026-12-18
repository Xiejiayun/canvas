import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { DiagramElement, Model3DElement, PosterElement, UIElement } from "@societas/board-schema";
import {
  admitNativeArtifactResources, collectArtifactResourceRefs, parseArtifactPlacementMutation, readArtifactDocument, validateEditableArtifactDocument, validatePosterResourceOriginSources,
  type ArtifactLibraryItem, type ArtifactLibraryPage, type ArtifactLibraryPageRequest,
  type ArtifactLibraryRevisionPage, type ArtifactLibraryRevisionRead, type ArtifactLibraryRevisionSummary,
  type ArtifactPlacementMutation, type ArtifactPlacementMutationResult, type ArtifactResourceBinding,
  type EditableArtifactDocument, type EditableArtifactRecord, type EditableArtifactRevisionRecord,
  type NativeArtifactDocument, type NewPlacement,
} from "@societas/editable-artifact-contracts";
import type { PosterContentAdmission } from "@societas/poster-core";
import { artifactDocument, prototypeFromRevision, type ArtifactDocument } from "../../../product/src/shared/artifact-projection.js";
import { isLegacyPrototype, prototypeSize, type Prototype } from "../../../product/src/client/model.js";
import type { LocalResourceBinding } from "../shared/artifact-storage.js";
import { localSnapshotEquals } from "../shared/local-snapshot-merge.js";
import type { WorkspaceSnapshotRecord } from "./local-session-store.js";
import { LocalArtifactResources } from "./local-artifact-resources.js";

type Placement = PosterElement | Model3DElement;
type LegacyPlacement = UIElement | DiagramElement;
interface Session { project_id: string; account_id: string | null; snapshot_json: string }
interface SessionFullRow extends Session { session_id: string; updated_at: string; created_at: string }
interface Board { board_id: string; board_revision: number }
interface PlacementRow { placement_id: string; element_json: string; removed: number }
interface Receipt { request_hash: string; result_json: string }
interface SynthesizedSessionArtifact {
  artifact: EditableArtifactRecord;
  revision: EditableArtifactRevisionRecord;
}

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
function isNativeDocument(document: EditableArtifactDocument): document is NativeArtifactDocument {
  return document.kind === "poster" || document.kind === "scene";
}
function legacyElementType(kind: EditableArtifactDocument["kind"]): "ui" | "diagram" {
  return kind === "diagram" ? "diagram" : "ui";
}
function canonicalTimestampOr(value: unknown, fallback: string): string {
  if (typeof value === "string" && Number.isFinite(Date.parse(value))) {
    try { return new Date(value).toISOString(); } catch { /* fall through */ }
  }
  return fallback;
}
function extractSessionPrototypeIdentity(
  rawPrototype: Record<string, unknown>,
  fallbackTimestamp: string,
): { artifactId: string; placementId: string; revisionId: string; revisionNumber: number; status: "draft" | "kept"; explicitRevisionId: boolean; document?: Exclude<EditableArtifactDocument, NativeArtifactDocument> } | undefined {
  const placementId = typeof rawPrototype["id"] === "string" && rawPrototype["id"].trim() !== "" && rawPrototype["id"].length <= 240 ? rawPrototype["id"] : undefined;
  if (placementId === undefined) return undefined;
  const rawStatus = rawPrototype["status"];
  if (rawStatus === "generating" || rawStatus === "failed" || rawStatus === "interrupted") return undefined;
  const status: "draft" | "kept" = rawStatus === "kept" ? "kept" : "draft";
  const artifactId = typeof rawPrototype["artifactId"] === "string" && rawPrototype["artifactId"].trim() !== "" && rawPrototype["artifactId"].length <= 240
    ? rawPrototype["artifactId"]
    : placementId;
  const version = typeof rawPrototype["version"] === "number" && Number.isSafeInteger(rawPrototype["version"]) && rawPrototype["version"] >= 1
    ? rawPrototype["version"]
    : 1;
  const explicitRev = typeof rawPrototype["artifactRevisionId"] === "string" && rawPrototype["artifactRevisionId"].trim() !== "" && rawPrototype["artifactRevisionId"].length <= 240
    ? rawPrototype["artifactRevisionId"]
    : undefined;

  let extracted: Exclude<EditableArtifactDocument, NativeArtifactDocument> | undefined;
  if (rawPrototype["document"] !== undefined) {
    try {
      const read = readArtifactDocument(rawPrototype["document"]);
      if (read.status === "supported" && !isNativeDocument(read.document)) extracted = read.document;
    } catch { /* try legacy projection */ }
  }
  if (extracted === undefined) {
    try {
      const normalized = { ...rawPrototype, id: placementId, artifactId } as unknown as Prototype;
      if (!isLegacyPrototype(normalized)) return undefined;
      const projected: unknown = artifactDocument(normalized, fallbackTimestamp);
      validateEditableArtifactDocument(projected);
      if (!isNativeDocument(projected)) extracted = projected;
    } catch {
      return undefined;
    }
  }
  if (extracted === undefined || extracted.prototypeId !== artifactId) return undefined;
  const revisionId = explicitRev ?? `local:${hash(extracted).slice(0, 32)}`;
  return { artifactId, placementId, revisionId, revisionNumber: version, status, explicitRevisionId: explicitRev !== undefined, document: extracted };
}

function extractSessionPrototypeDocument(
  rawPrototype: Record<string, unknown>,
  fallbackTimestamp: string,
): { artifactId: string; placementId: string; revisionId: string; revisionNumber: number; status: "draft" | "kept"; document: Exclude<EditableArtifactDocument, NativeArtifactDocument> } | undefined {
  const result = extractSessionPrototypeIdentity(rawPrototype, fallbackTimestamp);
  return result?.document === undefined ? undefined : { ...result, document: result.document };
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
  #synthesizedSessionArtifacts(projectId: string): Map<string, SynthesizedSessionArtifact> {
    const rows = this.database.prepare(
      "SELECT session_id, project_id, account_id, snapshot_json, updated_at, created_at FROM desktop_session WHERE project_id = ? AND archived_at IS NULL ORDER BY updated_at DESC, session_id ASC",
    ).all(projectId) as unknown as SessionFullRow[];
    const synthesized = new Map<string, SynthesizedSessionArtifact>();
    for (const row of rows) {
      let parsedSnapshot: WorkspaceSnapshotRecord | undefined;
      try { parsedSnapshot = JSON.parse(row.snapshot_json) as WorkspaceSnapshotRecord; } catch { continue; }
      if (!Array.isArray(parsedSnapshot?.prototypes)) continue;
      const fallbackNow = canonicalTimestampOr(row.updated_at, "1970-01-01T00:00:00.000Z");
      const actorId = row.account_id ?? "desktop:local";
      for (const rawItem of parsedSnapshot.prototypes) {
        const entry = object(rawItem);
        if (!entry || entry["kind"] === "poster" || entry["kind"] === "scene" || entry["kind"] === "unsupported") continue;
        const extracted = extractSessionPrototypeDocument(entry, fallbackNow);
        if (!extracted) continue;
        if (this.#artifact(projectId, extracted.artifactId)) continue;
        const existing = synthesized.get(extracted.artifactId);
        if (existing && existing.revision.revisionNumber >= extracted.revisionNumber) continue;
        const createdAt = canonicalTimestampOr(extracted.document.createdAt, canonicalTimestampOr(row.created_at, fallbackNow));
        const updatedAt = canonicalTimestampOr(extracted.document.updatedAt, fallbackNow);
        const document = { ...extracted.document, createdAt, updatedAt };
        const revision: EditableArtifactRevisionRecord = {
          revisionId: extracted.revisionId,
          artifactId: extracted.artifactId,
          projectId,
          revisionNumber: extracted.revisionNumber,
          status: extracted.status,
          document,
          contentHash: hash(document),
          createdBy: actorId,
          createdAt: updatedAt,
        };
        const artifact: EditableArtifactRecord = {
          artifactId: extracted.artifactId,
          projectId,
          kind: document.kind,
          currentRevisionId: revision.revisionId,
          createdBy: actorId,
          createdAt,
        };
        synthesized.set(extracted.artifactId, { artifact, revision });
      }
    }
    return synthesized;
  }
  #resolveArtifactAndRevision(projectId: string, artifactId: string, revisionId?: string): { artifact: EditableArtifactRecord; revision: EditableArtifactRevisionRecord; persisted: boolean } {
    const cleanArtifactId = id(artifactId);
    const stored = this.#artifact(projectId, cleanArtifactId);
    if (stored && !stored.deletedAt) {
      const targetRevisionId = revisionId === undefined ? stored.currentRevisionId : id(revisionId);
      try {
        return { artifact: stored, revision: this.#revision(projectId, cleanArtifactId, targetRevisionId), persisted: true };
      } catch (error) {
        if (stored.kind === "poster" || stored.kind === "scene") throw error;
      }
    } else if (stored?.deletedAt) {
      throw new Error("Artifact was not found in this project.");
    }
    const synthesized = this.#synthesizedSessionArtifacts(projectId).get(cleanArtifactId);
    if (!synthesized) throw new Error("Artifact was not found in this project.");
    if (revisionId !== undefined && id(revisionId) !== synthesized.revision.revisionId) {
      throw new Error("Revision was not found in this project and artifact.");
    }
    if (stored) {
      return { artifact: stored, revision: synthesized.revision, persisted: false };
    }
    return { ...synthesized, persisted: false };
  }
  /** Persist a non-native session prototype into `desktop_native_artifact`/`desktop_native_revision` inside an active transaction when needed (e.g. FK for user reviews or revision history). */
  ensurePersistedRevision(sessionId: string, artifactId: string, revisionId: string): { projectId: string; artifact: EditableArtifactRecord; revision: EditableArtifactRevisionRecord } {
    const current = this.#session(sessionId);
    const resolved = this.#resolveArtifactAndRevision(current.project_id, artifactId, revisionId);
    if (!resolved.persisted) {
      this.#persist(sessionId, resolved.artifact, resolved.revision, []);
    }
    return { projectId: current.project_id, artifact: resolved.artifact, revision: resolved.revision };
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
    const refs = collectArtifactResourceRefs(revision.document);
    if (refs.length > 0 || isNativeDocument(revision.document)) {
      this.resources.attachRevisionManifest(sessionId, artifact.artifactId, revision.revisionId, refs, this.#bindings(revision.document, bindings));
    }
  }

  #mutateLegacy(
    sessionId: string,
    mutation: ArtifactPlacementMutation,
    current: Session,
    requestHash: string,
    transaction?: { beforeWrite(): void; afterWrite(): void },
  ): ArtifactPlacementMutationResult {
    const snapshot = JSON.parse(current.snapshot_json) as WorkspaceSnapshotRecord;
    const nativeBoard = this.database.prepare("SELECT board_id, board_revision FROM desktop_native_board WHERE session_id = ?").get(sessionId) as Board | undefined;
    const boardId = nativeBoard?.board_id ?? (typeof snapshot["boardId"] === "string" ? id(snapshot["boardId"]) : sessionId);
    let boardRevision = nativeBoard?.board_revision ?? (Number.isSafeInteger(snapshot["boardRevision"]) && Number(snapshot["boardRevision"]) >= 0 ? Number(snapshot["boardRevision"]) : 0);
    const actorId = current.account_id ?? "desktop:local", now = new Date().toISOString();
    const artifactId = "target" in mutation ? mutation.target.artifactId : mutation.operation === "create" ? mutation.document.prototypeId : mutation.source.artifactId;
    let artifact: EditableArtifactRecord | undefined;
    let revision: EditableArtifactRevisionRecord | undefined;
    let forkedFrom: { artifactId: string; revisionId: string } | undefined;
    let changed = false;
    let resultPlacement: LegacyPlacement | null = null;

    const toLegacyElement = (entry: Record<string, unknown>, kind: EditableArtifactDocument["kind"]): LegacyPlacement => {
      const sized = prototypeSize(entry as unknown as Prototype);
      const elementRevision = typeof entry["elementRevision"] === "number" && Number.isSafeInteger(entry["elementRevision"]) && entry["elementRevision"] >= 1
        ? entry["elementRevision"]
        : 1;
      return {
        id: String(entry["id"]),
        type: legacyElementType(kind),
        schemaVersion: 1,
        elementRevision,
        artifactId: String(entry["artifactId"] ?? entry["id"]),
        artifactRevisionId: String(entry["artifactRevisionId"]),
        ...(typeof entry["frameId"] === "string" ? { parentId: entry["frameId"] } : {}),
        width: typeof entry["width"] === "number" && Number.isFinite(entry["width"]) ? entry["width"] : sized.width,
        height: typeof entry["height"] === "number" && Number.isFinite(entry["height"]) ? entry["height"] : sized.height,
        transform: {
          x: typeof entry["x"] === "number" && Number.isFinite(entry["x"]) ? entry["x"] : 0,
          y: typeof entry["y"] === "number" && Number.isFinite(entry["y"]) ? entry["y"] : 0,
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        },
        opacity: 1,
        visible: true,
        locked: entry["locked"] === true,
        ...(typeof entry["bookmarked"] === "boolean" ? { bookmarked: entry["bookmarked"] } : {}),
        createdBy: actorId,
        updatedBy: actorId,
      };
    };

    const ensurePlacementUnused = (placementId: string, parentId?: string) => {
      if (
        this.database.prepare("SELECT 1 FROM desktop_native_placement WHERE session_id = ? AND placement_id = ?").get(sessionId, placementId)
        || snapshot.prototypes.some(value => object(value)?.["id"] === placementId)
        || snapshot.frames?.some(value => object(value)?.["id"] === placementId)
      ) throw new Error("Placement identity is already used or reserved by a removed placement.");
      if (parentId && !snapshot.frames?.some(value => object(value)?.["id"] === parentId)) {
        throw new Error("Placement parent frame was not found.");
      }
    };

    const buildProjectedPrototype = (placement: NewPlacement, content: EditableArtifactRecord, version: EditableArtifactRevisionRecord, elementRevision = 1, locked = false, bookmarked?: boolean): Record<string, unknown> => {
      const projected = prototypeFromRevision(
        {
          revisionId: version.revisionId,
          revisionNumber: version.revisionNumber,
          ...(version.restoredFromRevisionId === undefined ? {} : { restoredFromRevisionId: version.restoredFromRevisionId }),
          status: version.status,
          document: version.document as unknown as ArtifactDocument,
        },
        {
          elementId: placement.placementId,
          elementRevision,
          artifactHeadRevisionId: content.currentRevisionId,
          ...(placement.parentId === undefined ? {} : { parentId: placement.parentId }),
          transform: { x: placement.x, y: placement.y },
          width: placement.width,
          height: placement.height,
          locked,
          ...(bookmarked === undefined ? {} : { bookmarked }),
        },
      );
      return projected as unknown as Record<string, unknown>;
    };

    let prototypes = [...snapshot.prototypes];
    let frames = snapshot.frames ? structuredClone(snapshot.frames) : undefined;

    if (mutation.operation === "create") {
      if (this.#artifact(current.project_id, artifactId) || this.#synthesizedSessionArtifacts(current.project_id).has(artifactId)) {
        throw new Error("Artifact identity is already used.");
      }
      ensurePlacementUnused(mutation.placement.placementId, mutation.placement.parentId);
      const document = { ...mutation.document, createdAt: now, updatedAt: now };
      revision = { revisionId: randomUUID(), artifactId, projectId: current.project_id, revisionNumber: 1, status: "kept", document, contentHash: hash(document), createdBy: actorId, createdAt: now };
      artifact = { artifactId, projectId: current.project_id, kind: document.kind, currentRevisionId: revision.revisionId, createdBy: actorId, createdAt: now };
      this.#persist(sessionId, artifact, revision, []);
      const entry = buildProjectedPrototype(mutation.placement, artifact, revision);
      prototypes.push(entry);
      resultPlacement = toLegacyElement(entry, artifact.kind);
      changed = true;
    } else if ("source" in mutation) {
      const ensured = this.ensurePersistedRevision(sessionId, artifactId, mutation.source.revisionId);
      artifact = ensured.artifact;
      revision = ensured.revision;
      ensurePlacementUnused(mutation.placement.placementId, mutation.placement.parentId);
      if (mutation.operation === "fork") {
        forkedFrom = mutation.source;
        const forkId = randomUUID(), revisionId = randomUUID();
        const document = { ...revision.document, prototypeId: forkId, name: mutation.name ?? revision.document.name, createdAt: now, updatedAt: now };
        artifact = { artifactId: forkId, projectId: current.project_id, kind: document.kind, currentRevisionId: revisionId, createdBy: actorId, createdAt: now };
        revision = { revisionId, artifactId: forkId, projectId: current.project_id, revisionNumber: 1, status: "kept", document, contentHash: hash(document), createdBy: actorId, createdAt: now };
        this.#persist(sessionId, artifact, revision, []);
      }
      const entry = buildProjectedPrototype(mutation.placement, artifact, revision);
      prototypes.push(entry);
      resultPlacement = toLegacyElement(entry, artifact.kind);
      changed = true;
    } else {
      const index = prototypes.findIndex(value => object(value)?.["id"] === mutation.target.placementId);
      const targetEntry = index >= 0 ? object(prototypes[index]) : undefined;
      if (!targetEntry) throw new Error("Placement identity, pin or revision changed; reload before writing.");
      const extracted = extractSessionPrototypeDocument(targetEntry, now);
      const targetArtifactId = String(targetEntry["artifactId"] ?? targetEntry["id"]);
      const targetRevisionId = typeof targetEntry["artifactRevisionId"] === "string" ? targetEntry["artifactRevisionId"] : extracted?.revisionId;
      const targetElementRevision = typeof targetEntry["elementRevision"] === "number" ? targetEntry["elementRevision"] : 1;
      if (targetArtifactId !== artifactId || targetRevisionId !== mutation.target.revisionId || targetElementRevision !== mutation.target.elementRevision) {
        throw new Error("Placement identity, pin or revision changed; reload before writing.");
      }
      const ensured = this.ensurePersistedRevision(sessionId, artifactId, mutation.target.revisionId);
      artifact = ensured.artifact;
      if (mutation.operation === "remove") {
        prototypes.splice(index, 1);
        if (frames) {
          frames = frames.map(rawFrame => {
            const frame = object(rawFrame);
            if (!frame || !Array.isArray(frame["childElementIds"])) return rawFrame;
            return { ...frame, childElementIds: (frame["childElementIds"] as unknown[]).filter(childId => childId !== mutation.target.placementId) };
          });
        }
        resultPlacement = null;
        changed = true;
      } else if (mutation.operation === "update") {
        const nextEntry: Record<string, unknown> = {
          ...targetEntry,
          boardElementId: mutation.target.placementId,
          artifactRevisionId: mutation.target.revisionId,
          artifactHeadRevisionId: artifact.currentRevisionId,
          ...(mutation.patch.x === undefined ? {} : { x: mutation.patch.x }),
          ...(mutation.patch.y === undefined ? {} : { y: mutation.patch.y }),
          ...(mutation.patch.width === undefined ? {} : { width: mutation.patch.width }),
          ...(mutation.patch.height === undefined ? {} : { height: mutation.patch.height }),
          ...(mutation.patch.locked === undefined ? {} : { locked: mutation.patch.locked }),
          ...(mutation.patch.bookmarked === undefined ? {} : { bookmarked: mutation.patch.bookmarked }),
        };
        if (canonical(nextEntry) !== canonical(targetEntry)) {
          nextEntry["elementRevision"] = targetElementRevision + 1;
          prototypes[index] = nextEntry;
          changed = true;
          resultPlacement = toLegacyElement(nextEntry, artifact.kind);
        } else {
          resultPlacement = toLegacyElement({ ...targetEntry, artifactRevisionId: mutation.target.revisionId }, artifact.kind);
        }
      } else if (mutation.operation === "pin") {
        revision = this.#revision(current.project_id, artifactId, mutation.revisionId);
        if (mutation.target.revisionId !== revision.revisionId) {
          const sized = prototypeSize(targetEntry as unknown as Prototype);
          const nextEntry = buildProjectedPrototype(
            {
              placementId: mutation.target.placementId,
              x: typeof targetEntry["x"] === "number" ? targetEntry["x"] : 0,
              y: typeof targetEntry["y"] === "number" ? targetEntry["y"] : 0,
              width: typeof targetEntry["width"] === "number" ? targetEntry["width"] : sized.width,
              height: typeof targetEntry["height"] === "number" ? targetEntry["height"] : sized.height,
              ...(typeof targetEntry["frameId"] === "string" ? { parentId: targetEntry["frameId"] } : {}),
            },
            artifact,
            revision,
            targetElementRevision + 1,
            targetEntry["locked"] === true,
            typeof targetEntry["bookmarked"] === "boolean" ? targetEntry["bookmarked"] : undefined,
          );
          prototypes[index] = nextEntry;
          changed = true;
          resultPlacement = toLegacyElement(nextEntry, artifact.kind);
        } else {
          resultPlacement = toLegacyElement({ ...targetEntry, artifactRevisionId: revision.revisionId }, artifact.kind);
        }
      } else {
        if (artifact.currentRevisionId !== mutation.expectedHeadRevisionId) throw new Error("Artifact head changed; reload before writing.");
        const head = this.#revision(current.project_id, artifactId, artifact.currentRevisionId);
        if (mutation.operation === "save" && mutation.target.revisionId !== head.revisionId) throw new Error("Fork a historical pin before editing its content.");
        if (mutation.operation === "save" && (mutation.document.prototypeId !== artifactId || mutation.document.kind !== artifact.kind)) {
          throw new Error("Saving cannot change artifact identity or kind.");
        }
        const source = mutation.operation === "restore" ? this.#revision(current.project_id, artifactId, mutation.sourceRevisionId) : head;
        const comparison = mutation.operation === "save" ? { ...mutation.document, createdAt: head.document.createdAt, updatedAt: head.document.updatedAt } : source.document;
        const sameContent = mutation.operation === "restore" ? source.revisionId === head.revisionId : localSnapshotEquals(comparison, head.document);
        const sized = prototypeSize(targetEntry as unknown as Prototype);
        const currentPlacement: NewPlacement = {
          placementId: mutation.target.placementId,
          x: typeof targetEntry["x"] === "number" ? targetEntry["x"] : 0,
          y: typeof targetEntry["y"] === "number" ? targetEntry["y"] : 0,
          width: typeof targetEntry["width"] === "number" ? targetEntry["width"] : sized.width,
          height: typeof targetEntry["height"] === "number" ? targetEntry["height"] : sized.height,
          ...(typeof targetEntry["frameId"] === "string" ? { parentId: targetEntry["frameId"] } : {}),
        };
        if (sameContent) {
          revision = head;
          if (mutation.target.revisionId !== head.revisionId) {
            const nextEntry = buildProjectedPrototype(currentPlacement, artifact, head, targetElementRevision + 1, targetEntry["locked"] === true, typeof targetEntry["bookmarked"] === "boolean" ? targetEntry["bookmarked"] : undefined);
            prototypes[index] = nextEntry;
            changed = true;
            resultPlacement = toLegacyElement(nextEntry, artifact.kind);
          } else {
            resultPlacement = toLegacyElement({ ...targetEntry, artifactRevisionId: head.revisionId }, artifact.kind);
          }
        } else {
          const document = mutation.operation === "restore" ? structuredClone(source.document) : { ...mutation.document, createdAt: head.document.createdAt, updatedAt: now };
          revision = {
            revisionId: randomUUID(),
            artifactId,
            projectId: current.project_id,
            revisionNumber: head.revisionNumber + 1,
            parentRevisionId: head.revisionId,
            ...(mutation.operation === "restore" ? { restoredFromRevisionId: source.revisionId } : {}),
            status: "kept",
            document,
            contentHash: mutation.operation === "restore" ? source.contentHash : hash(document),
            createdBy: actorId,
            createdAt: now,
          };
          artifact = { ...artifact, currentRevisionId: revision.revisionId };
          this.#persist(sessionId, artifact, revision, []);
          const nextEntry = buildProjectedPrototype(currentPlacement, artifact, revision, targetElementRevision + 1, targetEntry["locked"] === true, typeof targetEntry["bookmarked"] === "boolean" ? targetEntry["bookmarked"] : undefined);
          prototypes = prototypes.map((item, idx) => {
            if (idx === index) return nextEntry;
            const entry = object(item);
            if (!entry || (entry["artifactId"] ?? entry["id"]) !== artifactId) return item;
            return { ...entry, artifactHeadRevisionId: revision!.revisionId };
          });
          if (mutation.operation === "save" && mutation.keepPreviousPlacement) {
            ensurePlacementUnused(mutation.keepPreviousPlacement.placementId, mutation.keepPreviousPlacement.parentId);
            prototypes.push(buildProjectedPrototype(mutation.keepPreviousPlacement, artifact, head));
          }
          changed = true;
          resultPlacement = toLegacyElement(nextEntry, artifact.kind);
        }
      }
    }

    if (changed) {
      boardRevision += 1;
      if (nativeBoard) {
        this.database.prepare("UPDATE desktop_native_board SET board_revision = ? WHERE session_id = ?").run(boardRevision, sessionId);
      }
      const nextSnapshot: WorkspaceSnapshotRecord = {
        ...snapshot,
        boardId,
        boardRevision,
        prototypes,
        ...(frames === undefined ? {} : { frames }),
      };
      this.writeSnapshot(sessionId, this.projectSnapshot(sessionId, nextSnapshot));
    }

    const result: ArtifactPlacementMutationResult = {
      schemaVersion: 1,
      mutationId: mutation.mutationId,
      operation: mutation.operation,
      replayed: false,
      changed,
      transactionId: changed ? randomUUID() : null,
      boardRevision,
      placement: resultPlacement,
      ...(artifact ? { artifact } : {}),
      ...(revision ? { revision } : {}),
      ...(forkedFrom ? { forkedFrom } : {}),
    };
    this.database.prepare("INSERT INTO desktop_native_mutation VALUES (?, ?, ?, ?)").run(sessionId, mutation.mutationId, requestHash, JSON.stringify(result));
    transaction?.afterWrite();
    return result;
  }

  async mutate(input: { sessionId: string; mutation: ArtifactPlacementMutation }, transaction?: { beforeWrite(): void; afterWrite(): void }): Promise<ArtifactPlacementMutationResult> {
    const sessionId = id(input.sessionId), mutation = parseArtifactPlacementMutation(input.mutation), initial = this.#session(sessionId);
    const semantic = Object.fromEntries(Object.entries(mutation).filter(([key]) => key !== "clientTimestamp"));
    const requestHash = hash({ projectId: initial.project_id, mutation: semantic });
    const replay = this.#receipt(sessionId, mutation.mutationId, requestHash);
    if (replay && transaction === undefined) return replay;
    const artifactId = "target" in mutation ? mutation.target.artifactId : mutation.operation === "create" ? mutation.document.prototypeId : mutation.source.artifactId;
    const initialStored = this.#artifact(initial.project_id, artifactId);
    const initialIsLegacy = (mutation.operation === "create" || mutation.operation === "save")
      ? !isNativeDocument(mutation.document)
      : initialStored
        ? (initialStored.kind !== "poster" && initialStored.kind !== "scene")
        : this.#synthesizedSessionArtifacts(initial.project_id).has(artifactId);

    let admissionDocument: NativeArtifactDocument | undefined;
    let admissionBindings: ArtifactResourceBinding[] = [];
    if (!initialIsLegacy) {
      if (mutation.operation === "create" || mutation.operation === "save") {
        if (!isNativeDocument(mutation.document)) throw new Error("Native mutation requires a Poster or Scene document.");
        admissionDocument = mutation.document; admissionBindings = mutation.resources;
      } else if (mutation.operation !== "update" && mutation.operation !== "remove") {
        const revisionId = mutation.operation === "restore" ? mutation.sourceRevisionId : mutation.operation === "pin" ? mutation.revisionId : mutation.source.revisionId;
        const source = this.#revision(initial.project_id, artifactId, revisionId);
        if (!isNativeDocument(source.document)) throw new Error("Native mutation requires a Poster or Scene document.");
        admissionDocument = source.document; admissionBindings = this.#inherited(source);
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
    }
    // No SQLite transaction spans await. A different window may have saved/archived during admission.
    this.database.exec("BEGIN IMMEDIATE");
    try {
      transaction?.beforeWrite();
      const current = this.#session(sessionId);
      if (current.project_id !== initial.project_id || current.account_id !== initial.account_id) throw new Error("Local workspace identity changed during resource admission.");
      const accepted = this.#receipt(sessionId, mutation.mutationId, requestHash);
      if (accepted) { transaction?.afterWrite(); this.database.exec("COMMIT"); return accepted; }
      const currentStored = this.#artifact(current.project_id, artifactId);
      const isLegacy = (mutation.operation === "create" || mutation.operation === "save")
        ? !isNativeDocument(mutation.document)
        : currentStored
          ? (currentStored.kind !== "poster" && currentStored.kind !== "scene")
          : this.#synthesizedSessionArtifacts(current.project_id).has(artifactId);
      if (isLegacy) {
        const result = this.#mutateLegacy(sessionId, mutation, current, requestHash, transaction);
        this.database.exec("COMMIT");
        return result;
      }
      if (admissionDocument) for (const binding of this.#bindings(admissionDocument, admissionBindings)) {
        this.resources.readResource({ sessionId, ...binding });
      }
      const snapshot = JSON.parse(current.snapshot_json) as WorkspaceSnapshotRecord;
      let board = this.database.prepare("SELECT board_id, board_revision FROM desktop_native_board WHERE session_id = ?").get(sessionId) as Board | undefined;
      if (!board) {
        board = { board_id: typeof snapshot["boardId"] === "string" ? id(snapshot["boardId"]) : sessionId, board_revision: Number.isSafeInteger(snapshot["boardRevision"]) && Number(snapshot["boardRevision"]) >= 0 ? Number(snapshot["boardRevision"]) : 0 };
        this.database.prepare("INSERT INTO desktop_native_board VALUES (?, ?, ?)").run(sessionId, board.board_id, board.board_revision);
      }
      let artifact = currentStored;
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
        if (!isNativeDocument(mutation.document)) throw new Error("Native create requires a Poster or Scene document.");
        const document = { ...mutation.document, createdAt: now, updatedAt: now };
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
        const sameContent = mutation.operation === "restore" ? source.revisionId === head.revisionId : localSnapshotEquals(comparison, head.document);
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
        if (!localSnapshotEquals(next, target)) { target = { ...next, elementRevision: target!.elementRevision + 1, updatedBy: actorId }; persistPlacement(target); }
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
    const registered = rows.length === 0 ? undefined : new Map(rows.map(row => [row.placement_id, row]));
    let prior: unknown[] | undefined;
    const loadPrior = (): unknown[] => {
      if (prior === undefined) {
        const old = this.database.prepare("SELECT snapshot_json FROM desktop_session WHERE session_id = ?").get(sessionId) as { snapshot_json: string } | undefined;
        prior = old ? (JSON.parse(old.snapshot_json) as WorkspaceSnapshotRecord).prototypes : [];
      }
      return prior;
    };
    const projected = new Map<string, unknown>();
    let frameIdSet: Set<string> | undefined;
    for (const row of rows) {
      if (row.removed) continue;
      const element = JSON.parse(row.element_json) as Placement, artifact = this.#artifact(snapshot.projectId, element.artifactId);
      if (element.parentId) {
        if (frameIdSet === undefined) {
          frameIdSet = new Set<string>();
          for (const frameVal of snapshot.frames ?? []) {
            const fid = object(frameVal)?.["id"];
            if (typeof fid === "string") frameIdSet.add(fid);
          }
        }
        if (!frameIdSet.has(element.parentId)) {
          throw new Error("请先移除画框内的原生作品实例，再删除画框。");
        }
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
      if (typeof placementId === "string" && registered?.has(placementId) === true) {
        if (projected.has(placementId)) { prototypes.push(projected.get(placementId)); projected.delete(placementId); }
      } else {
        if ((entry?.["kind"] === "poster" || entry?.["kind"] === "scene") && !loadPrior().some(previous => localSnapshotEquals(previous, value))) throw new Error("Native documents must be committed through the artifact mutation boundary.");
        prototypes.push(value);
      }
    }
    for (const remaining of projected.values()) prototypes.push(remaining);
    return { ...snapshot, prototypes, ...(board ? { boardId: board.board_id, boardRevision: board.board_revision } : {}) };
  }

  hasNativeState(sessionId: string): boolean {
    return !!this.database.prepare("SELECT 1 FROM desktop_native_board WHERE session_id = ?").get(sessionId);
  }

  #page(page: ArtifactLibraryPageRequest): { offset: number; limit: number } {
    if (!Number.isInteger(page.limit) || page.limit < 1 || page.limit > 100 || page.cursor !== undefined && !/^\d{1,9}$/u.test(page.cursor)) throw new Error("Invalid artifact library page.");
    return { offset: Number(page.cursor ?? 0), limit: page.limit };
  }

  #scanProjectLibraryIndex(projectId: string): {
    all: Array<{ artifact: EditableArtifactRecord; fallbackRevision?: EditableArtifactRevisionRecord }>;
    nativePlacementsByArtifact: Map<string, ArtifactLibraryItem["placements"]>;
    legacyPlacementsByArtifact: Map<string, ArtifactLibraryItem["placements"]>;
  } {
    const storedRows = this.database.prepare("SELECT record_json FROM desktop_native_artifact WHERE project_id = ? ORDER BY artifact_id").all(projectId) as unknown as Array<{ record_json: string }>;
    const storedById = new Map<string, EditableArtifactRecord>();
    const combined = new Map<string, { artifact: EditableArtifactRecord; fallbackRevision?: EditableArtifactRevisionRecord }>();
    for (const row of storedRows) {
      const artifact = JSON.parse(row.record_json) as EditableArtifactRecord;
      storedById.set(artifact.artifactId, artifact);
      if (!artifact.deletedAt) combined.set(artifact.artifactId, { artifact });
    }

    const nativeBoardsRows = this.database.prepare(
      "SELECT b.session_id, b.board_id FROM desktop_native_board AS b JOIN desktop_session AS s ON s.session_id = b.session_id WHERE s.project_id = ? AND s.archived_at IS NULL",
    ).all(projectId) as unknown as Array<{ session_id: string; board_id: string }>;
    const boardIdBySession = new Map<string, string>();
    for (const row of nativeBoardsRows) boardIdBySession.set(row.session_id, row.board_id);

    const nativePlacementRows = this.database.prepare(`SELECT placement.placement_id, placement.element_json, board.board_id FROM desktop_native_placement AS placement
      JOIN desktop_session AS session ON placement.session_id = session.session_id JOIN desktop_native_board AS board ON board.session_id = session.session_id
      WHERE session.project_id = ? AND session.archived_at IS NULL AND placement.removed = 0`).all(projectId) as unknown as Array<{ placement_id: string; element_json: string; board_id: string }>;
    const nativePlacementsByArtifact = new Map<string, ArtifactLibraryItem["placements"]>();
    for (const row of nativePlacementRows) {
      const element = JSON.parse(row.element_json) as Placement;
      let list = nativePlacementsByArtifact.get(element.artifactId);
      if (list === undefined) {
        list = [];
        nativePlacementsByArtifact.set(element.artifactId, list);
      }
      list.push({ boardId: row.board_id, placementId: row.placement_id, revisionId: element.artifactRevisionId });
    }

    const sessionRows = this.database.prepare(
      "SELECT session_id, project_id, account_id, snapshot_json, updated_at, created_at FROM desktop_session WHERE project_id = ? AND archived_at IS NULL ORDER BY session_id ASC",
    ).all(projectId) as unknown as SessionFullRow[];

    const legacyPlacementsByArtifact = new Map<string, ArtifactLibraryItem["placements"]>();
    const parsedSessions: Array<{
      row: SessionFullRow;
      fallbackNow: string;
      boardId: string;
      extractedList: Array<NonNullable<ReturnType<typeof extractSessionPrototypeDocument>>>;
    }> = [];

    for (const row of sessionRows) {
      let parsedSnapshot: WorkspaceSnapshotRecord | undefined;
      try { parsedSnapshot = JSON.parse(row.snapshot_json) as WorkspaceSnapshotRecord; } catch { continue; }
      if (!Array.isArray(parsedSnapshot?.prototypes)) continue;
      const boardId = boardIdBySession.get(row.session_id) ?? (typeof parsedSnapshot["boardId"] === "string" ? parsedSnapshot["boardId"] : row.session_id);
      const fallbackNow = canonicalTimestampOr(row.updated_at, "1970-01-01T00:00:00.000Z");
      const extractedList: Array<NonNullable<ReturnType<typeof extractSessionPrototypeDocument>>> = [];
      for (const rawItem of parsedSnapshot.prototypes) {
        const entry = object(rawItem);
        if (!entry || entry["kind"] === "poster" || entry["kind"] === "scene" || entry["kind"] === "unsupported") continue;
        const extracted = extractSessionPrototypeDocument(entry, fallbackNow);
        if (!extracted) continue;
        extractedList.push(extracted);
        let placements = legacyPlacementsByArtifact.get(extracted.artifactId);
        if (placements === undefined) {
          placements = [];
          legacyPlacementsByArtifact.set(extracted.artifactId, placements);
        }
        placements.push({ boardId, placementId: extracted.placementId, revisionId: extracted.revisionId });
      }
      parsedSessions.push({ row, fallbackNow, boardId, extractedList });
    }

    // Synthesize non-stored session artifacts in updated_at DESC, session_id ASC order
    const sessionsByUpdatedDesc = parsedSessions.slice().sort((a, b) =>
      b.row.updated_at.localeCompare(a.row.updated_at) || a.row.session_id.localeCompare(b.row.session_id),
    );
    const synthesized = new Map<string, SynthesizedSessionArtifact>();
    for (const { row, fallbackNow, extractedList } of sessionsByUpdatedDesc) {
      const actorId = row.account_id ?? "desktop:local";
      for (const extracted of extractedList) {
        if (storedById.has(extracted.artifactId)) continue;
        const existing = synthesized.get(extracted.artifactId);
        if (existing && existing.revision.revisionNumber >= extracted.revisionNumber) continue;
        const createdAt = canonicalTimestampOr(extracted.document.createdAt, canonicalTimestampOr(row.created_at, fallbackNow));
        const updatedAt = canonicalTimestampOr(extracted.document.updatedAt, fallbackNow);
        const document = { ...extracted.document, createdAt, updatedAt };
        const revision: EditableArtifactRevisionRecord = {
          revisionId: extracted.revisionId,
          artifactId: extracted.artifactId,
          projectId,
          revisionNumber: extracted.revisionNumber,
          status: extracted.status,
          document,
          contentHash: "", // Lazily populated only if needed outside `list()`
          createdBy: actorId,
          createdAt: updatedAt,
        };
        const artifact: EditableArtifactRecord = {
          artifactId: extracted.artifactId,
          projectId,
          kind: document.kind,
          currentRevisionId: revision.revisionId,
          createdBy: actorId,
          createdAt,
        };
        synthesized.set(extracted.artifactId, { artifact, revision });
      }
    }

    for (const [artifactId, entry] of synthesized) {
      if (!combined.has(artifactId)) combined.set(artifactId, { artifact: entry.artifact, fallbackRevision: entry.revision });
    }
    const all = [...combined.values()].sort((left, right) => left.artifact.artifactId.localeCompare(right.artifact.artifactId));
    return { all, nativePlacementsByArtifact, legacyPlacementsByArtifact };
  }

  #legacyPlacements(projectId: string, artifactId: string): ArtifactLibraryItem["placements"] {
    const placements: ArtifactLibraryItem["placements"] = [];
    const sessions = this.database.prepare(
      "SELECT session_id, snapshot_json, updated_at FROM desktop_session WHERE project_id = ? AND archived_at IS NULL ORDER BY session_id ASC",
    ).all(projectId) as unknown as Array<{ session_id: string; snapshot_json: string; updated_at: string }>;
    for (const session of sessions) {
      let snapshot: WorkspaceSnapshotRecord | undefined;
      try { snapshot = JSON.parse(session.snapshot_json) as WorkspaceSnapshotRecord; } catch { continue; }
      if (!Array.isArray(snapshot?.prototypes)) continue;
      const nativeBoard = this.database.prepare("SELECT board_id FROM desktop_native_board WHERE session_id = ?").get(session.session_id) as { board_id: string } | undefined;
      const boardId = nativeBoard?.board_id ?? (typeof snapshot["boardId"] === "string" ? snapshot["boardId"] : session.session_id);
      const fallbackNow = canonicalTimestampOr(session.updated_at, "1970-01-01T00:00:00.000Z");
      for (const rawItem of snapshot.prototypes) {
        const entry = object(rawItem);
        if (!entry || entry["kind"] === "poster" || entry["kind"] === "scene" || entry["kind"] === "unsupported") continue;
        const extracted = extractSessionPrototypeDocument(entry, fallbackNow);
        if (!extracted || extracted.artifactId !== artifactId) continue;
        placements.push({ boardId, placementId: extracted.placementId, revisionId: extracted.revisionId });
      }
    }
    return placements;
  }
  #item(
    projectId: string,
    artifact: EditableArtifactRecord,
    fallbackRevision?: EditableArtifactRevisionRecord,
    preindexed?: {
      nativePlacementsByArtifact: Map<string, ArtifactLibraryItem["placements"]>;
      legacyPlacementsByArtifact: Map<string, ArtifactLibraryItem["placements"]>;
    },
  ): ArtifactLibraryItem {
    const revision = fallbackRevision ?? this.#revision(projectId, artifact.artifactId, artifact.currentRevisionId);
    let placements: ArtifactLibraryItem["placements"];
    if (artifact.kind === "poster" || artifact.kind === "scene") {
      if (preindexed !== undefined) {
        placements = preindexed.nativePlacementsByArtifact.get(artifact.artifactId) ?? [];
      } else {
        placements = [];
        const rows = this.database.prepare(`SELECT placement.placement_id, placement.element_json, board.board_id FROM desktop_native_placement AS placement
          JOIN desktop_session AS session ON placement.session_id = session.session_id JOIN desktop_native_board AS board ON board.session_id = session.session_id
          WHERE session.project_id = ? AND session.archived_at IS NULL AND placement.removed = 0`).all(projectId) as unknown as Array<{ placement_id: string; element_json: string; board_id: string }>;
        for (const row of rows) { const element = JSON.parse(row.element_json) as Placement; if (element.artifactId === artifact.artifactId) placements.push({ boardId: row.board_id, placementId: row.placement_id, revisionId: element.artifactRevisionId }); }
      }
    } else {
      placements = preindexed !== undefined
        ? (preindexed.legacyPlacementsByArtifact.get(artifact.artifactId) ?? [])
        : this.#legacyPlacements(projectId, artifact.artifactId);
    }
    return { artifactId: artifact.artifactId, kind: artifact.kind, name: revision.document.name, headRevisionId: revision.revisionId, revisionNumber: revision.revisionNumber,
      createdAt: artifact.createdAt, updatedAt: revision.createdAt, documentSupport: "editable", capabilities: { read: true, place: true, fork: true, pin: true }, placements };
  }
  list(input: ArtifactLibraryPageRequest & { sessionId: string }): ArtifactLibraryPage {
    const projectId = this.#session(input.sessionId).project_id, page = this.#page(input);
    const { all, nativePlacementsByArtifact, legacyPlacementsByArtifact } = this.#scanProjectLibraryIndex(projectId);
    const slice = all.slice(page.offset, page.offset + page.limit);
    const preindexed = { nativePlacementsByArtifact, legacyPlacementsByArtifact };
    return {
      schemaVersion: 1,
      items: slice.map(entry => this.#item(projectId, entry.artifact, entry.fallbackRevision, preindexed)),
      ...(all.length > page.offset + page.limit ? { nextCursor: String(page.offset + page.limit) } : {}),
    };
  }
  #revisionSummary(revision: EditableArtifactRevisionRecord): ArtifactLibraryRevisionSummary {
    return { revisionId: revision.revisionId, revisionNumber: revision.revisionNumber, status: revision.status, createdAt: revision.createdAt,
      ...(revision.parentRevisionId ? { parentRevisionId: revision.parentRevisionId } : {}), ...(revision.restoredFromRevisionId ? { restoredFromRevisionId: revision.restoredFromRevisionId } : {}),
      documentSupport: "editable", capabilities: { read: true, place: true, fork: true, pin: true } };
  }
  listRevisions(input: ArtifactLibraryPageRequest & { sessionId: string; artifactId: string }): ArtifactLibraryRevisionPage {
    const projectId = this.#session(input.sessionId).project_id, artifactId = id(input.artifactId), page = this.#page(input);
    const stored = this.#artifact(projectId, artifactId);
    if (stored && !stored.deletedAt) {
      const rows = this.database.prepare("SELECT record_json FROM desktop_native_revision WHERE project_id = ? AND artifact_id = ? ORDER BY revision_number DESC LIMIT ? OFFSET ?").all(projectId, artifactId, page.limit + 1, page.offset) as unknown as Array<{ record_json: string }>;
      return { schemaVersion: 1, artifactId, items: rows.slice(0, page.limit).map(row => this.#revisionSummary(JSON.parse(row.record_json) as EditableArtifactRevisionRecord)), ...(rows.length > page.limit ? { nextCursor: String(page.offset + page.limit) } : {}) };
    }
    if (stored?.deletedAt) throw new Error("Artifact was not found in this project.");
    const synthesized = this.#synthesizedSessionArtifacts(projectId).get(artifactId);
    if (!synthesized) throw new Error("Artifact was not found in this project.");
    const items = page.offset === 0 ? [this.#revisionSummary(synthesized.revision)] : [];
    return { schemaVersion: 1, artifactId, items };
  }
  getRevision(input: { sessionId: string; artifactId: string; revisionId: string }): ArtifactLibraryRevisionRead {
    const projectId = this.#session(input.sessionId).project_id;
    const resolved = this.#resolveArtifactAndRevision(projectId, input.artifactId, input.revisionId);
    const headFallback = resolved.persisted ? undefined : resolved.revision;
    return { schemaVersion: 1, artifact: this.#item(projectId, resolved.artifact, headFallback), revision: { ...resolved.revision, ...this.#revisionSummary(resolved.revision) } };
  }
}
