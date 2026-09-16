import { randomUUID } from "node:crypto";

import {
  bindSqlClientToTransaction,
  PostgresCanvasStore,
  PostgresPersistenceAdapter,
  PostgresProjectMembershipStore,
  PostgresPrototypeArtifactStore,
  type SqlClient,
  type SqlRow,
} from "@societas/persistence-postgres";

import type { ProductRuntimeConfig } from "./config.js";
import type { ProductRequestIdentity } from "./google-auth-store.js";

export interface PersonalWorkspaceScope {
  projectId: string;
  boardId: string;
}

type DirectoryConfig = Pick<ProductRuntimeConfig, "tenantId" | "projectId" | "boardId" | "workspaceOwnerEmails">;

function scopeFromRow(row: SqlRow): PersonalWorkspaceScope {
  if (typeof row.project_id !== "string" || typeof row.board_id !== "string") {
    throw new Error("Personal workspace returned an invalid scope.");
  }
  return { projectId: row.project_id, boardId: row.board_id };
}

export class PersonalWorkspaceDirectory {
  constructor(
    private readonly sql: SqlClient,
    private readonly config: DirectoryConfig,
    private readonly ensureBaseline: (sql: SqlClient, scope: PersonalWorkspaceScope) => Promise<void>,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  private legacyScope(): PersonalWorkspaceScope {
    return { projectId: this.config.projectId, boardId: this.config.boardId };
  }

  async home(identity: ProductRequestIdentity): Promise<PersonalWorkspaceScope> {
    if (identity.authMethod !== "google") {
      throw new Error("A verified Google identity is required to create a personal workspace.");
    }
    return this.sql.transaction(async (tx) => {
      await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `personal-workspace:${this.config.tenantId}:${identity.actorId}`,
      ]);
      const existing = await tx.query(
        "SELECT project_id, board_id FROM user_personal_workspace WHERE tenant_id = $1 AND actor_id = $2",
        [this.config.tenantId, identity.actorId],
      );
      if (existing.rows[0] !== undefined) return scopeFromRow(existing.rows[0]);

      let scope = { projectId: `project:${randomUUID()}`, boardId: `board:${randomUUID()}` };
      const firstOwner = this.config.workspaceOwnerEmails[0]?.trim().toLowerCase();
      if (firstOwner !== undefined && identity.email.trim().toLowerCase() === firstOwner) {
        // A legacy workspace can be adopted by only one canonical Google identity.
        await tx.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
          `personal-workspace-legacy:${this.config.tenantId}:${this.config.projectId}:${this.config.boardId}`,
        ]);
        const claimed = await tx.query(
          `SELECT project_id, board_id FROM user_personal_workspace
           WHERE tenant_id = $1 AND (project_id = $2 OR board_id = $3)`,
          [this.config.tenantId, this.config.projectId, this.config.boardId],
        );
        if (claimed.rows.length === 0) {
          const priorOwner = await tx.query(
            `SELECT actor_id FROM project_membership
             WHERE tenant_id = $1 AND project_id = $2 AND normalized_email = $3 AND role = 'owner'
             ORDER BY created_at, actor_id LIMIT 1`,
            [this.config.tenantId, this.config.projectId, firstOwner],
          );
          if (priorOwner.rows[0] === undefined || priorOwner.rows[0].actor_id === identity.actorId) {
            scope = this.legacyScope();
          }
        }
      }

      const bound = bindSqlClientToTransaction(tx);
      // Provision all durable state on this transaction: failed initialization leaves no home to discover.
      await this.ensureBaseline(bound, scope);
      const createdAt = this.now();
      const membership = await new PostgresProjectMembershipStore(bound).bootstrapOwner({
        tenantId: this.config.tenantId,
        projectId: scope.projectId,
        actorId: identity.actorId,
        email: identity.email,
        displayName: identity.displayName,
        createdAt,
        mode: "configured-owner",
      });
      if (membership?.role !== "owner") {
        throw new Error("Personal workspace requires an owner membership.");
      }
      const canvases = new PostgresCanvasStore(bound);
      if (await canvases.get(this.config.tenantId, scope.projectId, scope.boardId, { includeDeleted: true }) === undefined) {
        const snapshot = await new PostgresPersistenceAdapter(bound).getLatestBoardSnapshot(scope.boardId);
        const first = Object.values(snapshot?.document.elements ?? {}).find((element) => element.type === "ui" || element.type === "diagram");
        const revision = first === undefined ? undefined : await new PostgresPrototypeArtifactStore(bound).getRevision(first.artifactRevisionId);
        await canvases.create({
          tenantId: this.config.tenantId, projectId: scope.projectId, canvasId: scope.boardId,
          title: revision?.document.name ?? "My canvas", intent: "",
          createdBy: revision?.createdBy ?? identity.actorId,
          createdAt: snapshot?.createdAt ?? createdAt,
        });
      }
      await tx.query(
        `INSERT INTO user_personal_workspace (tenant_id, actor_id, project_id, board_id, created_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [this.config.tenantId, identity.actorId, scope.projectId, scope.boardId, createdAt],
      );
      return scope;
    });
  }

  async findByProject(projectId: string): Promise<PersonalWorkspaceScope | undefined> {
    const result = await this.sql.query(
      "SELECT project_id, board_id FROM user_personal_workspace WHERE tenant_id = $1 AND project_id = $2",
      [this.config.tenantId, projectId],
    );
    return result.rows[0] === undefined
      ? projectId === this.config.projectId ? this.legacyScope() : undefined
      : scopeFromRow(result.rows[0]);
  }

  async ownerOfProject(projectId: string): Promise<string | undefined> {
    const result = await this.sql.query(
      "SELECT actor_id FROM user_personal_workspace WHERE tenant_id = $1 AND project_id = $2",
      [this.config.tenantId, projectId],
    );
    const actorId = result.rows[0]?.actor_id;
    return typeof actorId === "string" ? actorId : undefined;
  }

  async findByBoard(boardId: string): Promise<PersonalWorkspaceScope | undefined> {
    const result = await this.sql.query(
      "SELECT project_id FROM canvas WHERE tenant_id = $1 AND canvas_id = $2",
      [this.config.tenantId, boardId],
    );
    const projectId = result.rows[0]?.project_id;
    // Dispatch uses the Project's stable home board; its handlers validate the requested Canvas.
    return typeof projectId === "string"
      ? this.findByProject(projectId)
      : boardId === this.config.boardId ? this.legacyScope() : undefined;
  }

  async list(): Promise<PersonalWorkspaceScope[]> {
    const result = await this.sql.query(
      "SELECT project_id, board_id FROM user_personal_workspace WHERE tenant_id = $1 ORDER BY project_id",
      [this.config.tenantId],
    );
    const scopes = result.rows.map(scopeFromRow);
    if (!scopes.some((scope) => scope.projectId === this.config.projectId)) scopes.push(this.legacyScope());
    return scopes;
  }
}
