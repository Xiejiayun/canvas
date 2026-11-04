import { parseNativeUserReviewResult, parseNativeUserReviewState } from "@societas/editable-artifact-contracts";
import { PostgresSavedUserReviewStore, type SavedUserReviewActor, type SavedUserReviewStoreOptions } from "./saved-user-review-store.js";
import type { SqlClient } from "./sql-client.js";

export { SavedUserReviewStoreError as NativeUserReviewStoreError } from "./saved-user-review-store.js";
export type { SavedUserReviewActor as NativeUserReviewActor } from "./saved-user-review-store.js";
export type NativeUserReviewStoreOptions = Omit<SavedUserReviewStoreOptions, "allowedKinds">;
/** Preserve the native route's closed Poster/Scene contract. */
export class PostgresNativeUserReviewStore extends PostgresSavedUserReviewStore {
  constructor(sql: SqlClient, options: NativeUserReviewStoreOptions) { super(sql, { ...options, allowedKinds: ["poster", "scene"] }); }
  override async get(artifactId: string, revisionId: string, actor: SavedUserReviewActor) {
    return parseNativeUserReviewState(await super.get(artifactId, revisionId, actor));
  }
  override async submit(raw: unknown, actor: SavedUserReviewActor) {
    return parseNativeUserReviewResult(await super.submit(raw, actor));
  }
}
