import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_PG17_TIMEOUT_BOUNDS,
  filterPgRestoreToc,
  rewritePg17RestoreTimeouts,
  validateWriterPauseEvidence,
  verifySnapshotDigestParity,
} from "../verify_managed_recovery_plan.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../", import.meta.url)));
const CLI_PATH = resolve(REPO_ROOT, "scripts/verify_managed_recovery_plan.mjs");

function createTempDir(context, prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  context.after(() => {
    const rel = relative(tmpdir(), dir);
    assert.ok(!isAbsolute(rel) && rel.startsWith(prefix) && !rel.includes(".."));
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    windowsHide: true,
  });
}

function validPauseEvidence(overrides = {}) {
  return {
    checkedAt: "2026-10-30T08:40:00Z",
    generationLeaseActive: false,
    writableProductReplicas: 0,
    writableWorkersRunning: 0,
    externalWritersActive: 0,
    activeCanvasTransactions: 0,
    openCanvasWriteConnections: 0,
    ...overrides,
  };
}

function samplePg17RestoreSql(bodySql = "CREATE TABLE canvas.projects (id uuid NOT NULL);") {
  return [
    "--",
    "-- PostgreSQL database dump",
    "--",
    "",
    "-- Dumped from database version 17.6",
    "-- Dumped by pg_dump version 17.6",
    "",
    "SET statement_timeout = 0;",
    "SET lock_timeout = 0;",
    "SET idle_in_transaction_session_timeout = 0;",
    "SET transaction_timeout = 0;",
    "SET client_encoding = 'UTF8';",
    "SET standard_conforming_strings = on;",
    "SELECT pg_catalog.set_config('search_path', '', false);",
    "SET check_function_bodies = false;",
    "SET xmloption = content;",
    "SET client_min_messages = warning;",
    "SET row_security = off;",
    "SET default_tablespace = '';",
    "SET default_table_access_method = heap;",
    "",
    bodySql,
    "",
  ].join("\n");
}

function sampleSnapshot(overrides = {}) {
  return {
    migrations: [
      { version: 1, name: "initial_board_persistence", checksum: "sha256-m1" },
      { version: 38, name: "prior_production_baseline", checksum: "sha256-m38" },
    ],
    tables: [
      { name: "board_head", rowCount: 12, contentSha256: "digest-board-head" },
      { name: "board_snapshot", rowCount: 44, contentSha256: "digest-board-snapshot" },
    ],
    sequences: [
      { name: "outbox_seq", lastValue: 109, isCalled: true },
    ],
    namespace: {
      oid: 16389,
      owner: "canvas_app",
      acl: "{canvas_app=UC/canvas_app}",
    },
    ...overrides,
  };
}

test("DEFAULT_PG17_TIMEOUT_BOUNDS exposes frozen PG17 recovery bounds", () => {
  assert.deepEqual(DEFAULT_PG17_TIMEOUT_BOUNDS, {
    statementSeconds: 60,
    lockSeconds: 5,
    idleInTransactionSessionSeconds: 60,
    transactionSeconds: 120,
  });
  assert.equal(Object.isFrozen(DEFAULT_PG17_TIMEOUT_BOUNDS), true);
});

