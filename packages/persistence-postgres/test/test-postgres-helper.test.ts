import assert from "node:assert/strict";
import { test } from "node:test";
import {
  parseTestPostgresAdminUrl,
  startLocalTestPostgres,
  type TestPostgresAdminFactory,
} from "../../../scripts/test-support/postgres.js";

const ADMIN_URL = "postgresql://test_admin:test_password@127.0.0.1:5432/postgres";

// These are cleanup-boundary unit tests. PostgreSQL contract tests use the real driver.
function adminFixture() {
  const databases = new Map<string, number>([["business", 1], ["postgres", 2]]);
  const queries: Array<{ text: string; values?: unknown[] }> = [];
  let nextOid = 100;
  let ended = 0;
  let failCreate = false;
  let failDrop = false;
  let failOidRead = false;
  let serverDatabase = "postgres";
  let serverAddress = "127.0.0.1";
  const factory: TestPostgresAdminFactory = (connectionString) => {
    assert.equal(new URL(connectionString).pathname, "/postgres");
    return {
      async connect() {},
      async query(text, values) {
        queries.push({ text, ...(values === undefined ? {} : { values }) });
        if (text.startsWith("SELECT current_database()")) return { rows: [{ database: serverDatabase, address: serverAddress }] };
        if (text.startsWith("CREATE DATABASE")) {
          if (failCreate) throw new Error("create failed");
          const name = /^CREATE DATABASE "(canvas_test_[a-f0-9]{32})" TEMPLATE template0$/u.exec(text)?.[1];
          assert.ok(name);
          assert.ok(!databases.has(name));
          databases.set(name, ++nextOid);
          return { rows: [] };
        }
        if (text === "SELECT oid FROM pg_database WHERE datname = $1") {
          if (failOidRead) { failOidRead = false; throw new Error("OID read failed"); }
          const oid = databases.get(String(values?.[0]));
          return { rows: oid === undefined ? [] : [{ oid }] };
        }
        const name = /^DROP DATABASE "(canvas_test_[a-f0-9]{32})" WITH \(FORCE\)$/u.exec(text)?.[1];
        assert.ok(name, `Unexpected admin query: ${text}`);
        if (failDrop) throw new Error("drop failed");
        assert.ok(databases.delete(name));
        return { rows: [] };
      },
      async end() { ended++; },
    };
  };
  return { databases, queries, factory, get ended() { return ended; },
    failCreate() { failCreate = true; },
    failNextOidRead() { failOidRead = true; },
    setDropFailure(value: boolean) { failDrop = value; },
    setServer(database: string, address: string) { serverDatabase = database; serverAddress = address; },
  };
}

test("external PostgreSQL only accepts explicit loopback postgres maintenance URLs", () => {
  for (const host of ["127.0.0.1", "localhost", "[::1]"]) {
    assert.equal(parseTestPostgresAdminUrl(`postgresql://admin@${host}:5432/postgres`).pathname, "/postgres");
  }
  for (const value of ["", "not a URL", "https://localhost/postgres", "postgres://db.example/postgres", "postgres://127.0.0.1/business",
    "postgres://127.0.0.1/template1", "postgres://127.0.0.1/", "postgres://127.0.0.1/postgres?host=remote.example",
    "postgres://127.0.0.1/postgres?dbname=business", "postgres://127.0.0.1/postgres#fragment", "postgres://localhost.evil/postgres"]) {
    assert.throws(() => parseTestPostgresAdminUrl(value), /CANVAS_TEST_POSTGRES_ADMIN_URL/u);
  }
});

test("invalid URLs never open a database connection and do not expose credentials", async () => {
  let opened = false;
  await assert.rejects(startLocalTestPostgres("postgresql://secret_user:secret_password@remote.example/business", () => {
    opened = true;
    throw new Error("must not connect");
  }), (error: unknown) => error instanceof Error && !error.message.includes("secret_password"));
  assert.equal(opened, false);
});

test("verified server must also be a loopback postgres maintenance database", async () => {
  for (const [database, address] of [["business", "127.0.0.1"], ["postgres", "192.0.2.1"]]) {
    const fixture = adminFixture();
    fixture.setServer(database!, address!);
    await assert.rejects(startLocalTestPostgres(ADMIN_URL, fixture.factory), /did not reach/u);
    assert.equal(fixture.queries.some(query => query.text.startsWith("CREATE")), false);
    assert.equal(fixture.ended, 1);
  }
});

test("each invocation allocates its own database and cleanup cannot touch siblings or business databases", async () => {
  const fixture = adminFixture();
  const [first, second] = await Promise.all([startLocalTestPostgres(ADMIN_URL, fixture.factory), startLocalTestPostgres(ADMIN_URL, fixture.factory)]);
  const firstUrl = new URL(first.getConnectionUri());
  const secondName = new URL(second.getConnectionUri()).pathname.slice(1);
  assert.match(firstUrl.pathname, /^\/canvas_test_[a-f0-9]{32}$/u);
  assert.notEqual(firstUrl.pathname.slice(1), secondName);
  assert.equal(firstUrl.username, "test_admin");
  assert.equal(firstUrl.password, "test_password");
  await Promise.all([first.stop(), first.stop()]);
  await first.stop();
  assert.deepEqual([...fixture.databases.keys()].sort(), ["business", "postgres", secondName].sort());
  assert.equal(fixture.queries.filter(query => query.text.startsWith("DROP DATABASE")).length, 1);
  await second.stop();
  assert.deepEqual([...fixture.databases.keys()], ["business", "postgres"]);
  assert.equal(fixture.ended, 4);
});

test("cleanup refuses a replacement database even when it has the same generated name", async () => {
  const fixture = adminFixture();
  const database = await startLocalTestPostgres(ADMIN_URL, fixture.factory);
  const name = new URL(database.getConnectionUri()).pathname.slice(1);
  fixture.databases.set(name, 999);
  await assert.rejects(database.stop(), /different OID/u);
  assert.equal(fixture.databases.get(name), 999);
  assert.equal(fixture.queries.some(query => query.text.startsWith("DROP DATABASE")), false);
});

test("failed creation does not delete anything; failed initialization cleans up only its newly created database", async () => {
  const failedCreate = adminFixture();
  failedCreate.failCreate();
  await assert.rejects(startLocalTestPostgres(ADMIN_URL, failedCreate.factory), /create failed/u);
  assert.equal(failedCreate.queries.some(query => query.text.startsWith("DROP DATABASE")), false);
  const failedInit = adminFixture();
  failedInit.failNextOidRead();
  await assert.rejects(startLocalTestPostgres(ADMIN_URL, failedInit.factory), /OID read failed/u);
  assert.deepEqual([...failedInit.databases.keys()], ["business", "postgres"]);
  assert.equal(failedInit.ended, 2);
});

test("cleanup failures remain visible and can be retried safely", async () => {
  const fixture = adminFixture();
  const database = await startLocalTestPostgres(ADMIN_URL, fixture.factory);
  fixture.setDropFailure(true);
  await assert.rejects(database.stop(), /drop failed/u);
  fixture.setDropFailure(false);
  await database.stop();
  assert.deepEqual([...fixture.databases.keys()], ["business", "postgres"]);
});

test("already removed test databases make stop idempotent", async () => {
  const fixture = adminFixture();
  const database = await startLocalTestPostgres(ADMIN_URL, fixture.factory);
  fixture.databases.delete(new URL(database.getConnectionUri()).pathname.slice(1));
  await database.stop();
  await database.stop();
  assert.equal(fixture.queries.some(query => query.text.startsWith("DROP DATABASE")), false);
});
