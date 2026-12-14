import { DatabaseSync } from "node:sqlite";
import {
  CanvasApiError, type CanvasArtifactExportFormat, type CanvasArtifactMutation, type CanvasArtifactMutationResult,
  type CanvasJsonObject, type CanvasLibraryPageOptions, type CanvasRequestOptions, type CanvasResourceContext,
  type CanvasResourceLibraryItem, type CanvasResourceRef,
} from "@societas/canvas-sdk";
import {
  admitNativeArtifactResources, ArtifactValidationError, collectArtifactResourceRefs, parseArtifactPlacementMutation,
  parseArtifactResourceUpload, validatePosterResourceOriginSources, type ArtifactResourceUpload, type EditableArtifactRevisionRecord,
} from "@societas/editable-artifact-contracts";
import type { LocalWorkspaceClient } from "../workspace-tools.js";
import { LocalBoards, transaction, wire } from "./boards.js";
import { admission, digest, exportArtifact, exportSource, starterDocument } from "./documents.js";
import { artifactOf, conflict, planMutation, projectId } from "./mutations.js";
import { LocalRenderer, type RenderLimits } from "./render.js";

const applicationId = 0x434d4350;
const schema = `
  CREATE TABLE canvases (id TEXT PRIMARY KEY, title TEXT NOT NULL, intent TEXT NOT NULL, board TEXT NOT NULL,
    updated TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE revisions (seq INTEGER PRIMARY KEY, artifact TEXT NOT NULL, revision TEXT NOT NULL UNIQUE,
    number INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE(artifact, number));
  CREATE TABLE history (board_id TEXT NOT NULL REFERENCES canvases(id), original TEXT NOT NULL,
    sequence INTEGER NOT NULL, action TEXT NOT NULL, before_board TEXT NOT NULL, event TEXT NOT NULL,
    PRIMARY KEY(board_id, original), UNIQUE(board_id, sequence));
  CREATE TABLE receipts (board_id TEXT NOT NULL REFERENCES canvases(id), key TEXT NOT NULL, hash TEXT NOT NULL,
    response TEXT NOT NULL, PRIMARY KEY(board_id, key));
  CREATE TABLE blobs (hash TEXT PRIMARY KEY, media_type TEXT NOT NULL, bytes BLOB NOT NULL);
  CREATE TABLE uploads (id TEXT PRIMARY KEY, hash TEXT NOT NULL REFERENCES blobs(hash));
  PRAGMA application_id = ${applicationId};
  PRAGMA user_version = 1;
`;

function open(path: string, readOnly: boolean) {
  const db = new DatabaseSync(path, { readOnly });
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;");
    const check = () => {
      const owner = db.prepare("PRAGMA application_id").get()?.application_id;
      const version = db.prepare("PRAGMA user_version").get()?.user_version;
      if (!readOnly && owner === 0 && version === 0 && !db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get()) db.exec(schema);
      else if (owner !== applicationId || version !== 1) throw new Error("Not a supported Canvas MCP workspace or schema version.");
    };
    if (readOnly) check(); else transaction(db, check);
    return db;
  } catch (error) { db.close(); throw error; }
}

const support = { documentSupport: "editable" as const, capabilities: { read: true as const, place: true, fork: true, pin: true } };
function revisionRecord(row: Record<string, unknown>): EditableArtifactRevisionRecord {
  return JSON.parse(String(row.data));
}
function revisionDto(revision: EditableArtifactRevisionRecord) {
  return { ...revision, document: wire(revision.document) };
}
function pageBounds(page: CanvasLibraryPageOptions) {
  const limit = page.limit ?? 25, cursor = page.cursor === undefined ? Number.MAX_SAFE_INTEGER : Number(page.cursor);
  if (!Number.isSafeInteger(cursor) || cursor < 1 || (page.cursor !== undefined && String(cursor) !== page.cursor)) throw new CanvasApiError(400, "invalid_cursor", "Use the cursor returned by the previous page.");
  return { limit, cursor };
}
function readPage<Item>(rows: Record<string, unknown>[], limit: number, map: (revision: EditableArtifactRevisionRecord) => Item) {
  return { schemaVersion: 1 as const, items: rows.slice(0, limit).map(row => map(revisionRecord(row))), ...(rows.length > limit ? { nextCursor: String(rows[limit - 1]!.seq) } : {}) };
}

export class LocalCanvasStore extends LocalBoards implements LocalWorkspaceClient {
  readonly #renderer = new LocalRenderer();
  constructor(path: string, readOnly = false) { super(open(path, readOnly)); }
  close() { this.db.close(); return this.#renderer.close(); }

  #head(artifactId: string) {
    const row = this.db.prepare("SELECT data FROM revisions WHERE artifact=? ORDER BY number DESC LIMIT 1").get(artifactId);
    return row ? revisionRecord(row) : undefined;
  }

