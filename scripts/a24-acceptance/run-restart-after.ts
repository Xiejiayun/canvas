/**
 * A26 acceptance — restart-AFTER proof (actual runtime restart evidence).
 *
 * Task #145, final step. CanvasCodex1 performed a controlled 3300 restart
 * (old PID stopped, new PID now listening, PostgreSQL container/data NOT
 * rebuilt). This script re-fetches /workspace and the revision for the SAME
 * kept artifact that was frozen pre-restart, and asserts the runtime rehydrated
 * identical state from PostgreSQL:
 *
 *   - workspace GET still returns the artifact element (present)
 *   - revision GET still returns the committed diagram document
 *   - revision status is still "kept" (lineage preserved)
 *   - revision-document hash matches the frozen pre-restart baseline
 *
 * Read-only: does NOT restart the server or mutate state. Compares against
 * artifacts/a24-acceptance/restart-baseline.json.
 *
 * Usage:  pnpm tsx scripts/a24-acceptance/run-restart-after.ts
 */

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { A26Client } from "./harness.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACT_DIR = join(HERE, "..", "..", "artifacts", "a24-acceptance");

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const now = () => new Date().toISOString();
const runId = now().replace(/[:.]/g, "-");
const sha = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");

async function main(): Promise<void> {
  const checks: Check[] = [];

  const baselineRaw = await readFile(
    join(ARTIFACT_DIR, "restart-baseline.json"),
    "utf8",
  );
  const baseline = JSON.parse(baselineRaw);
  const { projectId, artifactId, revisionId } = baseline.ids;

  const client = new A26Client();

  const health = await client.health();
  checks.push({
    name: "restart-after:health",
    ok: health.ok,
    detail: `status=${health.status}`,
  });

  // Workspace still contains the kept artifact (rehydrated from PostgreSQL).
  const ws = await client.workspace();
  const wsStr = JSON.stringify(ws.body ?? {});
  const artifactPresent = wsStr.includes(artifactId);
  const wsHash = sha(ws.body);
  checks.push({
    name: "restart-after:workspace-contains-artifact",
    ok: ws.ok && artifactPresent,
    detail: `status=${ws.status} present=${artifactPresent}`,
  });
  checks.push({
    name: "restart-after:workspace-hash-matches-baseline",
    ok: wsHash === baseline.workspace.hash,
    detail:
      wsHash === baseline.workspace.hash
        ? `hash=${wsHash.slice(0, 12)}… (identical)`
        : `after=${wsHash.slice(0, 12)}… baseline=${String(
            baseline.workspace.hash,
          ).slice(0, 12)}… (differ)`,
  });

  // Revision still readable, still a diagram, still kept, doc hash identical.
  const rev = await client.revision(artifactId, revisionId);
  const revStatus = rev.body?.revision?.status ?? null;
  const docKind = rev.body?.revision?.document?.kind ?? null;
  const docHash = sha(rev.body?.revision?.document);
  checks.push({
    name: "restart-after:revision-readable",
    ok: rev.ok && docKind === "diagram",
    detail: `status=${rev.status} kind=${docKind}`,
  });
  checks.push({
    name: "restart-after:revision-status-kept (lineage preserved)",
    ok: revStatus === baseline.revision.revisionStatus,
    detail: `after=${revStatus} baseline=${baseline.revision.revisionStatus}`,
  });
  checks.push({
    name: "restart-after:revision-document-hash-matches-baseline",
    ok: docHash === baseline.revision.documentHash,
    detail:
      docHash === baseline.revision.documentHash
        ? `hash=${docHash.slice(0, 12)}… (identical)`
        : `after=${docHash.slice(0, 12)}… baseline=${String(
            baseline.revision.documentHash,
          ).slice(0, 12)}… (differ)`,
  });

  await emit({
    checks,
    ids: { projectId, artifactId, revisionId },
    baselineFrozenAt: baseline.frozenAt,
    observed: { workspaceHash: wsHash, revisionDocumentHash: docHash, revStatus },
  });

  if (checks.some((c) => !c.ok)) process.exitCode = 1;
}

async function emit(payload: {
  checks: Check[];
  ids: Record<string, string>;
  baselineFrozenAt: string;
  observed: Record<string, unknown>;
}): Promise<void> {
  await mkdir(ARTIFACT_DIR, { recursive: true });
  const bundle = {
    schema: "a24-acceptance/restart-after@1",
    label: "actual runtime-restart proof (post controlled 3300 restart)",
    runId,
    generatedAt: now(),
    baselineFrozenAt: payload.baselineFrozenAt,
    ids: payload.ids,
    observed: payload.observed,
    summary: {
      total: payload.checks.length,
      passed: payload.checks.filter((c) => c.ok).length,
      failed: payload.checks.filter((c) => !c.ok).length,
    },
    checks: payload.checks,
  };
  const body = JSON.stringify(bundle, null, 2);
  await writeFile(join(ARTIFACT_DIR, `restart-after-${runId}.json`), body, "utf8");
  await writeFile(join(ARTIFACT_DIR, "restart-after-latest.json"), body, "utf8");

  console.log(`\nA26 restart-AFTER proof  run=${runId}`);
  for (const c of payload.checks) {
    console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}  —  ${c.detail}`);
  }
  console.log(
    `\n${bundle.summary.passed}/${bundle.summary.total} passed  →  restart-after-latest.json`,
  );
}

main().catch((err) => {
  console.error("restart-after harness crashed:", (err as Error).message);
  process.exitCode = 1;
});
