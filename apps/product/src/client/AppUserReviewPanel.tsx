import { useMemo } from "react";
import { createAppUserReviewHttpPort } from "./app-user-review-api";
import type { ArtifactHistoryRevision } from "./product-adapter";
import { SavedUserReviewPanel } from "./SavedUserReviewPanel";

const reviewImmutableVersion = (operation: () => Promise<void>) => operation();

export function AppUserReviewPanel({ projectId, actorId, artifactId, revision, readOnly, disabled }: {
  projectId: string; actorId: string; artifactId: string; revision: ArtifactHistoryRevision;
  readOnly: boolean; disabled: boolean;
}) {
  const { revisionId, revisionNumber, contentHash } = revision;
  const port = useMemo(() => createAppUserReviewHttpPort({ projectId, actorId, artifactId, revisionId, contentHash }), [projectId, actorId, artifactId, revisionId, contentHash]);
  // A submitted decision can finish for its original version after navigation.
  // A new actor or selected revision must never inherit its draft or callback.
  const key = JSON.stringify([projectId, actorId, artifactId, revisionId, contentHash]);
  return <section className="app-user-review" aria-label={`验收 App 版本 ${revisionNumber}`}>
    <SavedUserReviewPanel key={key} artifactId={artifactId} revisionId={revisionId} port={port} local={false}
      disabled={disabled} dirty={false} readOnly={readOnly} withSavedVersion={reviewImmutableVersion}
      sourceDescription={`此决定仅适用于所选已保存版本 v${revisionNumber}。请先使用上方 Preview 核对；画布可能显示其他版本。此处下载与预览使用同一版本，新版本需重新验收。`} />
  </section>;
}
