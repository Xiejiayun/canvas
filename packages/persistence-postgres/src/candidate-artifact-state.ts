import type { Precondition } from "@societas/board-schema";
import type { CurrentPreconditionState } from "@societas/candidate-conflict";

import { PostgresCodecError } from "./codec.js";
import type { SqlExecutor } from "./sql-client.js";

export async function loadCandidateArtifactStates(
  executor: SqlExecutor,
  preconditions: readonly Precondition[],
  lock: boolean,
): Promise<CurrentPreconditionState[]> {
  const artifactIds = [...new Set(
    preconditions
      .filter((precondition) => precondition.entityType === "artifact")
      .map((precondition) => precondition.entityId),
  )].sort();
  const states: CurrentPreconditionState[] = [];
  for (const artifactId of artifactIds) {
    const result = await executor.query(
      `SELECT a.current_revision_id, r.content_hash
       FROM prototype_artifact a
       LEFT JOIN prototype_artifact_revision r
         ON r.artifact_id = a.artifact_id
        AND r.revision_id = a.current_revision_id
       WHERE a.artifact_id = $1 AND a.deleted_at IS NULL${lock ? " FOR UPDATE OF a" : ""}`,
      [artifactId],
    );
    const row = result.rows[0];
    if (row === undefined) continue;
    if (
      typeof row["current_revision_id"] !== "string"
      || row["current_revision_id"].length === 0
      || typeof row["content_hash"] !== "string"
      || row["content_hash"].length === 0
    ) {
      throw new PostgresCodecError(
        "prototype artifact current revision is inconsistent",
        `artifact.${artifactId}.currentRevisionId`,
      );
    }
    states.push({
      entityType: "artifact",
      entityId: artifactId,
      revisionId: row["current_revision_id"],
      contentHash: row["content_hash"],
    });
  }
  return states;
}
