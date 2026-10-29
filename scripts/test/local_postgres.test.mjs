import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import process from "node:process";
import test from "node:test";
import { loadLocalPostgresState, localPostgresConfig, localPostgresPaths, POSTGRES_PACKAGE_VERSION, POSTGRES_VERSION, readOwnedPostgresPid, validateLocalPostgresState, verifyServerIdentity } from "../local_postgres.mjs";

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "canvas-postgres-control-test-")));
  t.after(() => {
    const target = relative(realpathSync(tmpdir()), root);
    assert.ok(!isAbsolute(target) && target.startsWith("canvas-postgres-control-test-") && !target.includes(".."));
    rmSync(root, { recursive: true, force: true });
  });
  const paths = localPostgresPaths(root);
  const state = { schema: "canvas-local-postgres/v1", root, data: paths.data, version: POSTGRES_VERSION, packageVersion: POSTGRES_PACKAGE_VERSION, clusterId: "e5bf7006-ae1d-468e-979b-d62313a0c861", username: "canvas_local_0123456789ab", password: "a".repeat(64), port: 58427, phase: "ready" };
  state.adminUrl = `postgresql://${state.username}:${state.password}@127.0.0.1:${state.port}/postgres`;
  mkdirSync(paths.data, { recursive: true });
  writeFileSync(paths.state, JSON.stringify(state));
  writeFileSync(paths.marker, JSON.stringify({ schema: state.schema, root, clusterId: state.clusterId }));
  writeFileSync(join(paths.data, "PG_VERSION"), "16\n");
  writeFileSync(paths.config, localPostgresConfig(state));
  writeFileSync(paths.hba, "# Task-owned local test server.\nhost all all 127.0.0.1/32 scram-sha-256\n");
  writeFileSync(paths.autoConfig, "# Do not edit manually.\n");
  return { paths, state };
}

test("binds private state to exactly one checkout, data directory and pinned version", (t) => {
  const { paths, state } = fixture(t);
  assert.equal(validateLocalPostgresState(paths, state), state);
  for (const change of [{ root: resolve(paths.root, "..") }, { data: resolve(paths.data, "..", "business") }, { version: "16.13" }, { packageVersion: "latest" }, { phase: "adopted" }, { username: "postgres" }, { password: "weak" }, { port: 543 }, { port: 70000 }, { clusterId: "../../elsewhere" }]) {
    assert.throws(() => validateLocalPostgresState(paths, { ...state, ...change }), /unrecognized or foreign/u);
  }
});

test("rejects remote, business-database and parameter-overridden connection URLs", (t) => {
  const { paths, state } = fixture(t);
  for (const adminUrl of [state.adminUrl.replace("127.0.0.1", "192.0.2.1"), state.adminUrl.replace("/postgres", "/canvas"), `${state.adminUrl}?host=192.0.2.1`, `${state.adminUrl}#fragment`]) {
    assert.throws(() => validateLocalPostgresState(paths, { ...state, adminUrl }), /owned loopback/u);
  }
});

test("refuses symlink or junction redirects before any PostgreSQL control", (t) => {
  const { paths } = fixture(t);
  const foreign = join(paths.root, "foreign");
  mkdirSync(foreign);
  // Only remove this fixture's empty target; never traverse its replacement link.
  unlinkSync(paths.state);
  // Windows junctions do not require the symlink privilege or Developer Mode.
  symlinkSync(foreign, paths.state, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => localPostgresPaths(paths.root), /symlinks or junctions/u);
  unlinkSync(paths.state);
  // A redirect above the actual managed data directory is checked independently.
  const otherRoot = realpathSync(mkdtempSync(join(tmpdir(), "canvas-postgres-control-test-")));
  t.after(() => {
    unlinkSync(join(otherRoot, "output"));
    const target = relative(realpathSync(tmpdir()), otherRoot);
    assert.ok(!isAbsolute(target) && target.startsWith("canvas-postgres-control-test-") && !target.includes(".."));
    rmSync(otherRoot, { recursive: true, force: true });
  });
  symlinkSync(foreign, join(otherRoot, "output"), process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => localPostgresPaths(otherRoot), /symlinks or junctions/u);
});

test("refuses altered ownership, unsafe configuration and ALTER SYSTEM overrides", (t) => {
  const { paths, state } = fixture(t);
  assert.deepEqual(loadLocalPostgresState(paths), state);
  writeFileSync(paths.marker, JSON.stringify({ schema: state.schema, root: paths.root, clusterId: "foreign" }));
  assert.throws(() => loadLocalPostgresState(paths), /ownership marker/u);
  writeFileSync(paths.marker, JSON.stringify({ schema: state.schema, root: paths.root, clusterId: state.clusterId }));
  writeFileSync(paths.config, `${localPostgresConfig(state)}listen_addresses = '*'\n`);
  assert.throws(() => loadLocalPostgresState(paths), /configuration changed/u);
  writeFileSync(paths.config, localPostgresConfig(state));
  writeFileSync(paths.autoConfig, "listen_addresses = '*'\n");
  assert.throws(() => loadLocalPostgresState(paths), /ALTER SYSTEM/u);
});

test("never treats an incomplete setup as a cluster that can be started", (t) => {
  const { paths, state } = fixture(t);
  writeFileSync(paths.state, JSON.stringify({ ...state, phase: "initializing" }));
  assert.throws(() => loadLocalPostgresState(paths), /setup is incomplete/u);
});

test("checks PID ownership by data directory, port and loopback binding", (t) => {
  const { paths, state } = fixture(t);
  assert.equal(readOwnedPostgresPid(paths, state), undefined);
  const lines = ["12345", paths.data, "1793250000", String(state.port), "", "127.0.0.1", "ready"];
  writeFileSync(paths.pid, lines.join("\n"));
  assert.deepEqual(readOwnedPostgresPid(paths, state), { pid: 12345, startedAt: 1793250000 });
  for (const [index, value] of [[0, "-1"], [0, "123; Stop-Process"], [1, resolve(paths.root, "business")], [2, "invalid"], [3, "5432"], [5, "*"]]) {
    const changed = [...lines]; changed[index] = value;
    writeFileSync(paths.pid, changed.join("\n"));
    assert.throws(() => readOwnedPostgresPid(paths, state), /does not match/u);
  }
});

test("refuses a live server with a mismatched actual identity before stopping it", (t) => {
  const { paths, state } = fixture(t);
  const pid = { pid: 12345, startedAt: 1793250000 };
  const row = { database: "postgres", address: "127.0.0.1", port: state.port, data: paths.data, version: "160014", cluster: `canvas-local-${state.clusterId}`, started_at: "1793250000.1" };
  assert.doesNotThrow(() => verifyServerIdentity(paths, state, pid, row));
  for (const change of [{ database: "business" }, { address: "192.0.2.1" }, { port: 5432 }, { data: paths.root }, { version: "160013" }, { cluster: "other" }, { started_at: "1793250500" }, { started_at: "invalid" }]) {
    assert.throws(() => verifyServerIdentity(paths, state, pid, { ...row, ...change }), /does not match/u);
  }
});
