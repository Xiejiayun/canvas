/**
 * A26 acceptance — refresh + durable PostgreSQL rehydrate PRECONDITION evidence.
 *
 * Task #145. This is NOT yet actual runtime-restart proof — it establishes the
 * precondition that a kept Artifact is durably present in PostgreSQL and readable
 * after a client refresh, which is exactly the state a server restart rehydrates
 * from. The controlled-restart assertion (GET/workspace after a real 3300 restart)
 * is a separate follow-up coordinated with the Demo owner.
 *
 * It proves this by:
 *   1. generating a diagram Artifact via real HTTP (aerial-local),
 *   2. committing it with POST /drafts/:id/keep,
 *   3. refresh proof: a fresh /workspace + revision GET still return it,
 *   4. durability precondition: the row exists physically in PostgreSQL
 *      (read-only psql via `docker exec canvas-demo-postgres`), independent of
 *      the app process — the rehydrate source a restart would reload from.
 *
 * Does not restart the server or directly mutate the DB. Generation and Keep
 * do change the selected test project through the Product API.
 * Local evidence is written only under ignored output/a26-acceptance/.
 *
 * Usage:  pnpm tsx scripts/a24-acceptance/run-recovery.ts
 */

import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { A26Client, DEFAULT_CONFIG } from "./harness.ts";

const execFileAsync = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const ARTIFACT_DIR = join(HERE, "..", "..", "output", "a26-acceptance");

const PG_CONTAINER = process.env.A26_PG_CONTAINER ?? "canvas-demo-postgres";
const PG_USER = process.env.A26_PG_USER ?? "canvas";
const PG_DB = process.env.A26_PG_DB ?? "canvas";

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

const now = () => new Date().toISOString();
const runId = now().replace(/[:.]/g, "-");

/** Read-only scalar query against the demo Postgres via docker exec. */
async function pgScalar(sql: string): Promise<string> {
  const { stdout } = await execFileAsync("docker", [
    "exec",
    PG_CONTAINER,
    "psql",
    "-U",
    PG_USER,
    "-d",
    PG_DB,
    "-t",
    "-A",
    "-c",
    sql,
  ]);
  return stdout.trim();
}

async function main(): Promise<void> {
  const client = new A26Client();
  const checks: Check[] = [];

  const health = await client.health();
  checks.push({ name: "health", ok: health.ok, detail: `status=${health.status}` });
  if (!health.ok) {
    await emit(checks, "server /health not ok");
    process.exitCode = 1;
    return;
  }

  // 1. Generate a diagram artifact (real LLM).
  const gen = await client.generate({
    idempotencyKey: `c2-recovery-${runId}`,
    intent:
      "System architecture for a durable ledger service: ingest API, append-only log, snapshot store, and a read projection",
    kind: "architecture",
  });
  const draft = gen.body?.drafts?.[0];
  const artifactId = draft?.artifact?.artifactId;
  const revisionId = draft?.revision?.revisionId;
  checks.push({
    name: "generate:diagram",
    ok: gen.ok && !!artifactId && !!revisionId,
    detail: `status=${gen.status} provider=${gen.body?.generation?.provider} artifact=${artifactId}`,
  });
  if (!artifactId || !revisionId) {
    await emit(checks, "generation did not yield an artifact/revision");
    process.exitCode = 1;
    return;
  }

  // 2. Commit the draft (keep). Draft is persisted regardless; keep pins it on
  //    the board and flips the revision to a non-draft status.
  const kept = await client.keep(revisionId);
  checks.push({
    name: "keep:draft",
    ok: kept.ok,
    detail: `status=${kept.status}`,
  });

  // 3a. Refresh proof — a fresh workspace fetch (new HTTP connection, as a client
  //     reload would issue) still returns the artifact's element.
  const ws = await client.workspace();
  const wsBody = JSON.stringify(ws.body ?? {});
  checks.push({
    name: "refresh:workspace-contains-artifact",
    ok: ws.ok && wsBody.includes(artifactId),
    detail: `status=${ws.status} present=${wsBody.includes(artifactId)}`,
  });

  // 3b. Revision fetch after keep returns the committed revision document.
  const rev = await client.revision(artifactId, revisionId);
  checks.push({
    name: "refresh:revision-readable",
    ok: rev.ok && rev.body?.revision?.document?.kind === "diagram",
    detail: `status=${rev.status} status=${rev.body?.revision?.status ?? "?"}`,
  });

  // 4. Durability proof — the artifact + revision rows physically exist in
  //    PostgreSQL. This is what survives a server process restart: on restart the
  //    runtime rehydrates board/artifacts from these tables. We assert against the
  //    live DB read-only so we do not disrupt the shared Demo server.
  try {
    const artifactRows = await pgScalar(
      `select count(*) from prototype_artifact where artifact_id = '${artifactId}';`,
    );
    checks.push({
      name: "postgres:artifact-row-persisted (rehydrate-precondition)",
      ok: Number(artifactRows) >= 1,
      detail: `rows=${artifactRows} table=prototype_artifact`,
    });

    const revisionRows = await pgScalar(
      `select count(*) from prototype_artifact_revision where revision_id = '${revisionId}';`,
    );
    checks.push({
      name: "postgres:revision-row-persisted",
      ok: Number(revisionRows) >= 1,
      detail: `rows=${revisionRows} table=prototype_artifact_revision`,
    });

    // Board head references the kept element (recovery entry point on restart).
    const boardHead = await pgScalar(
      `select count(*) from board_snapshot where document::text like '%${artifactId}%';`,
    );
    checks.push({
      name: "postgres:board-snapshot-references-artifact",
      ok: Number(boardHead) >= 1,
      detail: `matching-snapshots=${boardHead}`,
    });
  } catch (err) {
    checks.push({
      name: "postgres:read",
      ok: false,
      detail: `docker/psql read failed: ${(err as Error).message.slice(0, 160)}`,
    });
  }

  await emit(checks);
  if (checks.some((c) => !c.ok)) process.exitCode = 1;
}

async function emit(checks: Check[], aborted?: string): Promise<void> {
  await mkdir(ARTIFACT_DIR, { recursive: true });
  const bundle = {
    schema: "a24-acceptance/rehydrate-precondition@1",
    label: "refresh + durable PostgreSQL rehydrate precondition evidence",
    note: "Not actual runtime-restart proof; controlled-restart assertion is a separate follow-up.",
    runId,
    generatedAt: now(),
    config: { ...DEFAULT_CONFIG, pgContainer: PG_CONTAINER, pgDb: PG_DB },
    summary: {
      total: checks.length,
      passed: checks.filter((c) => c.ok).length,
      failed: checks.filter((c) => !c.ok).length,
      aborted: aborted ?? null,
    },
    checks,
  };
  const body = JSON.stringify(bundle, null, 2);
  await writeFile(join(ARTIFACT_DIR, `recovery-${runId}.json`), body, "utf8");
  await writeFile(join(ARTIFACT_DIR, "recovery-latest.json"), body, "utf8");

  console.log(`\nA26 refresh + PostgreSQL rehydrate PRECONDITION evidence  run=${runId}`);
  console.log(`target=${DEFAULT_CONFIG.baseUrl}  pg=${PG_CONTAINER}/${PG_DB}`);
  if (aborted) console.log(`ABORTED: ${aborted}`);
  for (const c of checks) {
    console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}  —  ${c.detail}`);
  }
  console.log(`\n${bundle.summary.passed}/${bundle.summary.total} passed`);
}

main().catch((err) => {
  console.error("recovery harness crashed:", err);
  process.exitCode = 1;
});
