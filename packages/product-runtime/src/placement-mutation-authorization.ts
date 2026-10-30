import { PlacementMutationError, type PlacementMutationScope, type SqlExecutor } from "@societas/persistence-postgres";
import type { ProductRequestIdentity } from "./google-auth-store.js";

/** Recheck revocable credentials and memberships under SQL row locks for the complete mutation. */
export async function authorizeProjectWrite(
  tx: SqlExecutor, scope: Pick<PlacementMutationScope, "tenantId" | "projectId" | "actorId">, identity: ProductRequestIdentity, serviceActorId: string,
): Promise<void> {
  const deny = () => { throw new PlacementMutationError(403, "project_write_forbidden", "Project editing permission is no longer available."); };
  if (identity.actorId !== scope.actorId) deny();
  if (identity.authMethod === "service") { if (identity.actorId !== serviceActorId) deny(); return; }
  // Token revocation locks token before membership; match that order to avoid deadlocks.
  if (identity.authMethod === "api_token") {
    if (identity.apiTokenProjectId !== scope.projectId || identity.apiTokenId === undefined || identity.apiTokenScope !== "write") deny();
    const token = await tx.query(`SELECT token_id FROM project_api_token
      WHERE tenant_id = $1 AND project_id = $2 AND token_id = $3 AND created_by = $4
        AND scope = 'write' AND revoked_at IS NULL AND expires_at > clock_timestamp() FOR SHARE`,
    [scope.tenantId, scope.projectId, identity.apiTokenId, scope.actorId]);
    if (token.rowCount !== 1) deny();
  }
  const membership = await tx.query("SELECT role FROM project_membership WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3 FOR SHARE", [scope.tenantId, scope.projectId, scope.actorId]);
  if (!["owner", "editor"].includes(String(membership.rows[0]?.["role"]))) deny();
}

export const authorizePlacementMutation = authorizeProjectWrite;