  #requiredHead(artifactId: string) {
    const head = this.#head(artifactId);
    if (!head) throw new CanvasApiError(404, "artifact_not_found", "Artifact not found in this workspace.");
    return head;
  }

  #revision(artifactId: string, revisionId: string) {
    const row = this.db.prepare("SELECT data FROM revisions WHERE artifact=? AND revision=?").get(artifactId, revisionId);
    if (!row) throw new CanvasApiError(404, "artifact_revision_not_found", "Revision not found for this artifact.");
    return revisionRecord(row);
  }

  #summary(head: EditableArtifactRevisionRecord): CanvasResourceLibraryItem {
    const placements = this.db.prepare(`SELECT c.id AS boardId, e.key AS placementId, json_extract(e.value, '$.artifactRevisionId') AS revisionId
      FROM canvases AS c, json_each(c.board, '$.elements') AS e
      WHERE c.deleted=0 AND json_extract(e.value, '$.artifactId')=? ORDER BY c.id, e.key`).all(head.artifactId);
    return {
      artifactId: head.artifactId, kind: head.document.kind, name: head.document.name, headRevisionId: head.revisionId,
      revisionNumber: head.revisionNumber, createdAt: head.document.createdAt, updatedAt: head.createdAt, ...support,
      placements: placements.map(row => ({ boardId: String(row.boardId), placementId: String(row.placementId), revisionId: String(row.revisionId) })),
    };
  }

  async listResources(_project: string, page: CanvasLibraryPageOptions = {}) {
    const { limit, cursor } = pageBounds(page);
    const rows = this.db.prepare(`SELECT seq, data FROM revisions WHERE seq IN (SELECT max(seq) FROM revisions GROUP BY artifact)
      AND seq < ? ORDER BY seq DESC LIMIT ?`).all(cursor, limit + 1);
    return wire(readPage(rows, limit, head => this.#summary(head)));
  }

  async listResourceRevisions(_project: string, artifactId: string, page: CanvasLibraryPageOptions = {}) {
    this.#requiredHead(artifactId);
    const { limit, cursor } = pageBounds(page);
    const rows = this.db.prepare("SELECT seq, data FROM revisions WHERE artifact=? AND seq<? ORDER BY seq DESC LIMIT ?").all(artifactId, cursor, limit + 1);
    return wire({ artifactId, ...readPage(rows, limit, revision => ({ ...support, revisionId: revision.revisionId, revisionNumber: revision.revisionNumber,
      status: revision.status, createdAt: revision.createdAt, parentRevisionId: revision.parentRevisionId, restoredFromRevisionId: revision.restoredFromRevisionId })) });
  }

  async getResourceRevision(_project: string, artifactId: string, revisionId: string) {
    return wire({ schemaVersion: 1, artifact: this.#summary(this.#requiredHead(artifactId)), revision: { ...this.#revision(artifactId, revisionId), ...support } });
  }

  async listArtifactRevisions(_project: string, artifactId: string) {
    const artifact = artifactOf(this.#requiredHead(artifactId));
    const revisions = [];
    let size = 0;
    for (const row of this.db.prepare("SELECT data FROM revisions WHERE artifact=? ORDER BY seq DESC").iterate(artifactId)) {
      size += Buffer.byteLength(String(row.data));
      if (size > 8 * 1024 * 1024) throw new CanvasApiError(413, "history_too_large", "Use paginated list_resource_revisions and get_resource_revision instead.");
      revisions.push(revisionDto(revisionRecord(row)));
    }
    return wire({ schemaVersion: 1 as const, artifact, revisions });
  }

  async getArtifactRevision(_project: string, artifactId: string, revisionId: string) {
    return wire({ schemaVersion: 1 as const, artifact: artifactOf(this.#requiredHead(artifactId)), revision: revisionDto(this.#revision(artifactId, revisionId)) });
  }

  async starter(kind: string, name: string, artifactId: string) {
    return wire({ document: starterDocument(kind, name, artifactId), resources: [], ...(kind === "ui" ? { template: "example-ui" } : {}) });
  }

  async uploadArtifactResource(_project: string, raw: ArtifactResourceUpload) {
    let input: ArtifactResourceUpload;
    try { input = parseArtifactResourceUpload(raw); }
    catch { throw new CanvasApiError(400, "invalid_upload", "Use a supported image, font or GLB up to 8 MiB."); }
    const { resource, uploadId } = input, bytes = Buffer.from(input.dataBase64, "base64");
    if (digest(bytes) !== resource.hash || bytes.length !== resource.sizeBytes) throw new CanvasApiError(400, "invalid_upload", "Resource bytes do not match their identity.");
    return transaction(this.db, () => {
      const existing = this.db.prepare("SELECT hash FROM uploads WHERE id=?").get(uploadId);
      if (existing && existing.hash !== resource.hash) conflict("upload_conflict", "This upload ID is already bound to other bytes.");
      this.db.prepare("INSERT INTO blobs VALUES (?, ?, ?) ON CONFLICT(hash) DO NOTHING").run(resource.hash, resource.mediaType, bytes);
      if (this.db.prepare("SELECT media_type FROM blobs WHERE hash=?").get(resource.hash)?.media_type !== resource.mediaType) conflict("resource_conflict", "The existing media type differs.");
      if (!existing) this.db.prepare("INSERT INTO uploads VALUES (?, ?)").run(uploadId, resource.hash);
      return wire({ schemaVersion: 1, uploadId, resource, replayed: !!existing });
    });
  }

  async readArtifactResource(_project: string, hash: string, source: CanvasResourceContext) {
    const authorized = source.kind === "upload" ? this.db.prepare("SELECT 1 FROM uploads WHERE id=? AND hash=?").get(source.uploadId, hash)
      : source.kind === "revision" && collectArtifactResourceRefs(this.#revision(source.artifactId, source.revisionId).document).some(ref => ref.hash === hash);
    if (!authorized) throw new CanvasApiError(404, "resource_not_found", "An upload or revision that owns this resource is required.");
    const row = this.db.prepare("SELECT bytes, media_type FROM blobs WHERE hash=?").get(hash);
    if (!row || !(row.bytes instanceof Uint8Array) || digest(row.bytes) !== hash) conflict("resource_integrity", "Stored resource is missing or corrupt.");
    return { bytes: row.bytes, mediaType: String(row.media_type) };
  }

  async mutateArtifact(_project: string, boardId: string, raw: CanvasArtifactMutation, opts: CanvasRequestOptions = {}): Promise<CanvasArtifactMutationResult & CanvasJsonObject> {
    this.board(boardId);
    const key = `artifact:${raw.mutationId}`;
    const replay = this.replay<CanvasArtifactMutationResult & CanvasJsonObject>(boardId, key, raw);
    if (replay) return replay;
    let mutation;
    try {
      mutation = parseArtifactPlacementMutation(raw);
      if ("document" in mutation && (mutation.document.kind === "poster" || mutation.document.kind === "scene")) {
        const { document, resources } = mutation;
        if (document.kind === "poster") await validatePosterResourceOriginSources(document, async source => this.#revision(source.artifactId, source.revisionId));
        await admitNativeArtifactResources(document, async ref => {
          const binding = resources.find(item => item.hash === ref.hash)!;
          const file = await this.readArtifactResource(projectId, ref.hash, binding.source);
          if (file.mediaType !== ref.mediaType || file.bytes.length !== ref.sizeBytes) conflict("resource_integrity", "Bound resource metadata does not match.");
          return file.bytes;
        }, admission);
      }
    } catch (error) {
      if (error instanceof CanvasApiError) throw error;
      throw new CanvasApiError(400, "invalid_artifact_mutation", error instanceof ArtifactValidationError ? error.message.slice(0, 500) : "Invalid Canvas document or native resource.");
    }
    opts.signal?.throwIfAborted();
    return this.write(boardId, key, raw, board => {
      const plan = planMutation(board, mutation, {
        head: id => this.#head(id), get: (id, pin) => this.#revision(id, pin),
        add: version => { this.db.prepare("INSERT INTO revisions (artifact, revision, number, data) VALUES (?, ?, ?, ?)")
          .run(version.artifactId, version.revisionId, version.revisionNumber, JSON.stringify(version)); },
      });
      const applied = plan.operations.length ? this.apply(board, key, plan.operations, plan.created ? [plan.created] : []) : undefined;
      const updated = applied?.board ?? board;
      const placement = updated.elements[plan.placementId];
      return wire({ schemaVersion: 1 as const, mutationId: mutation.mutationId, operation: mutation.operation, replayed: false,
        changed: !!applied, transactionId: applied?.event.transactionId ?? null, boardRevision: updated.boardRevision, placement: placement ? wire(placement) : null,
        ...(plan.revision ? { artifact: artifactOf(this.#requiredHead(plan.revision.artifactId)), revision: revisionDto(plan.revision) } : {}),
        ...(mutation.operation === "fork" ? { forkedFrom: mutation.source } : {}),
      });
    });
  }

  async getArtifactExport(_project: string, artifactId: string, revisionId: string, format: CanvasArtifactExportFormat) {
    return exportArtifact(this.#revision(artifactId, revisionId), format);
  }

  #reader(artifactId: string, revisionId: string) {
    return async (ref: CanvasResourceRef) => (await this.readArtifactResource(projectId, ref.hash, { kind: "revision", artifactId, revisionId })).bytes;
  }

  async exportNative(artifactId: string, revisionId: string, format: string) {
    return exportSource(this.#revision(artifactId, revisionId).document, format, this.#reader(artifactId, revisionId));
  }

  async renderArtifact(artifactId: string, revisionId: string, format: string, options: CanvasJsonObject, limits: RenderLimits) {
    return this.#renderer.render(this.#revision(artifactId, revisionId), format, options, this.#reader(artifactId, revisionId), limits);
  }

  async inspectApp(artifactId: string, revisionId: string, viewport: unknown, probes: unknown, limits: RenderLimits) {
    return this.#renderer.inspect(this.#revision(artifactId, revisionId), viewport, probes, limits);
  }
}
