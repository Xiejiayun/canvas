import type {
  CandidateArtifactMaterializationInput,
  CandidateArtifactMaterializerPort,
} from "@societas/candidate-apply";
import type { ReplaceArtifactRevisionOperation } from "@societas/board-schema";
import { validatePrototypeArtifactDocument } from "@societas/prototype-artifacts";

import { PostgresA26BlobStore } from "./a26-blob-store.js";
import { PostgresPrototypeArtifactStore } from "./prototype-artifact-store.js";
import type { SqlClient } from "./sql-client.js";
import { materializeNativeCandidate, type NativeCandidateMaterializationOptions } from "./native-candidate-materializer.js";

export class CandidateArtifactMaterializerError extends Error {
  constructor(message: string, readonly detail?: Record<string, unknown>) {
    super(message);
    this.name = "CandidateArtifactMaterializerError";
  }
}

function fail(message: string, detail?: Record<string, unknown>): never {
  throw new CandidateArtifactMaterializerError(message, detail);
}

function replaceOperation(
  operations: CandidateArtifactMaterializationInput["revisions"][number]["proposedOperations"],
  artifactId: string,
  revisionId: string,
): ReplaceArtifactRevisionOperation {
  const matches = operations.filter(
    (operation): operation is ReplaceArtifactRevisionOperation =>
      operation.type === "replaceArtifactRevision"
      && operation.artifactId === artifactId
      && operation.artifactRevisionId === revisionId,
  );
  if (matches.length !== 1) {
    fail("proposed artifact revision must have exactly one matching Board pin operation", {
      artifactId,
      revisionId,
      matchingOperationCount: matches.length,
    });
  }
  return matches[0]!;
}

export class PostgresCandidateArtifactMaterializer
  implements CandidateArtifactMaterializerPort
{
  readonly #artifactStore: PostgresPrototypeArtifactStore;
  readonly #blobStore: PostgresA26BlobStore;

  constructor(private readonly client: SqlClient, private readonly native?: NativeCandidateMaterializationOptions) {
    this.#artifactStore = new PostgresPrototypeArtifactStore(client);
    this.#blobStore = new PostgresA26BlobStore(client);
  }

  async materializeProposedArtifactRevisions(
    input: CandidateArtifactMaterializationInput,
  ): Promise<string[]> {
    const createdRevisionIds: string[] = [];
    for (const candidateRevision of input.revisions) {
      if (candidateRevision.proposedArtifactRevisions.some(proposal => proposal.recipeKind === "native_document")) {
        if (this.native === undefined) fail("native candidate admission is not configured");
        createdRevisionIds.push(await materializeNativeCandidate(this.client, this.native, input, candidateRevision));
        continue;
      }
      for (const proposal of candidateRevision.proposedArtifactRevisions) {
        if (proposal.recipeKind !== "prototype_document") {
          fail("candidate artifact recipe is unsupported", {
            recipeKind: proposal.recipeKind,
            proposedRevisionId: proposal.proposedRevisionId,
          });
        }
        const baseRevisionId = proposal.baseArtifactRevisionId;
        if (baseRevisionId === undefined) {
          fail("prototype document candidates must derive from a base revision", {
            proposedRevisionId: proposal.proposedRevisionId,
          });
        }
        replaceOperation(
          candidateRevision.proposedOperations,
          proposal.artifactId,
          proposal.proposedRevisionId,
        );
        const artifactPrecondition = candidateRevision.preconditions.find(
          (precondition) =>
            precondition.entityType === "artifact"
            && precondition.entityId === proposal.artifactId,
        );
        if (
          artifactPrecondition?.expectedRevisionId !== baseRevisionId
          || artifactPrecondition.expectedContentHash === undefined
        ) {
          fail("prototype document candidate must pin its base artifact revision and hash", {
            artifactId: proposal.artifactId,
            baseRevisionId,
          });
        }

        const [artifact, baseRevision] = await Promise.all([
          this.#artifactStore.getArtifact(proposal.artifactId),
          this.#artifactStore.getRevision(baseRevisionId),
        ]);
        if (
          artifact === undefined
          || baseRevision === undefined
          || artifact.deletedAt !== undefined
          || baseRevision.artifactId !== proposal.artifactId
          || baseRevision.contentHash !== artifactPrecondition.expectedContentHash
        ) {
          fail("candidate base artifact could not be verified", {
            artifactId: proposal.artifactId,
            baseRevisionId,
          });
        }
        const attemptId = candidateRevision.provenance.attemptId;
        if (attemptId === undefined) {
          fail("candidate artifact is missing attempt provenance", {
            proposedRevisionId: proposal.proposedRevisionId,
          });
        }
        const scope = {
          class: "derived" as const,
          revisionId: proposal.proposedRevisionId,
          attemptId,
          outputKind: "prototype_document" as const,
        };
        const blob = await this.#blobStore.read({
          access: {
            actorId: input.actorId,
            projectId: artifact.projectId,
            capabilities: ["read"],
          },
          hash: proposal.contentHash,
          expectedClass: "derived",
          expectedScope: scope,
          expectedMediaType: "application/json",
          maxSizeBytes: 20 * 1024 * 1024,
          readAt: input.createdAt,
        });
        if (blob === undefined) {
          fail("candidate prototype document payload is missing", {
            proposedRevisionId: proposal.proposedRevisionId,
            contentHash: proposal.contentHash,
          });
        }
        let document: unknown;
        try {
          document = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(blob.bytes));
          validatePrototypeArtifactDocument(document);
        } catch (error) {
          fail("candidate prototype document payload is invalid", {
            proposedRevisionId: proposal.proposedRevisionId,
            reason: error instanceof Error ? error.message : String(error),
          });
        }
        if (document.prototypeId !== artifact.artifactId || document.kind !== artifact.kind) {
          fail("candidate prototype document identity does not match its artifact", {
            artifactId: artifact.artifactId,
            proposedRevisionId: proposal.proposedRevisionId,
          });
        }
        await this.#artifactStore.saveArtifactRevision(
          { ...artifact, currentRevisionId: proposal.proposedRevisionId },
          {
            revisionId: proposal.proposedRevisionId,
            artifactId: artifact.artifactId,
            projectId: artifact.projectId,
            revisionNumber: baseRevision.revisionNumber + 1,
            parentRevisionId: baseRevisionId,
            status: "kept",
            document,
            contentHash: proposal.contentHash,
            createdBy: input.actorId,
            createdAt: input.createdAt,
          },
          baseRevisionId,
        );
        await this.#blobStore.updateRetention({
          access: {
            actorId: input.actorId,
            projectId: artifact.projectId,
            capabilities: ["retain"],
          },
          hash: proposal.contentHash,
          expectedClass: "derived",
          expectedScope: scope,
          retention: { kind: "referenced" },
        });
        createdRevisionIds.push(proposal.proposedRevisionId);
      }
    }
    return createdRevisionIds;
  }
}