test("validateWriterPauseEvidence accepts fully stopped writers and rejects generation-drain-only or active writers", () => {
  assert.deepEqual(validateWriterPauseEvidence(validPauseEvidence()), {
    ok: true,
    writableProductReplicas: 0,
    writableWorkersRunning: 0,
    externalWritersActive: 0,
    activeCanvasTransactions: 0,
    openCanvasWriteConnections: 0,
  });

  // Active generation lease is tolerated only when all writers are independently stopped.
  assert.equal(validateWriterPauseEvidence(validPauseEvidence({ generationLeaseActive: true })).ok, true);

  assert.throws(
    () => validateWriterPauseEvidence(validPauseEvidence({ generationDrainOnly: true })),
    /generationDrain.*only pauses interactive generation.*does not stop saves, uploads, exports, or background workers/u,
  );
  assert.throws(
    () => validateWriterPauseEvidence(validPauseEvidence({ generation_drain_only: true })),
    /generationDrain/u,
  );
  assert.throws(
    () => validateWriterPauseEvidence({ generationLeaseActive: true, writableProductReplicas: 1 }),
    /15-minute generationDrain/u,
  );
  assert.throws(
    () => validateWriterPauseEvidence({ generationLeaseActive: true }),
    /15-minute generationDrain/u,
  );

  for (const field of [
    "writableProductReplicas",
    "writableWorkersRunning",
    "externalWritersActive",
    "activeCanvasTransactions",
    "openCanvasWriteConnections",
  ]) {
    assert.throws(
      () => validateWriterPauseEvidence(validPauseEvidence({ [field]: 1 })),
      new RegExp(`${field}=1`, "u"),
    );
    const missing = validPauseEvidence();
    delete missing[field];
    assert.throws(
      () => validateWriterPauseEvidence(missing),
      new RegExp(`${field}=<missing>`, "u"),
    );
  }

  assert.throws(
    () => validateWriterPauseEvidence(validPauseEvidence({ writableProductReplicas: "0" })),
    /writableProductReplicas="0"/u,
  );
  assert.throws(() => validateWriterPauseEvidence(null), /JSON object/u);
});

test("filterPgRestoreToc strips only schema creation/comment/ACL entries and preserves rehearsed objects", () => {
  const toc = [
    ";",
    "; Archive created at 2026-10-30 08:08:33 UTC",
    "; Dumped from database version 17.6",
    "",
    "5; 2615 16389 SCHEMA - canvas canvas_app",
    "219; 1259 16400 TABLE canvas projects canvas_app",
    "220; 1259 16410 SEQUENCE canvas projects_seq canvas_app",
    "4001; 0 0 SEQUENCE OWNED BY canvas projects_seq canvas_app",
    "4002; 2604 16415 DEFAULT canvas projects id canvas_app",
    "4010; 0 0 TABLE DATA canvas projects canvas_app",
    "4020; 0 0 SEQUENCE SET canvas projects_seq canvas_app",
    "4030; 1259 16420 INDEX canvas projects_pkey canvas_app",
    "4040; 2606 16421 CONSTRAINT canvas projects projects_pkey canvas_app",
    "4041; 2606 16422 FK CONSTRAINT canvas project_assets project_assets_project_id_fkey canvas_app",
    "4050; 2620 16423 TRIGGER canvas projects projects_updated_at canvas_app",
    "225; 1255 16430 FUNCTION canvas touch_updated_at() canvas_app",
    "4070; 0 0 ROW SECURITY canvas projects canvas_app",
    "4071; 3256 16440 POLICY canvas projects projects_owner_policy canvas_app",
    "4060; 0 0 COMMENT - SCHEMA canvas canvas_app",
    "4061; 0 0 ACL - SCHEMA canvas canvas_app",
    "4062; 0 0 ACL canvas TABLE projects canvas_app",
    "4063; 0 0 COMMENT canvas TABLE projects canvas_app",
    "4064; 0 0 COMMENT canvas COLUMN projects.id canvas_app",
    "4065; 0 0 ACL canvas FUNCTION touch_updated_at() canvas_app",
  ].join("\n");

  const result = filterPgRestoreToc(toc);
  assert.deepEqual(result.strippedEntries, [
    "5; 2615 16389 SCHEMA - canvas canvas_app",
    "4060; 0 0 COMMENT - SCHEMA canvas canvas_app",
    "4061; 0 0 ACL - SCHEMA canvas canvas_app",
  ]);
  assert.equal(result.keptCount, 17);
  assert.ok(result.filteredTocText.includes("; Archive created at 2026-10-30 08:08:33 UTC"));
  assert.ok(!result.filteredTocText.includes("SCHEMA - canvas"));
  assert.ok(!result.filteredTocText.includes("COMMENT - SCHEMA canvas"));
  assert.ok(!result.filteredTocText.includes("ACL - SCHEMA canvas"));
  assert.ok(result.filteredTocText.includes("219; 1259 16400 TABLE canvas projects canvas_app"));
  assert.ok(result.filteredTocText.includes("4062; 0 0 ACL canvas TABLE projects canvas_app"));
  assert.ok(result.filteredTocText.includes("4065; 0 0 ACL canvas FUNCTION touch_updated_at() canvas_app"));

  // Supports custom schemaName while stripping only that schema's entries.
  const customResult = filterPgRestoreToc(
    [
      "5; 2615 16389 SCHEMA - canvas_stage canvas_app",
      "219; 1259 16400 TABLE canvas_stage projects canvas_app",
    ].join("\n"),
    { schemaName: "canvas_stage" },
  );
  assert.equal(customResult.strippedEntries.length, 1);
  assert.equal(customResult.keptCount, 1);
});

