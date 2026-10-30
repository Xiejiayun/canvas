import { ArtifactLibraryReadError, type SqlExecutor } from "@societas/persistence-postgres";
import type { ProductRequestIdentity } from "./google-auth-store.js";

/** Revalidate credentials in the same read snapshot; capability flags are advisory, never write authorization. */
export async function authorizeArtifactLibraryRead(
  tx: SqlExecutor, scope: { tenantId: string; projectId: string }, identity: ProductRequestIdentity, serviceActorId: string,
): Promise<boolean> {
  const deny = (): never => { throw new ArtifactLibraryReadError(404, "resource_not_found", "Resource not found."); };
  if (identity.authMethod === "service") { if (identity.actorId !== serviceActorId) deny(); return true; }
  let tokenCanWrite = true;
  if (identity.authMethod === "api_token") {
    if (identity.apiTokenProjectId !== scope.projectId || identity.apiTokenId === undefined) deny();
    const token = await tx.query(`SELECT scope FROM project_api_token
      WHERE tenant_id = $1 AND project_id = $2 AND token_id = $3 AND created_by = $4
        AND revoked_at IS NULL AND expires_at > clock_timestamp()`,
    [scope.tenantId, scope.projectId, identity.apiTokenId, identity.actorId]);
    const actualScope = token.rows[0]?.["scope"];
    if (actualScope !== "read" && actualScope !== "write") deny();
    tokenCanWrite = actualScope === "write" && identity.apiTokenScope === "write";
  }
  const membership = await tx.query("SELECT role FROM project_membership WHERE tenant_id = $1 AND project_id = $2 AND actor_id = $3", [scope.tenantId, scope.projectId, identity.actorId]);
  const role = membership.rows[0]?.["role"];
  if (typeof role !== "string" || !["owner", "editor", "commenter", "viewer"].includes(role)) deny();
  return tokenCanWrite && (role === "owner" || role === "editor");
}
