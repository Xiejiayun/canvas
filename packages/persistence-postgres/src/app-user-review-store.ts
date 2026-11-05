import { parseAppUserReviewResult, parseAppUserReviewState } from "@societas/editable-artifact-contracts";
import { PostgresSavedUserReviewStore, type SavedUserReviewActor, type SavedUserReviewStoreOptions } from "./saved-user-review-store.js";
import type { SqlClient } from "./sql-client.js";

export { SavedUserReviewStoreError as AppUserReviewStoreError } from "./saved-user-review-store.js";
export type { SavedUserReviewActor as AppUserReviewActor } from "./saved-user-review-store.js";
export type AppUserReviewStoreOptions = Omit<SavedUserReviewStoreOptions, "allowedKinds">;
/** Preserve the App route's closed HTML contract. */
export class PostgresAppUserReviewStore extends PostgresSavedUserReviewStore {
  constructor(sql: SqlClient, options: AppUserReviewStoreOptions) { super(sql, { ...options, allowedKinds: ["html"] }); }
  override async get(artifactId: string, revisionId: string, actor: SavedUserReviewActor) {
    return parseAppUserReviewState(await super.get(artifactId, revisionId, actor));
  }
  override async submit(raw: unknown, actor: SavedUserReviewActor) {
    return parseAppUserReviewResult(await super.submit(raw, actor));
  }
}
