import assert from "node:assert/strict";
import { test } from "node:test";

import {
  migratePostgresPersistence,
  type SqlClient,
  type SqlExecutor,
  type SqlResult,
} from "../src/index.js";

function empty(): SqlResult {
  return { rows: [], rowCount: 0 };
}

function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

test("migration acquires the advisory lock before creating the ledger", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);

  const lockIndex = queries.findIndex((query) =>
    query.startsWith("SELECT pg_advisory_xact_lock"),
  );
  const ledgerIndex = queries.findIndex((query) =>
    query.startsWith("CREATE TABLE IF NOT EXISTS schema_migrations"),
  );
  assert.notEqual(lockIndex, -1);
  assert.notEqual(ledgerIndex, -1);
  assert.ok(lockIndex < ledgerIndex, JSON.stringify(queries));
});

test("the candidate_apply_idempotency table enforces the applied/conflict result invariant", async () => {
  const queries: string[] = [];
  const executor: SqlExecutor = {
    async query(text) {
      queries.push(normalize(text));
      return empty();
    },
  };
  const client: SqlClient = {
    ...executor,
    async transaction<T>(action: (tx: SqlExecutor) => Promise<T>): Promise<T> {
      return action(executor);
    },
  };

  await migratePostgresPersistence(client);

  const create = queries.find((query) =>
    query.startsWith("CREATE TABLE candidate_apply_idempotency"),
  );
  assert.ok(create, JSON.stringify(queries));
  assert.match(create, /candidate_apply_idempotency_result_check/);
  assert.match(create, /result->>'status'/);
  assert.match(create, /applied_transaction_id = result->>'transactionId'/);
});