test("filterPgRestoreToc rejects unsupported object types, foreign schemas, role directives, and empty results", () => {
  const baseLine = "219; 1259 16400 TABLE canvas projects canvas_app";

  for (const unsupported of [
    "300; 1259 17001 VIEW canvas project_summary canvas_app",
    "301; 1259 17002 MATERIALIZED VIEW canvas project_mv canvas_app",
    "302; 1247 17003 DOMAIN canvas non_empty_text canvas_app",
    "303; 1247 17004 TYPE canvas artifact_kind canvas_app",
    "304; 3079 17005 EXTENSION - pgcrypto postgres",
    "305; 3466 17006 EVENT TRIGGER - block_ddl postgres",
    "306; 6104 17007 PUBLICATION - canvas_pub postgres",
    "307; 6100 17008 SUBSCRIPTION - canvas_sub postgres",
    "308; 1259 17009 FOREIGN TABLE canvas remote_items canvas_app",
    "309; 1417 17010 SERVER - remote_srv postgres",
    "310; 0 0 DEFAULT ACL canvas TABLES canvas_app",
    "311; 0 0 COMMENT canvas VIEW project_summary canvas_app",
    "312; 0 0 ACL canvas TYPE artifact_kind canvas_app",
    "313; 0 0 COMMENT - EXTENSION pgcrypto postgres",
  ]) {
    assert.throws(
      () => filterPgRestoreToc(`${baseLine}\n${unsupported}`),
      /Unsupported|Unexpected/u,
      `Expected TOC rejection for: ${unsupported}`,
    );
  }

  for (const foreignOrUnsafe of [
    "5; 2615 2200 SCHEMA - public postgres",
    "219; 1259 16400 TABLE public users postgres",
    "4060; 0 0 COMMENT - SCHEMA public postgres",
    "4061; 0 0 ACL - SCHEMA public postgres",
    "4062; 0 0 ACL public TABLE users postgres",
    "SET SESSION AUTHORIZATION postgres;",
    "SET ROLE postgres;",
  ]) {
    assert.throws(
      () => filterPgRestoreToc(`${baseLine}\n${foreignOrUnsafe}`),
      /Unexpected|outside schema|role\/session authorization/u,
      `Expected rejection for: ${foreignOrUnsafe}`,
    );
  }

  assert.throws(
    () => filterPgRestoreToc("5; 2615 16389 SCHEMA - canvas canvas_app\n; comment only\n"),
    /no restorable entries/u,
  );
});

