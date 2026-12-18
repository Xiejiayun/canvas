import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { validateArtifactResourceRef, type ArtifactResourceRef } from "@societas/blob-store-contracts";
import type { LocalDraftRecord, LocalDraftTarget, LocalDraftWrite, LocalResourceBinding, LocalResourceContext } from "../shared/artifact-storage.js";

const MAX_RESOURCE_BYTES = 8 * 1024 * 1024;
const MAX_DRAFT_BYTES = 8 * 1024 * 1024;
const sha256 = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

function id(value: unknown): string {
  if (typeof value !== "string" || !value.trim() || value.length > 1024 || [...value].some(character => character.charCodeAt(0) < 32)) throw new Error("Invalid local artifact identity.");
  return value;
}
function sequence(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error("Invalid draft edit sequence.");
  return value as number;
}
function data(value: unknown, maximum: number): Uint8Array {
  if (!(value instanceof Uint8Array) || value.byteLength > maximum) throw new Error("Local resource bytes exceed the supported limit or are invalid.");
  const out = new Uint8Array(value.byteLength);
  out.set(value);
  return out;
}
function reference(value: unknown): ArtifactResourceRef {
  validateArtifactResourceRef(value);
  if (value.sizeBytes > MAX_RESOURCE_BYTES) throw new Error("Local resource exceeds 8 MiB.");
  return { kind: "canvas-resource", hash: value.hash, mediaType: value.mediaType, sizeBytes: value.sizeBytes };
}
function context(value: LocalResourceContext): { kind: "upload" | "revision"; key: string } {
  if (value?.kind === "upload" && Object.keys(value).length === 2) return { kind: "upload", key: id(value.uploadId) };
  if (value?.kind === "revision" && Object.keys(value).length === 3) return { kind: "revision", key: JSON.stringify([id(value.artifactId), id(value.revisionId)]) };
  throw new Error("Resource access requires an upload or immutable revision context.");
}

interface DraftRow {
  artifact_id: string;
  generation_id: string;
  base_revision_id: string | null;
  kind: "poster" | "scene" | null;
  encoding: string | null;
  draft_hash: string | null;
  size_bytes: number | null;
  edit_sequence: number;
  checkpoint_sequence: number;
  updated_at: string;
  cleared: number;
}

/** Shares the session database so revision manifests and Board snapshots can commit atomically.
 * Immutable bytes reach disk first; a failed DB commit leaves harmless unreferenced bytes.
 * No collector is enabled until durable revision and draft retention are fully integrated.
 */
export class LocalArtifactResources {
  readonly #database: DatabaseSync;
  readonly #directory: string | undefined;
  #directoryVerified = false;

  constructor(database: DatabaseSync, directory?: string) {
    this.#database = database;
    this.#directory = directory === undefined ? undefined : resolve(directory);
  }

  static migrate(database: DatabaseSync): void {
    database.exec(`
      CREATE TABLE desktop_artifact_resource (
        project_id TEXT NOT NULL, owner_kind TEXT NOT NULL CHECK(owner_kind IN ('upload', 'revision')),
        owner_id TEXT NOT NULL, session_id TEXT NOT NULL, hash TEXT NOT NULL, media_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL CHECK(size_bytes >= 0),
        PRIMARY KEY(project_id, owner_kind, owner_id, hash),
        FOREIGN KEY(session_id) REFERENCES desktop_session(session_id)
      );
      CREATE TABLE desktop_artifact_manifest (
        project_id TEXT NOT NULL, artifact_id TEXT NOT NULL, revision_id TEXT NOT NULL,
        manifest_json TEXT NOT NULL, PRIMARY KEY(project_id, artifact_id, revision_id)
      );
      CREATE UNIQUE INDEX desktop_artifact_upload_identity ON desktop_artifact_resource(project_id, owner_id) WHERE owner_kind = 'upload';
      CREATE TABLE desktop_artifact_draft (
        session_id TEXT NOT NULL, placement_id TEXT NOT NULL, artifact_id TEXT NOT NULL,
        generation_id TEXT NOT NULL, base_revision_id TEXT, kind TEXT CHECK(kind IN ('poster', 'scene')),
        encoding TEXT, draft_hash TEXT, size_bytes INTEGER, edit_sequence INTEGER NOT NULL,
        checkpoint_sequence INTEGER NOT NULL,
        updated_at TEXT NOT NULL, cleared INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY(session_id, placement_id), FOREIGN KEY(session_id) REFERENCES desktop_session(session_id)
      );
    `);
  }

