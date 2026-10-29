import assert from "node:assert/strict";
import test from "node:test";
import { PostgresProjectContextStore } from "../src/project-context-store.js";
import type { SqlClient } from "../src/sql-client.js";

test("design resource reads are project-scoped and only project supported bounded token values", async () => {
  const requests: { text: string; params?: readonly unknown[] }[] = [];
  const client: SqlClient = {
    async query(text, params) { requests.push({ text, ...(params === undefined ? {} : { params }) }); return { rowCount: 1, rows: [{ payload: { accent: { type: "color", value: "#4338ca" }, spacing: 24, flag: true, nested: { bad: "value" }, invalid: Infinity } }] }; },
    async transaction(fn) { return fn(client); },
  };
  const result = await new PostgresProjectContextStore(client).getDesignSystemProjection("project-a", "design-7");
  assert.deepEqual(requests[0]?.params, ["project-a", "design-7"]);
  assert.match(requests[0]!.text, /project_id = \$1 AND revision_id = \$2 AND kind = 'design_system'/);
  assert.deepEqual(result, { revisionId: "design-7", tokens: { accent: "#4338ca", spacing: 24 }, omittedTokenNames: ["flag", "invalid", "nested"] });
});

test("unavailable resources stay absent and large resources project without unbounded token payloads", async () => {
  let payload: unknown = undefined;
  const client: SqlClient = { async query() { return { rowCount: payload === undefined ? 0 : 1, rows: payload === undefined ? [] : [{ payload }] }; }, async transaction(fn) { return fn(client); } };
  const store = new PostgresProjectContextStore(client);
  assert.equal(await store.getDesignSystemProjection("project", "missing"), undefined);
  payload = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`color${i}`, "x".repeat(500)]));
  const projection = await store.getDesignSystemProjection("project", "large");
  assert.ok(Object.keys(projection!.tokens).length < 128);
  assert.ok(JSON.stringify(projection!.tokens).length < 3200);
  assert.equal(projection!.omittedTokenNames.length, 128);
});
