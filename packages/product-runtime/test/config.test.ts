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
  assert.equal(config.googleAuthEnabled, false);
  assert.equal(config.authCookieSecure, false);
  assert.equal(config.authSessionTtlMs, 7 * 24 * 60 * 60 * 1_000);
  assert.equal(config.publicOrigin, undefined);
  assert.equal(config.httpTrustProxyHops, 0);
  assert.equal(config.httpHeadersTimeoutMs, 15_000);
  assert.equal(config.httpRequestTimeoutMs, 330_000);
  assert.equal(config.httpHandlerExecutionTimeoutMs, 300_000);
  assert.ok(config.httpRequestTimeoutMs! > config.browserRunnerTimeoutMs);
  assert.equal(config.httpKeepAliveTimeoutMs, 5_000);
  assert.equal(config.httpMaxHeadersCount, 64);
  assert.equal(config.httpMaxRequestsPerSocket, 100);
  assert.equal(config.httpRateLimitWindowMs, 60_000);
  assert.equal(config.httpRateLimitAuthMax, 30);
  assert.equal(config.httpRateLimitReadMax, 600);
  assert.equal(config.httpRateLimitWriteMax, 120);
  assert.equal(config.httpRateLimitMaxEntries, 10_000);
  assert.deepEqual(config.workspaceOwnerEmails, []);
  assert.equal(config.providerMode, "fake");
  assert.deepEqual(config.enabledModelIds, ["deterministic-fake-v1", "deterministic-fake-v2"]);
  assert.equal(config.aerialBaseUrl, "http://127.0.0.1:18181/v1");
  assert.equal(config.aerialTimeoutMs, 180_000);
  assert.equal(config.browserRunnerTimeoutMs, 300_000);
  assert.equal(config.browserRunnerUrl, undefined);
  assert.equal(config.webhookSigningKeyFile, undefined);
  assert.equal(config.modelConnectionEncryptionKeyFile, undefined);
  assert.equal(config.webhookPollMs, 1_000);
  assert.equal(config.webhookTimeoutMs, 10_000);
  assert.equal(config.workflowSchedulePollMs, 1_000);
  assert.equal(config.imageGenerationEnabled, true);
  assert.equal(config.imageModelId, "deterministic-image-v1");
  assert.ok(config.workerHeartbeatMs < config.workerLeaseMs);
});

test("parses the local Aerial provider without putting the API key in environment", () => {
  const config = parseProductRuntimeConfig({
    ...BASE_ENV,
    PROVIDER_MODE: "aerial",
    APPDATA: "C:\\Users\\demo\\AppData\\Roaming",
    BROWSER_RUNNER_URL: "http://127.0.0.1:3200",
    BROWSER_RUNNER_TOKEN_FILE: "C:\\run\\secrets\\browser-runner-token",
  });

  assert.equal(config.providerMode, "aerial");
  assert.equal(config.providerId, "aerial-local");
  assert.equal(config.modelOrAgentId, "gpt-5.6-sol");
  assert.deepEqual(config.enabledModelIds, ["gpt-5.6-sol"]);
  assert.equal(config.aerialApiKeyFile, "C:\\Users\\demo\\AppData\\Roaming\\aerial\\api_key");
  assert.equal(config.browserRunnerUrl, "http://127.0.0.1:3200");
  assert.equal(config.imageGenerationEnabled, false);
  assert.equal(config.imageModelId, undefined);

  const imageEnabled = parseProductRuntimeConfig({
    ...BASE_ENV,
    PROVIDER_MODE: "aerial",
    APPDATA: "C:\\Users\\demo\\AppData\\Roaming",
    BROWSER_RUNNER_URL: "http://127.0.0.1:3200",
    BROWSER_RUNNER_TOKEN_FILE: "C:\\run\\secrets\\browser-runner-token",
    IMAGE_MODEL_ID: "gpt-image-1",
  });
  assert.equal(imageEnabled.imageGenerationEnabled, true);
  assert.equal(imageEnabled.imageModelId, "gpt-image-1");
});

