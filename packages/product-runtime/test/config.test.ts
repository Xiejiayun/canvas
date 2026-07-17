import assert from "node:assert/strict";
import { test } from "node:test";

import { parseProductRuntimeConfig } from "../src/index.js";

const BASE_ENV = {
  DATABASE_URL: "postgres://canvas:canvas@localhost:5432/canvas",
} as const;

test("parses deterministic local Demo defaults", () => {
  const config = parseProductRuntimeConfig(BASE_ENV);

  assert.equal(config.nodeEnv, "development");
  assert.equal(config.host, "0.0.0.0");
  assert.equal(config.port, 3000);
  assert.equal(config.databasePoolSize, 10);
  assert.equal(config.boardId, "board-demo");
  assert.equal(config.devAuthEnabled, true);
  assert.equal(config.providerMode, "fake");
  assert.ok(config.workerHeartbeatMs < config.workerLeaseMs);
});

test("rejects invalid fail-closed configuration", () => {
  const invalidCases: Array<[string, Record<string, string | undefined>]> = [
    ["missing database", {}],
    ["blank database", { ...BASE_ENV, DATABASE_URL: " " }],
    ["unsupported environment", { ...BASE_ENV, NODE_ENV: "staging" }],
    ["invalid boolean", { ...BASE_ENV, DEV_AUTH_ENABLED: "yes" }],
    ["invalid pool size", { ...BASE_ENV, DATABASE_POOL_SIZE: "0" }],
    ["invalid port", { ...BASE_ENV, PORT: "65536" }],
    ["invalid relay interval", { ...BASE_ENV, RELAY_POLL_MS: "1.5" }],
    ["unsupported provider", { ...BASE_ENV, PROVIDER_MODE: "remote" }],
    [
      "heartbeat not below lease",
      { ...BASE_ENV, WORKER_LEASE_MS: "5000", WORKER_HEARTBEAT_MS: "5000" },
    ],
  ];

  for (const [label, env] of invalidCases) {
    assert.throws(() => parseProductRuntimeConfig(env), Error, label);
  }
});

test("forbids development authentication in production", () => {
  assert.throws(
    () => parseProductRuntimeConfig({
      ...BASE_ENV,
      NODE_ENV: "production",
      DEV_AUTH_ENABLED: "true",
    }),
    /dev auth is forbidden in production/,
  );

  const config = parseProductRuntimeConfig({ ...BASE_ENV, NODE_ENV: "production" });
  assert.equal(config.devAuthEnabled, false);
});