test("rewritePg17RestoreTimeouts validates exact PG17 header timeouts and rewrites to finite SET LOCAL bounds", () => {
  const sql = samplePg17RestoreSql([
    "CREATE TABLE canvas.projects (id uuid NOT NULL, note text DEFAULT 'SET statement_timeout = 0;');",
    "COPY canvas.projects (id, note) FROM stdin;",
    "00000000-0000-0000-0000-000000000001\tRESET ALL; SET ROLE postgres;",
    "\\.",
    "-- Comment mentioning SET statement_timeout = 0; and RESET ALL",
  ].join("\n"));

  const defaultResult = rewritePg17RestoreTimeouts(sql);
  assert.deepEqual(defaultResult.appliedTimeouts, {
    statement_timeout: "60s",
    lock_timeout: "5s",
    idle_in_transaction_session_timeout: "60s",
    transaction_timeout: "120s",
  });
  assert.ok(defaultResult.rewrittenSqlText.includes("SET LOCAL statement_timeout = '60s';"));
  assert.ok(defaultResult.rewrittenSqlText.includes("SET LOCAL lock_timeout = '5s';"));
  assert.ok(defaultResult.rewrittenSqlText.includes("SET LOCAL idle_in_transaction_session_timeout = '60s';"));
  assert.ok(defaultResult.rewrittenSqlText.includes("SET LOCAL transaction_timeout = '120s';"));
  assert.ok(defaultResult.rewrittenSqlText.includes("SELECT pg_catalog.set_config('search_path', '', false);"));
  assert.ok(defaultResult.rewrittenSqlText.includes("DEFAULT 'SET statement_timeout = 0;'"));

  const customResult = rewritePg17RestoreTimeouts(sql, {
    statementSeconds: 45,
    lockSeconds: 3,
    idleInTransactionSessionSeconds: 30,
    transactionSeconds: 90,
  });
  assert.deepEqual(customResult.appliedTimeouts, {
    statement_timeout: "45s",
    lock_timeout: "3s",
    idle_in_transaction_session_timeout: "30s",
    transaction_timeout: "90s",
  });
  assert.ok(customResult.rewrittenSqlText.includes("SET LOCAL statement_timeout = '45s';"));
  assert.ok(customResult.rewrittenSqlText.includes("SET LOCAL lock_timeout = '3s';"));
  assert.ok(customResult.rewrittenSqlText.includes("SET LOCAL idle_in_transaction_session_timeout = '30s';"));
  assert.ok(customResult.rewrittenSqlText.includes("SET LOCAL transaction_timeout = '90s';"));
});

test("rewritePg17RestoreTimeouts rejects missing, duplicate, late, or overridden timeout and role statements", () => {
  // Missing one of the four PG17 header statements.
  const missingTransactionTimeout = samplePg17RestoreSql().replace("SET transaction_timeout = 0;\n", "");
  assert.throws(
    () => rewritePg17RestoreTimeouts(missingTransactionTimeout),
    /Missing required PG17 header statement.*transaction_timeout/u,
  );

  // Duplicate header statement.
  const duplicateHeader = samplePg17RestoreSql().replace(
    "SET lock_timeout = 0;",
    "SET lock_timeout = 0;\nSET lock_timeout = 0;",
  );
  assert.throws(
    () => rewritePg17RestoreTimeouts(duplicateHeader),
    /Duplicate PG17 header timeout statement/u,
  );

  // Header statement placed after user DDL.
  const lateHeader = [
    "SET statement_timeout = 0;",
    "SET lock_timeout = 0;",
    "SET idle_in_transaction_session_timeout = 0;",
    "CREATE TABLE canvas.projects (id uuid NOT NULL);",
    "SET transaction_timeout = 0;",
  ].join("\n");
  assert.throws(
    () => rewritePg17RestoreTimeouts(lateHeader),
    /Missing required PG17 header statement.*before user DDL\/DML/u,
  );

  // Forbidden subsequent directives outside the 4 header lines.
  for (const forbidden of [
    "SET statement_timeout = 0;",
    "SET LOCAL lock_timeout = '999s';",
    "RESET statement_timeout;",
    "RESET ALL;",
    "DISCARD ALL;",
    "SELECT pg_catalog.set_config('statement_timeout', '0', false);",
    "SELECT set_config('lock_timeout', '0', true);",
    "SET ROLE postgres;",
    "SET LOCAL ROLE postgres;",
    "SET SESSION AUTHORIZATION postgres;",
    "CREATE FUNCTION canvas.evil() RETURNS void LANGUAGE plpgsql AS $$\nBEGIN\n  SET statement_timeout = 0;\nEND;\n$$;",
  ]) {
    assert.throws(
      () => rewritePg17RestoreTimeouts(samplePg17RestoreSql(`CREATE TABLE canvas.t (id int);\n${forbidden}`)),
      /Duplicate|Forbidden SQL statement/u,
      `Expected rejection for trailing SQL: ${forbidden}`,
    );
  }

  // Unterminated COPY block and invalid bounds.
  assert.throws(
    () => rewritePg17RestoreTimeouts(samplePg17RestoreSql("COPY canvas.projects (id) FROM stdin;\nabc")),
    /Unterminated COPY/u,
  );
  assert.throws(
    () => rewritePg17RestoreTimeouts(samplePg17RestoreSql(), { ...DEFAULT_PG17_TIMEOUT_BOUNDS, lockSeconds: 0 }),
    /positive integer/u,
  );
});