test("rejects invalid fail-closed configuration", () => {
  const invalidCases: Array<[string, Record<string, string | undefined>]> = [
    ["missing database", {}],
    ["blank database", { ...BASE_ENV, DATABASE_URL: " " }],
    ["non-url database", { ...BASE_ENV, DATABASE_URL: "not-a-url" }],
    ["non-postgres database", { ...BASE_ENV, DATABASE_URL: "mysql://user:pass@localhost:3306/canvas" }],
    ["missing host database", { ...BASE_ENV, DATABASE_URL: "postgres:///canvas" }],
    ["invalid session pool endpoint scheme", { ...BASE_ENV, CANVAS_COPILOT_SESSION_POOL_ENDPOINT: "http://pool.azurecontainerapps.io" }],
    ["invalid session pool endpoint host", { ...BASE_ENV, CANVAS_COPILOT_SESSION_POOL_ENDPOINT: "https://example.com" }],
    ["invalid session pool endpoint path", { ...BASE_ENV, CANVAS_COPILOT_SESSION_POOL_ENDPOINT: "https://pool.azurecontainerapps.io/custom" }],
    ["unsupported environment", { ...BASE_ENV, NODE_ENV: "staging" }],
    ["invalid boolean", { ...BASE_ENV, DEV_AUTH_ENABLED: "yes" }],
    ["invalid pool size", { ...BASE_ENV, DATABASE_POOL_SIZE: "0" }],
    ["invalid port", { ...BASE_ENV, PORT: "65536" }],
    ["invalid relay interval", { ...BASE_ENV, RELAY_POLL_MS: "1.5" }],
    ["invalid webhook interval", { ...BASE_ENV, WEBHOOK_POLL_MS: "60001" }],
    ["invalid webhook timeout", { ...BASE_ENV, WEBHOOK_TIMEOUT_MS: "30001" }],
    ["invalid schedule interval", { ...BASE_ENV, WORKFLOW_SCHEDULE_POLL_MS: "60001" }],
    ["invalid trust proxy hops", { ...BASE_ENV, HTTP_TRUST_PROXY_HOPS: "4" }],
    ["short header timeout", { ...BASE_ENV, HTTP_HEADERS_TIMEOUT_MS: "999" }],
    ["long request timeout", { ...BASE_ENV, HTTP_REQUEST_TIMEOUT_MS: "600001" }],
    ["short handler execution timeout", { ...BASE_ENV, HTTP_HANDLER_EXECUTION_TIMEOUT_MS: "9" }],
    ["short keep-alive timeout", { ...BASE_ENV, HTTP_KEEP_ALIVE_TIMEOUT_MS: "999" }],
    ["too few headers", { ...BASE_ENV, HTTP_MAX_HEADERS_COUNT: "15" }],
    ["invalid max requests per socket", { ...BASE_ENV, HTTP_MAX_REQUESTS_PER_SOCKET: "0" }],
    ["short rate window", { ...BASE_ENV, HTTP_RATE_LIMIT_WINDOW_MS: "999" }],
    ["invalid auth rate", { ...BASE_ENV, HTTP_RATE_LIMIT_AUTH_MAX: "0" }],
    ["invalid read rate", { ...BASE_ENV, HTTP_RATE_LIMIT_READ_MAX: "100001" }],
    ["invalid write rate", { ...BASE_ENV, HTTP_RATE_LIMIT_WRITE_MAX: "0" }],
    ["too few rate keys", { ...BASE_ENV, HTTP_RATE_LIMIT_MAX_ENTRIES: "127" }],
    ["unsafe public origin", { ...BASE_ENV, PRODUCT_PUBLIC_ORIGIN: "https://canvas.example.com/path" }],
    ["partial Google auth", { ...BASE_ENV, GOOGLE_CLIENT_ID: "client.apps.googleusercontent.com" }],
    ["conflicting Google secrets", { ...BASE_ENV, GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret", GOOGLE_CLIENT_SECRET_FILE: "secret.txt", GOOGLE_REDIRECT_URI: "http://127.0.0.1:3000/api/auth/google/callback" }],
    ["invalid allowed email", { ...BASE_ENV, AUTH_ALLOWED_EMAILS: "not-an-email" }],
    ["invalid allowed domain", { ...BASE_ENV, AUTH_ALLOWED_DOMAINS: "https://example.com" }],
    ["invalid workspace owner", { ...BASE_ENV, WORKSPACE_OWNER_EMAILS: "not-an-email" }],
    ["workspace owner outside access policy", { ...BASE_ENV, AUTH_ALLOWED_EMAILS: "member@example.com", WORKSPACE_OWNER_EMAILS: "owner@example.com" }],
    ["long session", { ...BASE_ENV, AUTH_SESSION_TTL_HOURS: "721" }],
    ["unsupported provider", { ...BASE_ENV, PROVIDER_MODE: "remote" }],
    ["missing aerial key file", { ...BASE_ENV, PROVIDER_MODE: "aerial" }],
    ["missing Browser runner token", { ...BASE_ENV, BROWSER_RUNNER_URL: "https://runner.example.com" }],
    ["unsafe Browser runner URL", { ...BASE_ENV, BROWSER_RUNNER_URL: "http://runner.example.com", BROWSER_RUNNER_TOKEN_FILE: "token" }],
    ["missing aerial Browser runner", { ...BASE_ENV, PROVIDER_MODE: "aerial", APPDATA: "C:\\Users\\demo" }],
    ["long Browser runner timeout", { ...BASE_ENV, BROWSER_RUNNER_TIMEOUT_MS: "300001" }],
    ["too many models", { ...BASE_ENV, ENABLED_MODEL_IDS: "a,b,c,d,e,f,g,h,i" }],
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

  assert.throws(
    () => parseProductRuntimeConfig({ ...BASE_ENV, NODE_ENV: "production" }),
    /Google auth is required in production/,
  );

  assert.throws(
    () => parseProductRuntimeConfig({
      ...BASE_ENV,
      NODE_ENV: "production",
      GOOGLE_CLIENT_ID: "client.apps.googleusercontent.com",
      GOOGLE_CLIENT_SECRET_FILE: "/run/secrets/google-client-secret",
      GOOGLE_REDIRECT_URI: "https://canvas.example.com/api/auth/google/callback",
    }),
    /WORKSPACE_OWNER_EMAILS is required in production/,
  );

  const config = parseProductRuntimeConfig({
    ...BASE_ENV,
    NODE_ENV: "production",
    GOOGLE_CLIENT_ID: "client.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET_FILE: "/run/secrets/google-client-secret",
    GOOGLE_REDIRECT_URI: "https://canvas.example.com/api/auth/google/callback",
    AUTH_ALLOWED_EMAILS: "Owner@Example.com",
    AUTH_ALLOWED_DOMAINS: "team.example.com",
    WORKSPACE_OWNER_EMAILS: "Owner@Example.com",
    WEBHOOK_SIGNING_KEY_FILE: "/run/secrets/webhook-signing-key",
    MODEL_CONNECTION_ENCRYPTION_KEY_FILE: "/run/secrets/model-connection-encryption-key",
  });
  assert.equal(config.devAuthEnabled, false);
  assert.equal(config.googleAuthEnabled, true);
  assert.equal(config.authCookieSecure, true);
  assert.equal(config.publicOrigin, "https://canvas.example.com");
  assert.equal(config.httpTrustProxyHops, 1);
  assert.equal(config.httpRequestTimeoutMs, 330_000);
  assert.equal(config.httpHandlerExecutionTimeoutMs, 300_000);
  assert.deepEqual(config.authAllowedEmails, ["owner@example.com"]);
  assert.deepEqual(config.authAllowedDomains, ["team.example.com"]);
  assert.deepEqual(config.workspaceOwnerEmails, ["owner@example.com"]);
  assert.equal(config.webhookSigningKeyFile, "/run/secrets/webhook-signing-key");
  assert.equal(config.modelConnectionEncryptionKeyFile, "/run/secrets/model-connection-encryption-key");
});

test("parses an explicit matching Product origin and bounded HTTP policy", () => {
  const config = parseProductRuntimeConfig({
    ...BASE_ENV,
    PRODUCT_PUBLIC_ORIGIN: "http://localhost:3000",
    GOOGLE_CLIENT_ID: "client.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET_FILE: "/run/secrets/google-client-secret",
    GOOGLE_REDIRECT_URI: "http://localhost:3000/api/auth/google/callback",
    HTTP_HEADERS_TIMEOUT_MS: "20000",
    HTTP_REQUEST_TIMEOUT_MS: "450000",
    HTTP_HANDLER_EXECUTION_TIMEOUT_MS: "240000",
    HTTP_KEEP_ALIVE_TIMEOUT_MS: "6000",
    HTTP_MAX_HEADERS_COUNT: "80",
    HTTP_MAX_REQUESTS_PER_SOCKET: "150",
    HTTP_RATE_LIMIT_WINDOW_MS: "120000",
    HTTP_RATE_LIMIT_AUTH_MAX: "20",
    HTTP_RATE_LIMIT_READ_MAX: "500",
    HTTP_RATE_LIMIT_WRITE_MAX: "100",
    HTTP_RATE_LIMIT_MAX_ENTRIES: "20000",
  });

  assert.equal(config.publicOrigin, "http://localhost:3000");
  assert.equal(config.httpHeadersTimeoutMs, 20_000);
  assert.equal(config.httpRequestTimeoutMs, 450_000);
  assert.equal(config.httpHandlerExecutionTimeoutMs, 240_000);
  assert.equal(config.httpKeepAliveTimeoutMs, 6_000);
  assert.equal(config.httpMaxHeadersCount, 80);
  assert.equal(config.httpMaxRequestsPerSocket, 150);
  assert.equal(config.httpRateLimitWindowMs, 120_000);
  assert.equal(config.httpRateLimitAuthMax, 20);
  assert.equal(config.httpRateLimitReadMax, 500);
  assert.equal(config.httpRateLimitWriteMax, 100);
  assert.equal(config.httpRateLimitMaxEntries, 20_000);

  assert.throws(() => parseProductRuntimeConfig({
    ...BASE_ENV,
    PRODUCT_PUBLIC_ORIGIN: "http://localhost:3001",
    GOOGLE_CLIENT_ID: "client.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET_FILE: "/run/secrets/google-client-secret",
    GOOGLE_REDIRECT_URI: "http://localhost:3000/api/auth/google/callback",
  }), /must match GOOGLE_REDIRECT_URI origin/);
});

test("accepts valid postgresql:// DATABASE_URL and optional CANVAS_COPILOT_SESSION_POOL_ENDPOINT", () => {
  const config = parseProductRuntimeConfig({
    DATABASE_URL: "postgresql://canvas:secret@db.example.internal:5432/canvas?sslmode=require",
    CANVAS_COPILOT_SESSION_POOL_ENDPOINT: "https://pool.eastus.azurecontainerapps.io/",
    HTTP_KEEP_ALIVE_TIMEOUT_MS: "65000",
    HTTP_HEADERS_TIMEOUT_MS: "66000",
    HTTP_MAX_REQUESTS_PER_SOCKET: "1000",
  });
  assert.equal(config.databaseUrl, "postgresql://canvas:secret@db.example.internal:5432/canvas?sslmode=require");
  assert.equal(config.copilotSessionPoolEndpoint, "https://pool.eastus.azurecontainerapps.io");
  assert.equal(config.httpKeepAliveTimeoutMs, 65_000);
  assert.equal(config.httpHeadersTimeoutMs, 66_000);
  assert.equal(config.httpMaxRequestsPerSocket, 1_000);
});