  #project(sessionId: string): string {
    const row = this.#database.prepare("SELECT project_id FROM desktop_session WHERE session_id = ? AND archived_at IS NULL").get(id(sessionId)) as { project_id: string } | undefined;
    if (!row) throw new Error("Local workspace was not found or has been archived.");
    return row.project_id;
  }

  #path(hash: string): string {
    if (!/^sha256:[a-f0-9]{64}$/u.test(hash)) throw new Error("Invalid local resource checksum.");
    if (!this.#directory) throw new Error("Local artifact storage directory is unavailable.");
    if (!this.#directoryVerified) {
      mkdirSync(this.#directory, { recursive: true });
      if (lstatSync(this.#directory).isSymbolicLink()) throw new Error("Local artifact directory must not be a symbolic link.");
      this.#directoryVerified = true;
    }
    return join(this.#directory, hash.slice(7));
  }

  #read(hash: string, size: number): Uint8Array {
    const path = this.#path(hash);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== size) throw new Error("Local resource file is missing or damaged.");
    const bytes = readFileSync(path);
    if (bytes.length !== size || sha256(bytes) !== hash) throw new Error("Local resource checksum does not match; the original reference was retained.");
    const out = new Uint8Array(bytes.byteLength);
    out.set(bytes);
    return out;
  }

  #put(hash: string, bytes: Uint8Array): void {
    const path = this.#path(hash);
    if (existsSync(path)) { this.#read(hash, bytes.length); return; }
    const temporary = `${path}.${randomUUID()}.tmp`;
    const descriptor = openSync(temporary, "wx", 0o600);
    try {
      try { writeFileSync(descriptor, bytes); fsyncSync(descriptor); }
      finally { closeSync(descriptor); }
      // Link publishes a complete file without replacing an existing immutable object.
      try { linkSync(temporary, path); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; this.#read(hash, bytes.length); }
    } finally { unlinkSync(temporary); }
  }

  #assertSource(projectId: string, sessionId: string, resource: ArtifactResourceRef, source: LocalResourceContext): void {
    const owner = context(source);
    const row = this.#database.prepare(`SELECT session_id, media_type, size_bytes FROM desktop_artifact_resource
      WHERE project_id = ? AND owner_kind = ? AND owner_id = ? AND hash = ?`).get(projectId, owner.kind, owner.key, resource.hash) as { session_id: string; media_type: string; size_bytes: number } | undefined;
    if (!row || (owner.kind === "upload" && row.session_id !== sessionId) || row.media_type !== resource.mediaType || row.size_bytes !== resource.sizeBytes) throw new Error("Resource is not available in this authorized context.");
  }

  stageResource(input: { sessionId: string; uploadId: string; resource: ArtifactResourceRef; bytes: Uint8Array }): { uploadId: string; resource: ArtifactResourceRef; replayed: boolean } {
    const projectId = this.#project(input.sessionId), uploadId = id(input.uploadId), resource = reference(input.resource), bytes = data(input.bytes, MAX_RESOURCE_BYTES);
    if (bytes.length !== resource.sizeBytes || sha256(bytes) !== resource.hash) throw new Error("Resource bytes do not match their checksum and length.");
    const existing = this.#database.prepare("SELECT hash, media_type, size_bytes, session_id FROM desktop_artifact_resource WHERE project_id = ? AND owner_kind = 'upload' AND owner_id = ?").get(projectId, uploadId) as { hash: string; media_type: string; size_bytes: number; session_id: string } | undefined;
    if (existing && (existing.hash !== resource.hash || existing.media_type !== resource.mediaType || existing.size_bytes !== resource.sizeBytes || existing.session_id !== input.sessionId)) throw new Error("Upload identity was already used for different content.");
    this.#put(resource.hash, bytes);
    if (!existing) this.#database.prepare("INSERT INTO desktop_artifact_resource VALUES (?, 'upload', ?, ?, ?, ?, ?)").run(projectId, uploadId, input.sessionId, resource.hash, resource.mediaType, resource.sizeBytes);
    return { uploadId, resource, replayed: !!existing };
  }

  readResource(input: { sessionId: string; resource: ArtifactResourceRef; source: LocalResourceContext }): Uint8Array {
    const projectId = this.#project(input.sessionId), resource = reference(input.resource);
    this.#assertSource(projectId, input.sessionId, resource, input.source);
    return this.#read(resource.hash, resource.sizeBytes);
  }

  /** Main-process transaction hook; deliberately unavailable over renderer IPC.
   * Call with refs collected from the validated revision, in the same transaction as its save.
   */
  attachRevisionManifest(sessionId: string, artifactId: string, revisionId: string, resources: readonly ArtifactResourceRef[], bindings: readonly LocalResourceBinding[]): void {
    if (!this.#database.isTransaction) throw new Error("Revision retention requires the owning save transaction.");
    const projectId = this.#project(sessionId), ownerId = JSON.stringify([id(artifactId), id(revisionId)]);
    const refs = resources.map(reference).sort((a, b) => a.hash.localeCompare(b.hash));
    if (refs.length > 4096 || bindings.length !== refs.length || new Set(refs.map(ref => ref.hash)).size !== refs.length || new Set(bindings.map(binding => binding.resource.hash)).size !== refs.length) throw new Error("Revision resource bindings must exactly cover its manifest.");
    for (const ref of refs) {
      const binding = bindings.find(value => value.resource.hash === ref.hash);
      if (!binding || JSON.stringify(reference(binding.resource)) !== JSON.stringify(ref)) throw new Error("Revision resource metadata does not match its binding.");
      this.#assertSource(projectId, sessionId, ref, binding.source);
      this.#read(ref.hash, ref.sizeBytes);
    }
    const json = JSON.stringify(refs);
    const old = this.#database.prepare("SELECT manifest_json FROM desktop_artifact_manifest WHERE project_id = ? AND artifact_id = ? AND revision_id = ?").get(projectId, artifactId, revisionId) as { manifest_json: string } | undefined;
    if (old) { if (old.manifest_json !== json) throw new Error("An immutable revision manifest cannot change."); return; }
    this.#database.prepare("INSERT INTO desktop_artifact_manifest VALUES (?, ?, ?, ?)").run(projectId, artifactId, revisionId, json);
    const insert = this.#database.prepare("INSERT INTO desktop_artifact_resource VALUES (?, 'revision', ?, ?, ?, ?, ?)");
    for (const ref of refs) insert.run(projectId, ownerId, sessionId, ref.hash, ref.mediaType, ref.sizeBytes);
  }

  #draft(target: LocalDraftTarget): DraftRow | undefined {
    this.#project(target.sessionId); id(target.artifactId);
    return this.#database.prepare("SELECT * FROM desktop_artifact_draft WHERE session_id = ? AND placement_id = ?").get(target.sessionId, id(target.placementId)) as DraftRow | undefined;
  }

  openDraft(target: LocalDraftTarget): { generationId: string; draft?: LocalDraftRecord } {
    const old = this.#draft(target);
    if (old && old.artifact_id !== target.artifactId) throw new Error("This placement has a retained draft for another resource.");
    // Validate bytes before changing the generation; corrupt data remains recoverable on disk.
    const draft: LocalDraftRecord | undefined = old?.draft_hash && !old.cleared ? { baseRevisionId: old.base_revision_id!, kind: old.kind!, encoding: old.encoding!, bytes: this.#read(old.draft_hash, old.size_bytes!), editSequence: old.edit_sequence, updatedAt: old.updated_at } : undefined;
    const generationId = randomUUID(), now = new Date().toISOString();
    this.#database.prepare(`INSERT INTO desktop_artifact_draft(session_id, placement_id, artifact_id, generation_id, edit_sequence, checkpoint_sequence, updated_at)
      VALUES (?, ?, ?, ?, 0, -1, ?) ON CONFLICT(session_id, placement_id) DO UPDATE SET generation_id = excluded.generation_id, checkpoint_sequence = -1`).run(target.sessionId, target.placementId, target.artifactId, generationId, now);
    return { generationId, ...(draft ? { draft } : {}) };
  }

  writeDraft(input: LocalDraftWrite): { replayed: boolean } {
    const row = this.#draft(input), editSequence = sequence(input.editSequence), checkpointSequence = sequence(input.checkpointSequence), baseRevisionId = id(input.baseRevisionId), encoding = id(input.encoding);
    if (!row || row.artifact_id !== input.artifactId || row.generation_id !== input.generationId) throw new Error("Draft writer is stale; reopen this placement.");
    if (input.kind !== "poster" && input.kind !== "scene") throw new Error("Unsupported draft kind.");
    const bytes = data(input.bytes, MAX_DRAFT_BYTES), hash = sha256(bytes);
    if (checkpointSequence < row.checkpoint_sequence || checkpointSequence === row.checkpoint_sequence && (row.cleared || row.draft_hash !== hash || row.base_revision_id !== baseRevisionId || row.kind !== input.kind || row.encoding !== encoding || row.edit_sequence !== editSequence)) throw new Error("Draft sequence conflicts with a newer checkpoint.");
    if (checkpointSequence === row.checkpoint_sequence) return { replayed: true };
    this.#put(hash, bytes);
    this.#database.prepare(`UPDATE desktop_artifact_draft SET base_revision_id = ?, kind = ?, encoding = ?, draft_hash = ?,
      size_bytes = ?, edit_sequence = ?, checkpoint_sequence = ?, updated_at = ?, cleared = 0 WHERE session_id = ? AND placement_id = ? AND generation_id = ?`).run(baseRevisionId, input.kind, encoding, hash, bytes.length, editSequence, checkpointSequence, new Date().toISOString(), input.sessionId, input.placementId, input.generationId);
    return { replayed: false };
  }

  clearDraft(input: LocalDraftTarget & { generationId: string; checkpointSequence: number }): void {
    const row = this.#draft(input), checkpointSequence = sequence(input.checkpointSequence);
    if (!row || row.artifact_id !== input.artifactId || row.generation_id !== input.generationId || checkpointSequence < row.checkpoint_sequence || checkpointSequence === row.checkpoint_sequence && !row.cleared) throw new Error("Draft writer is stale; the checkpoint was retained.");
    this.#database.prepare("UPDATE desktop_artifact_draft SET cleared = 1, checkpoint_sequence = ?, updated_at = ? WHERE session_id = ? AND placement_id = ? AND generation_id = ?").run(checkpointSequence, new Date().toISOString(), input.sessionId, input.placementId, input.generationId);
  }
}
