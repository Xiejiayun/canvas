/**
 * Capture a fresh, read-only baseline for an explicitly selected kept diagram.
 * Required settings and restart procedure: docs/EVIDENCE.md.
 * Evidence stays in ignored output/a26-acceptance/<A26_RESTART_RUN_ID>/.
 */
import { A26Client } from "./harness.ts";
import { createRestartBaseline, restartContext, workspaceContainsRevision, writeRestartBaseline } from "./restart-evidence.ts";

async function main(): Promise<void> {
  const context = restartContext();
  const client = new A26Client(context.config);
  const health = await client.health();
  if (!health.ok) throw new Error("server /health not ok before baseline capture");

  const workspace = await client.workspace();
  const revision = await client.revision(context.artifactId, context.revisionId);
  const artifactPresent = workspaceContainsRevision(workspace.body, context);
  if (!workspace.ok || !artifactPresent || !revision.ok
    || revision.body?.revision?.document?.kind !== "diagram"
    || revision.body?.revision?.status !== "kept") {
    throw new Error(`Baseline requires a readable workspace and the selected kept diagram (workspace=${workspace.status}, revision=${revision.status})`);
  }

  const baseline = createRestartBaseline(context, workspace.body, revision.body.revision.document);
  await writeRestartBaseline(context, baseline);
  console.log(`Restart baseline ready: ${context.baselinePath}`);
  console.log("Record and perform the test runtime restart separately, then run run-restart-after.ts with the same settings.");
}

main().catch((error: unknown) => {
  console.error("Baseline capture failed:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