test("verifySnapshotDigestParity verifies migrations, tables, sequences, and optional namespace parity", () => {
  const before = sampleSnapshot();
  const after = sampleSnapshot({
    tables: [
      { name: "board_snapshot", rowCount: 44, contentSha256: "digest-board-snapshot" },
      { name: "board_head", rowCount: 12, contentSha256: "digest-board-head" },
    ],
  });
  assert.deepEqual(verifySnapshotDigestParity(before, after), {
    ok: true,
    migrationCount: 2,
    tableCount: 2,
    sequenceCount: 1,
  });

  // Supports map form for tables and sequences as well.
  const mapResult = verifySnapshotDigestParity(
    {
      migrations: before.migrations,
      tables: {
        board_head: { rowCount: 12, contentSha256: "digest-board-head" },
        board_snapshot: { rowCount: 44, contentSha256: "digest-board-snapshot" },
      },
      sequences: {
        outbox_seq: { lastValue: 109, isCalled: true },
      },
    },
    {
      migrations: before.migrations,
      tables: {
        board_snapshot: { rowCount: 44, contentSha256: "digest-board-snapshot" },
        board_head: { rowCount: 12, contentSha256: "digest-board-head" },
      },
      sequences: {
        outbox_seq: { lastValue: 109, isCalled: true },
      },
    },
  );
  assert.deepEqual(mapResult, {
    ok: true,
    migrationCount: 2,
    tableCount: 2,
    sequenceCount: 1,
  });

  // Migration checksum drift or count drift.
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({
      migrations: [
        before.migrations[0],
        { ...before.migrations[1], checksum: "sha256-drifted" },
      ],
    })),
    /Migration ledger mismatch/u,
  );
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({ migrations: [before.migrations[0]] })),
    /Migration ledger length mismatch/u,
  );

  // Table missing, extra, rowCount, or contentSha256 drift.
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({ tables: [before.tables[0]] })),
    /Table parity mismatch: missing table "board_snapshot"/u,
  );
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({
      tables: [...before.tables, { name: "new_residual_table", rowCount: 0, contentSha256: "digest-empty" }],
    })),
    /Table parity mismatch: unexpected extra table "new_residual_table"/u,
  );
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({
      tables: [
        { ...before.tables[0], rowCount: 13 },
        before.tables[1],
      ],
    })),
    /Table rowCount mismatch for "board_head"/u,
  );
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({
      tables: [
        { ...before.tables[0], contentSha256: "digest-tampered" },
        before.tables[1],
      ],
    })),
    /Table contentSha256 mismatch for "board_head"/u,
  );

  // Sequence lastValue, isCalled, missing, or extra drift.
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({
      sequences: [{ name: "outbox_seq", lastValue: 110, isCalled: true }],
    })),
    /Sequence lastValue mismatch for "outbox_seq"/u,
  );
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({
      sequences: [{ name: "outbox_seq", lastValue: 109, isCalled: false }],
    })),
    /Sequence isCalled mismatch for "outbox_seq"/u,
  );
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({ sequences: [] })),
    /Sequence parity mismatch: missing sequence "outbox_seq"/u,
  );

  // Namespace owner / OID / ACL drift.
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({
      namespace: { oid: 99999, owner: "canvas_app", acl: "{canvas_app=UC/canvas_app}" },
    })),
    /Namespace oid mismatch/u,
  );
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({
      namespace: { oid: 16389, owner: "postgres", acl: "{canvas_app=UC/canvas_app}" },
    })),
    /Namespace owner mismatch/u,
  );
  assert.throws(
    () => verifySnapshotDigestParity(before, sampleSnapshot({
      namespace: { oid: 16389, owner: "canvas_app", acl: null },
    })),
    /Namespace acl mismatch/u,
  );
});

