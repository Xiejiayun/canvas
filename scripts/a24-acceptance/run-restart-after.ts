/**
 * Compare the explicitly selected kept diagram with this run's fresh baseline.
 * Does not restart the process or independently prove that a restart occurred.
 * Required settings and restart procedure: docs/EVIDENCE.md.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

import { A26Client } from "./harness.ts";
import { evidenceHash, readRestartBaseline, restartContext, workspaceContainsRevision } from "./restart-evidence.ts";

async function main(): Promise<void> {
  const context = restartContext();
  // Validate identities before any HTTP request; old or unrelated runs cannot pass.
  const baseline = await readRestartBaseline(context);
  const client = new A26Client(context.config);
  const health = await client.health();
  const workspace = await client.workspace();
  const revision = await client.revision(context.artifactId, context.revisionId);
  const workspaceHash = evidenceHash(workspace.body);
  const documentHash = evidenceHash(revision.body?.revision?.document);
  const checks = [
    { name: "health", ok: health.ok, detail: `status=${health.status}` },
    { name: "workspace-contains-selected-revision", ok: workspace.ok && workspaceContainsRevision(workspace.body, context), detail: `status=${workspace.status}` },
    { name: "workspace-hash-matches-baseline", ok: workspaceHash === baseline.workspace.hash, detail: `after=${workspaceHash} baseline=${baseline.workspace.hash}` },
    { name: "revision-readable", ok: revision.ok && revision.body?.revision?.document?.kind === "diagram", detail: `status=${revision.status}` },
    { name: "revision-remains-kept", ok: revision.body?.revision?.status === "kept", detail: `status=${revision.body?.revision?.status ?? "missing"}` },
    { name: "revision-document-hash-matches-baseline", ok: documentHash === baseline.revision.documentHash, detail: `after=${documentHash} baseline=${baseline.revision.documentHash}` },
  ];
  const generatedAt = new Date().toISOString();
  const bundle = {
    schema: "a26-acceptance/restart-after@2",
    label: "State comparison after an independently recorded test runtime restart",
    note: "This comparison does not independently establish that a process restart occurred.",
    runId: context.runId,
    generatedAt,
    baselineFrozenAt: baseline.frozenAt,
    target: baseline.target,
    ids: baseline.ids,
    summary: { total: checks.length, passed: checks.filter(check => check.ok).length, failed: checks.filter(check => !check.ok).length },
    checks,
  };
  const path = join(context.directory, `restart-after-${generatedAt.replace(/[:.]/g, "-")}.json`);
  await writeFile(path, JSON.stringify(bundle, null, 2), { encoding: "utf8", flag: "wx" });
  for (const check of checks) console.log(`${check.ok ? "PASS" : "FAIL"} ${check.name}: ${check.detail}`);
  console.log(`${bundle.summary.passed}/${checks.length} passed; evidence: ${path}`);
  if (checks.some(check => !check.ok)) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error("Restart comparison failed:", error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
