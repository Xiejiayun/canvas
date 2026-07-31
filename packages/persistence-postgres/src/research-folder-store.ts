import { createHash } from "node:crypto";
import { validateResearchFolderRecord, type ResearchFolder, type ResearchFolderMember, type ResearchFolderRecord, type ResearchFolderRevision } from "@societas/research-sources";
import { int8ToSafeNumber } from "./codec.js";
import type { SqlClient, SqlExecutor, SqlRow } from "./sql-client.js";

export class ResearchFolderStoreError extends Error {
  constructor(readonly code: "invalid_record" | "conflicting_record" | "corrupt_record", message: string) {
    super(message);
    this.name = "ResearchFolderStoreError";
  }
}

export interface CreateResearchFolderInput {
  folder: ResearchFolder;
  revision: ResearchFolderRevision;
  actorId: string;
  idempotencyKey: string;
}

const digest = (value: unknown): string => `sha256:${createHash("sha256").update(JSON.stringify(value)).digest("hex")}`;
const required = (value: unknown, path: string): string => {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ResearchFolderStoreError("invalid_record", `${path} is required`);
  }
  return value;
};
const iso = (value: unknown): string => value instanceof Date
  ? value.toISOString()
  : new Date(String(value)).toISOString();

async function current(tx: SqlExecutor, projectId: string, folderId: string): Promise<ResearchFolderRecord | undefined> {
  const head = await tx.query(`SELECT f.project_id, f.folder_id, f.name, f.current_revision_id, f.current_revision_number,
      f.created_by AS folder_created_by, f.created_at AS folder_created_at, f.updated_at,
      r.revision_id, r.revision_number, r.created_by AS revision_created_by, r.created_at AS revision_created_at
    FROM research_folder f JOIN research_folder_revision r
      ON r.project_id = f.project_id AND r.folder_id = f.folder_id
     AND r.revision_id = f.current_revision_id AND r.revision_number = f.current_revision_number
    WHERE f.project_id = $1 AND f.folder_id = $2`, [projectId, folderId]);
  const row = head.rows[0];
  if (row === undefined) return undefined;
  const members = await tx.query(
    `SELECT ordinal, source_id, source_revision_id, file_name, content_hash FROM research_folder_member
     WHERE project_id = $1 AND folder_revision_id = $2 ORDER BY ordinal`,
    [projectId, row.current_revision_id],
  );
  const folder: ResearchFolder = {
    id: String(row.folder_id),
    projectId: String(row.project_id),
    name: String(row.name),
    currentRevisionId: String(row.current_revision_id),
    currentRevisionNumber: int8ToSafeNumber(row.current_revision_number, "research_folder.current_revision_number"),
    createdBy: String(row.folder_created_by),
    createdAt: iso(row.folder_created_at),
    updatedAt: iso(row.updated_at),
  };
  const revision: ResearchFolderRevision = {
    id: String(row.revision_id),
    folderId: folder.id,
    projectId,
    revisionNumber: int8ToSafeNumber(row.revision_number, "research_folder_revision.revision_number"),
    members: members.rows.map((member: SqlRow) => ({
      ordinal: Number(member.ordinal),
      sourceId: String(member.source_id),
      sourceRevisionId: String(member.source_revision_id),
      fileName: String(member.file_name),
      contentHash: String(member.content_hash),
    })),
    createdBy: String(row.revision_created_by),
    createdAt: iso(row.revision_created_at),
  };
  try {
    return validateResearchFolderRecord(folder, revision);
  } catch (error) {
    throw new ResearchFolderStoreError("corrupt_record", error instanceof Error ? error.message : String(error));
  }
}

export class PostgresResearchFolderStore {
  constructor(private readonly client: SqlClient) {}

  async create(input: CreateResearchFolderInput): Promise<ResearchFolderRecord> {
    let record: ResearchFolderRecord;
    try {
      record = validateResearchFolderRecord(input.folder, input.revision);
    } catch (error) {
      throw new ResearchFolderStoreError("invalid_record", error instanceof Error ? error.message : String(error));
    }
    const actorId = required(input.actorId, "actorId");
    const idempotencyKey = required(input.idempotencyKey, "idempotencyKey");
    if (record.folder.createdBy !== actorId) {
      throw new ResearchFolderStoreError("invalid_record", "Folder actor is inconsistent");
    }
    const requestHash = digest({ name: record.folder.name, members: record.revision.members });
    return this.client.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        digest([record.folder.projectId, actorId, idempotencyKey]),
      ]);
      const replay = await tx.query(
        `SELECT request_hash, folder_id, revision_id FROM research_folder_ingest_idempotency
         WHERE project_id=$1 AND actor_id=$2 AND idempotency_key=$3`,
        [record.folder.projectId, actorId, idempotencyKey],
      );
      if (replay.rows[0] !== undefined) {
        if (replay.rows[0].request_hash !== requestHash) {
          throw new ResearchFolderStoreError("conflicting_record", "Folder idempotency key was reused");
        }
        const durable = await current(tx, record.folder.projectId, String(replay.rows[0].folder_id));
        if (durable === undefined || durable.revision.id !== String(replay.rows[0].revision_id)) {
          throw new ResearchFolderStoreError("corrupt_record", "Folder replay target is missing");
        }
        return durable;
      }
      await tx.query(
        `INSERT INTO research_folder (project_id,folder_id,name,current_revision_id,current_revision_number,created_by,created_at,updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [record.folder.projectId, record.folder.id, record.folder.name, record.folder.currentRevisionId, 1, actorId, record.folder.createdAt, record.folder.updatedAt],
      );
      await tx.query(
        `INSERT INTO research_folder_revision (project_id,folder_id,revision_id,revision_number,created_by,created_at)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [record.folder.projectId, record.folder.id, record.revision.id, 1, actorId, record.revision.createdAt],
      );
      for (const member of record.revision.members) {
        const inserted = await tx.query(
          `INSERT INTO research_folder_member (project_id,folder_revision_id,ordinal,source_id,source_revision_id,file_name,content_hash)
           SELECT $1,$2,$3,source_id,revision_id,file_name,content_hash FROM research_source_revision
           WHERE project_id=$1 AND source_id=$4 AND revision_id=$5 AND kind='file' AND file_name=$6 AND content_hash=$7`,
          [record.folder.projectId, record.revision.id, member.ordinal, member.sourceId, member.sourceRevisionId, member.fileName, member.contentHash],
        );
        if (inserted.rowCount !== 1) {
          throw new ResearchFolderStoreError("invalid_record", `Folder member ${member.ordinal} does not match an exact File revision`);
        }
      }
      await tx.query(
        `INSERT INTO research_folder_ingest_idempotency (project_id,actor_id,idempotency_key,request_hash,folder_id,revision_id,created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [record.folder.projectId, actorId, idempotencyKey, requestHash, record.folder.id, record.revision.id, record.folder.createdAt],
      );
      return record;
    });
  }

  async get(projectId: string, folderId: string): Promise<ResearchFolderRecord | undefined> {
    return current(this.client, required(projectId, "projectId"), required(folderId, "folderId"));
  }

  async list(projectId: string): Promise<ResearchFolderRecord[]> {
    const rows = await this.client.query(
      `SELECT folder_id FROM research_folder WHERE project_id=$1 ORDER BY updated_at DESC, folder_id`,
      [required(projectId, "projectId")],
    );
    const result: ResearchFolderRecord[] = [];
    for (const row of rows.rows) {
      const record = await current(this.client, projectId, String(row.folder_id));
      if (record !== undefined) result.push(record);
    }
    return result;
  }
}