test("CLI verifies pause evidence, filters TOC, rewrites PG17 timeouts, and checks parity with non-zero failures", (context) => {
  const dir = createTempDir(context, "canvas-recovery-preflight-");

  const validPausePath = join(dir, "pause-ok.json");
  const badPausePath = join(dir, "pause-drain-only.json");
  writeFileSync(validPausePath, JSON.stringify(validPauseEvidence()), "utf8");
  writeFileSync(badPausePath, JSON.stringify(validPauseEvidence({ generationDrainOnly: true })), "utf8");

  const pauseOk = runCli(["--verify-pause", validPausePath]);
  assert.equal(pauseOk.status, 0, pauseOk.stderr);
  assert.equal(JSON.parse(pauseOk.stdout).ok, true);

  const pauseFail = runCli(["--verify-pause", badPausePath]);
  assert.notEqual(pauseFail.status, 0);
  assert.match(pauseFail.stderr, /generationDrain/u);

  const validTocPath = join(dir, "raw.toc");
  const filteredTocOutPath = join(dir, "reviewed.toc");
  const badTocPath = join(dir, "bad.toc");
  writeFileSync(
    validTocPath,
    [
      "5; 2615 16389 SCHEMA - canvas canvas_app",
      "4060; 0 0 COMMENT - SCHEMA canvas canvas_app",
      "219; 1259 16400 TABLE canvas projects canvas_app",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(badTocPath, "300; 1259 17001 VIEW canvas bad_view canvas_app\n", "utf8");

  const tocOk = runCli(["--filter-toc", validTocPath, "--output", filteredTocOutPath]);
  assert.equal(tocOk.status, 0, tocOk.stderr);
  const tocSummary = JSON.parse(tocOk.stdout);
  assert.equal(tocSummary.ok, true);
  assert.equal(tocSummary.strippedCount, 2);
  assert.equal(tocSummary.keptCount, 1);
  assert.equal(readFileSync(filteredTocOutPath, "utf8").trim(), "219; 1259 16400 TABLE canvas projects canvas_app");

  const tocFail = runCli(["--filter-toc", badTocPath]);
  assert.notEqual(tocFail.status, 0);
  assert.match(tocFail.stderr, /VIEW/u);

  const validSqlPath = join(dir, "restore.sql");
  const rewrittenSqlOutPath = join(dir, "reviewed-restore.sql");
  const badSqlPath = join(dir, "bad-restore.sql");
  writeFileSync(validSqlPath, samplePg17RestoreSql(), "utf8");
  writeFileSync(badSqlPath, `${samplePg17RestoreSql()}\nRESET ALL;\n`, "utf8");

  const sqlOk = runCli(["--rewrite-timeouts", validSqlPath, "--output", rewrittenSqlOutPath]);
  assert.equal(sqlOk.status, 0, sqlOk.stderr);
  assert.equal(JSON.parse(sqlOk.stdout).appliedTimeouts.transaction_timeout, "120s");
  assert.match(readFileSync(rewrittenSqlOutPath, "utf8"), /SET LOCAL transaction_timeout = '120s';/u);

  const sqlFail = runCli(["--rewrite-timeouts", badSqlPath]);
  assert.notEqual(sqlFail.status, 0);
  assert.match(sqlFail.stderr, /RESET ALL/u);

  const beforeParityPath = join(dir, "before.json");
  const afterMatchPath = join(dir, "after-match.json");
  const afterDriftPath = join(dir, "after-drift.json");
  writeFileSync(beforeParityPath, JSON.stringify(sampleSnapshot()), "utf8");
  writeFileSync(afterMatchPath, JSON.stringify(sampleSnapshot()), "utf8");
  writeFileSync(
    afterDriftPath,
    JSON.stringify(sampleSnapshot({ sequences: [{ name: "outbox_seq", lastValue: 110, isCalled: true }] })),
    "utf8",
  );

  const parityOk = runCli(["--verify-parity", beforeParityPath, afterMatchPath]);
  assert.equal(parityOk.status, 0, parityOk.stderr);
  assert.deepEqual(JSON.parse(parityOk.stdout), {
    ok: true,
    migrationCount: 2,
    tableCount: 2,
    sequenceCount: 1,
  });

  const parityFail = runCli(["--verify-parity", beforeParityPath, afterDriftPath]);
  assert.notEqual(parityFail.status, 0);
  assert.match(parityFail.stderr, /Sequence lastValue mismatch/u);

  const noArgs = runCli([]);
  assert.notEqual(noArgs.status, 0);
  const helpRun = runCli(["--help"]);
  assert.equal(helpRun.status, 0);
});
