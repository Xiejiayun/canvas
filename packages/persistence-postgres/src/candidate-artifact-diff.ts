import type { CandidateRevision } from "@societas/agent-contracts";
import {
  validatePrototypeArtifactDocument,
  type PrototypeArtifactDocument,
} from "@societas/prototype-artifacts";

import { PostgresA26BlobStore } from "./a26-blob-store.js";
import { PostgresPrototypeArtifactStore } from "./prototype-artifact-store.js";
import type { SqlClient } from "./sql-client.js";

export interface CandidateArtifactObjectDiff {
  objectId: string;
  pageId?: string;
  objectType: "prototype" | "page" | "node" | "edge";
  change: "added" | "removed" | "modified";
  changedFields: string[];
}

export interface CandidateArtifactDiff {
  artifactId: string;
  baseRevisionId: string;
  proposedRevisionId: string;
  changedPageIds: string[];
  changes: CandidateArtifactObjectDiff[];
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

function changedFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  ignored: ReadonlySet<string>,
): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((field) => !ignored.has(field) && canonical(before[field]) !== canonical(after[field]))
    .sort();
}

function objectChanges(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  objectType: CandidateArtifactObjectDiff["objectType"],
): CandidateArtifactObjectDiff[] {
  const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const changes: CandidateArtifactObjectDiff[] = [];
  for (const objectId of ids) {
    const previous = before[objectId];
    const next = after[objectId];
    if (previous === undefined) {
      changes.push({ objectId, objectType, change: "added", changedFields: ["added"] });
      continue;
    }
    if (next === undefined) {
      changes.push({ objectId, objectType, change: "removed", changedFields: ["removed"] });
      continue;
    }
    const fields = changedFields(
      previous as Record<string, unknown>,
      next as Record<string, unknown>,
      new Set(["id"]),
    );
    if (fields.length > 0) {
      changes.push({ objectId, objectType, change: "modified", changedFields: fields });
    }
  }
  return changes;
}

function documentDiff(
  base: PrototypeArtifactDocument,
  proposed: PrototypeArtifactDocument,
): Pick<CandidateArtifactDiff, "changedPageIds" | "changes"> {
  if (base.kind !== proposed.kind || base.prototypeId !== proposed.prototypeId) {
    throw new Error("candidate artifact documents do not share one identity");
  }
  const topFields = changedFields(
    base as unknown as Record<string, unknown>,
    proposed as unknown as Record<string, unknown>,
    new Set(["createdAt", "updatedAt", "pages", "nodes", "edges"]),
  );
  const changes: CandidateArtifactObjectDiff[] = topFields.length === 0 ? [] : [{
    objectId: base.prototypeId,
    objectType: "prototype",
    change: "modified",
    changedFields: topFields,
  }];
  if (base.kind === "ui" && proposed.kind === "ui") {
    const pageIds = [...new Set([...Object.keys(base.pages), ...Object.keys(proposed.pages)])].sort();
    const changedPageIds: string[] = [];
    for (const pageId of pageIds) {
      const before = base.pages[pageId];
      const after = proposed.pages[pageId];
      if (before === undefined || after === undefined) {
        changedPageIds.push(pageId);
        changes.push({
          objectId: pageId,
          objectType: "page",
          change: before === undefined ? "added" : "removed",
          changedFields: [before === undefined ? "added" : "removed"],
        });
        continue;
      }
      const pageFields = changedFields(
        before as unknown as Record<string, unknown>,
        after as unknown as Record<string, unknown>,
        new Set(["id", "nodes"]),
      );
      const nodeChanges = objectChanges(before.nodes, after.nodes, "node")
        .map((change) => ({ ...change, pageId }));
      if (pageFields.length > 0 || nodeChanges.length > 0) changedPageIds.push(pageId);
      if (pageFields.length > 0) {
        changes.push({ objectId: pageId, objectType: "page", change: "modified", changedFields: pageFields });
      }
      changes.push(...nodeChanges);
    }
    return { changedPageIds, changes };
  }
  if (base.kind === "diagram" && proposed.kind === "diagram") {
    changes.push(...objectChanges(base.nodes, proposed.nodes, "node"));
    changes.push(...objectChanges(base.edges, proposed.edges, "edge"));
    return { changedPageIds: [], changes };
  }
  return { changedPageIds: [], changes };
}

export async function loadCandidateArtifactDiffs(
  client: SqlClient,
  revisions: readonly CandidateRevision[],
  actorId: string,
  readAt: string,
): Promise<CandidateArtifactDiff[]> {
  const artifactStore = new PostgresPrototypeArtifactStore(client);
  const blobStore = new PostgresA26BlobStore(client);
  const diffs: CandidateArtifactDiff[] = [];
  for (const candidateRevision of revisions) {
    for (const proposal of candidateRevision.proposedArtifactRevisions) {
      if (proposal.recipeKind !== "prototype_document" || proposal.baseArtifactRevisionId === undefined) continue;
      const attemptId = candidateRevision.provenance.attemptId;
      if (attemptId === undefined) throw new Error("candidate artifact diff is missing attempt provenance");
      const [artifact, baseRevision] = await Promise.all([
        artifactStore.getArtifact(proposal.artifactId),
        artifactStore.getRevision(proposal.baseArtifactRevisionId),
      ]);
      if (
        artifact === undefined
        || baseRevision === undefined
        || baseRevision.artifactId !== proposal.artifactId
      ) {
        throw new Error("candidate artifact diff base revision is unavailable");
      }
      const blob = await blobStore.read({
        access: { actorId, projectId: artifact.projectId, capabilities: ["read"] },
        hash: proposal.contentHash,
        expectedClass: "derived",
        expectedScope: {
          class: "derived",
          revisionId: proposal.proposedRevisionId,
          attemptId,
          outputKind: "prototype_document",
        },
        expectedMediaType: "application/json",
        maxSizeBytes: 20 * 1024 * 1024,
        readAt,
      });
      if (blob === undefined) throw new Error("candidate artifact diff payload is unavailable");
      const proposedDocument = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(blob.bytes),
      ) as PrototypeArtifactDocument;
      validatePrototypeArtifactDocument(proposedDocument);
      const diff = documentDiff(baseRevision.document, proposedDocument);
      diffs.push({
        artifactId: proposal.artifactId,
        baseRevisionId: proposal.baseArtifactRevisionId,
        proposedRevisionId: proposal.proposedRevisionId,
        ...diff,
      });
    }
  }
  return diffs;
}
