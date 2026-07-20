/**
 * A26 acceptance — freeze the pre-restart baseline for the kept artifact.
 *
 * Task #145. Reads the same kept Artifact (from the rehydrate-precondition run)
 * off the live 3300 runtime and snapshots its projectId/artifactId/revisionId
 * plus the current /workspace and revision documents to the evidence dir. This
 * baseline is compared against the post-restart state after CanvasCodex1
 * performs a controlled 3300 restart.
 *
 * Read-only: does NOT restart the server or mutate state.
 * Usage:  pnpm tsx scripts/a24-acceptance/freeze-restart-baseline.ts
 */

import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { A26Client, DEFAULT_CONFIG } from "./harness.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACT_DIR = join(HERE, "..", "..", "artifacts", "a24-acceptance");

const ARTIFACT_ID =
  process.env.A26_ARTIFACT_ID ?? "artifact:3d2725bfeaa84cf4f524686b";
const REVISION_ID =
  process.env.A26_REVISION_ID ?? "revision:3d2725bfeaa84cf4f524686b:1";

const now = () => new Date().toISOString();
const sha = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");

async function main(): Promise<void> {
  const client = new A26Client();
  const projectId = DEFAULT_CONFIG.projectId;

  const health = await client.health();
  if (!health.ok) throw new Error("server /health not ok before baseline freeze");

  const ws = await client.workspace();
  const rev = await client.revision(ARTIFACT_ID, REVISION_ID);

  const wsStr = JSON.stringify(ws.body ?? {});
  const artifactPresent = wsStr.includes(ARTIFACT_ID);
  const revisionOk =
    rev.ok && rev.body?.revision?.document?.kind === "diagram";

  if (!artifactPresent || !revisionOk) {
    throw new Error(
      `baseline preconditions not met: present=${artifactPresent} revisionOk=${revisionOk} (ws=${ws.status} rev=${rev.status})`,
    );
  }

  const baseline = {
    schema: "a24-acceptance/restart-baseline@1",
    frozenAt: now(),
    target: DEFAULT_CONFIG.baseUrl,
    ids: { projectId, artifactId: ARTIFACT_ID, revisionId: REVISION_ID },
    workspace: {
      status: ws.status,
      artifactPresent,
      hash: sha(ws.body),
      body: ws.body,
    },
    revision: {
      status: rev.status,
      revisionStatus: rev.body?.revision?.status ?? null,
      documentHash: sha(rev.body?.revision?.document),
      body: rev.body,
    },
  };

  await mkdir(ARTIFACT_DIR, { recursive: true });
  await writeFile(
    join(ARTIFACT_DIR, "restart-baseline.json"),
    JSON.stringify(baseline, null, 2),
    "utf8",
  );

  console.log("restart baseline ready");
  console.log(`projectId=${projectId}`);
  console.log(`artifactId=${ARTIFACT_ID}`);
  console.log(`revisionId=${REVISION_ID}`);
  console.log(`workspaceHash=${baseline.workspace.hash}`);
  console.log(`revisionDocumentHash=${baseline.revision.documentHash}`);
}

main().catch((err) => {
  console.error("baseline freeze failed:", (err as Error).message);
  process.exitCode = 1;
});
