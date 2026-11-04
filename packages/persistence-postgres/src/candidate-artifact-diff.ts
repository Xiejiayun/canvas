import type { CandidateRevision } from "@societas/agent-contracts";
import { collectArtifactResourceRefs, validateEditableArtifactDocument, parseNativeArtifactCandidatePayload, validateScopedNativeArtifactEdit, type EditableArtifactDocument } from "@societas/editable-artifact-contracts";
import { pageElementIds } from "@societas/poster-core";

import { PostgresA26BlobStore } from "./a26-blob-store.js";
import { PostgresEditableArtifactStore } from "./prototype-artifact-store.js";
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
  base: EditableArtifactDocument,
  proposed: EditableArtifactDocument,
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
  if (base.kind === "scene" && proposed.kind === "scene") {
    changes.push(...objectChanges(base.content.scene.nodes, proposed.content.scene.nodes, "node"));
  }
  if (base.kind === "poster" && proposed.kind === "poster") {
    const layerChanges = objectChanges(base.content.scene.elements, proposed.content.scene.elements, "node");
    changes.push(...objectChanges(base.content.scene.pages, proposed.content.scene.pages, "page"));
    changes.push(...layerChanges);
    return { changes, changedPageIds: [...new Set([...Object.keys(base.content.scene.pages), ...Object.keys(proposed.content.scene.pages)])].filter(pageId => {
      const before = base.content.scene.pages[pageId], after = proposed.content.scene.pages[pageId];
      return canonical(before) !== canonical(after) || layerChanges.some(change => (before === undefined ? [] : pageElementIds(base.content.scene, pageId)).includes(change.objectId)
        || (after === undefined ? [] : pageElementIds(proposed.content.scene, pageId)).includes(change.objectId));
    }) };
  }
  return { changedPageIds: [], changes };
}

export async function loadCandidateArtifactDiffs(
  client: SqlClient,
  revisions: readonly CandidateRevision[],
  actorId: string,
  readAt: string,
): Promise<CandidateArtifactDiff[]> {
  const artifactStore = new PostgresEditableArtifactStore(client);
  const blobStore = new PostgresA26BlobStore(client);
  const diffs: CandidateArtifactDiff[] = [];
  for (const candidateRevision of revisions) {
    for (const proposal of candidateRevision.proposedArtifactRevisions) {
      if ((proposal.recipeKind !== "prototype_document" && proposal.recipeKind !== "native_document") || proposal.baseArtifactRevisionId === undefined) continue;
      const attemptId = candidateRevision.provenance.attemptId;
      if (attemptId === undefined) throw new Error("candidate artifact diff is missing attempt provenance");
      const artifact = await artifactStore.getArtifact(proposal.artifactId);
      const baseRevision = await artifactStore.getRevision(proposal.baseArtifactRevisionId);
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
          outputKind: proposal.recipeKind,
        },
        expectedMediaType: "application/json",
        maxSizeBytes: 20 * 1024 * 1024,
        readAt,
      });
      if (blob === undefined) throw new Error("candidate artifact diff payload is unavailable");
      const rawDocument = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(blob.bytes),
      );
      const payload = proposal.recipeKind === "native_document" ? parseNativeArtifactCandidatePayload(rawDocument) : undefined;
      const proposedDocument = payload?.document ?? rawDocument;
      validateEditableArtifactDocument(proposedDocument);
      if (payload !== undefined) {
        if (baseRevision.document.kind !== "poster" && baseRevision.document.kind !== "scene") throw new Error("Native candidate requires a native base.");
        // This preview compares authored metadata only. Applying the candidate
        // separately admits and authorizes every actual resource byte in SQL.
        validateScopedNativeArtifactEdit(baseRevision.document, payload.document, payload.editScope, { admittedResources: collectArtifactResourceRefs(payload.document).filter(ref => payload.resources.some(binding => binding.hash === ref.hash && binding.source.kind === "upload")) });
      }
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
