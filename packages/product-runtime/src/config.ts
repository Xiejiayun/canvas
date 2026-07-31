export interface ProductRuntimeConfig {
  nodeEnv: "development" | "test" | "production";
  host: string;
  port: number;
  databaseUrl: string;
  databasePoolSize: number;
  tenantId: string;
  projectId: string;
  boardId: string;
  callerActorId: string;
  agentActorId: string;
  providerId: string;
  modelOrAgentId: string;
  enabledModelIds: string[];
  capabilityContractVersion: string;
  workerOwner: string;
  workerLeaseMs: number;
  workerHeartbeatMs: number;
  workerIdleBackoffMs: number;
  relayPollMs: number;
  devAuthEnabled: boolean;
  providerMode: "fake" | "aerial";
  aerialBaseUrl: string;
  aerialApiKeyFile?: string;
  aerialTimeoutMs: number;
}

type Env = Readonly<Record<string, string | undefined>>;

function nonEmpty(env: Env, key: string, fallback?: string): string {
  const value = env[key] ?? fallback;
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`ProductRuntime config: ${key} must be non-empty`);
  }
  return value.trim();
}

function positiveInteger(env: Env, key: string, fallback: number): number {
  const raw = env[key];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`ProductRuntime config: ${key} must be a positive safe integer`);
  }
  return value;
}

function port(env: Env): number {
  const value = positiveInteger(env, "PORT", 3000);
  if (value > 65_535) {
    throw new Error("ProductRuntime config: PORT must be at most 65535");
  }
  return value;
}

function boolean(env: Env, key: string, fallback: boolean): boolean {
  const raw = env[key];
  if (raw === undefined) return fallback;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`ProductRuntime config: ${key} must be true or false`);
}

function enabledModelIds(env: Env, primaryModelId: string, providerMode: "fake" | "aerial"): string[] {
  const raw = env["ENABLED_MODEL_IDS"]
    ?? (providerMode === "fake" ? `${primaryModelId},deterministic-fake-v2` : primaryModelId);
  const values = [...new Set([primaryModelId, ...raw.split(",").map((value) => value.trim()).filter(Boolean)])];
  if (values.length > 8 || values.some((value) => value.length > 160)) {
    throw new Error("ProductRuntime config: ENABLED_MODEL_IDS must contain at most 8 bounded model ids");
  }
  return values;
}

export function parseProductRuntimeConfig(env: Env): ProductRuntimeConfig {
  const rawNodeEnv = env["NODE_ENV"] ?? "development";
  if (rawNodeEnv !== "development" && rawNodeEnv !== "test" && rawNodeEnv !== "production") {
    throw new Error("ProductRuntime config: NODE_ENV is unsupported");
  }
  const devAuthEnabled = boolean(env, "DEV_AUTH_ENABLED", rawNodeEnv !== "production");
  if (rawNodeEnv === "production" && devAuthEnabled) {
    throw new Error("ProductRuntime config: dev auth is forbidden in production");
  }
  const providerMode = env["PROVIDER_MODE"] ?? "fake";
  if (providerMode !== "fake" && providerMode !== "aerial") {
    throw new Error("ProductRuntime config: PROVIDER_MODE is unsupported");
  }
  const aerialApiKeyFile = env["AERIAL_API_KEY_FILE"]?.trim()
    || (env["APPDATA"] === undefined ? undefined : `${env["APPDATA"]}\\aerial\\api_key`);
  if (providerMode === "aerial" && aerialApiKeyFile === undefined) {
    throw new Error("ProductRuntime config: AERIAL_API_KEY_FILE or APPDATA is required for aerial mode");
  }
  const workerLeaseMs = positiveInteger(env, "WORKER_LEASE_MS", 30_000);
  const workerHeartbeatMs = positiveInteger(env, "WORKER_HEARTBEAT_MS", 5_000);
  if (workerHeartbeatMs >= workerLeaseMs) {
    throw new Error("ProductRuntime config: WORKER_HEARTBEAT_MS must be less than WORKER_LEASE_MS");
  }
  const modelOrAgentId = nonEmpty(env, "MODEL_OR_AGENT_ID", providerMode === "aerial" ? "gpt-5.6-sol" : "deterministic-fake-v1");
  return {
    nodeEnv: rawNodeEnv,
    host: nonEmpty(env, "HOST", "0.0.0.0"),
    port: port(env),
    databaseUrl: nonEmpty(env, "DATABASE_URL"),
    databasePoolSize: positiveInteger(env, "DATABASE_POOL_SIZE", 10),
    tenantId: nonEmpty(env, "CANVAS_TENANT_ID", "tenant-demo"),
    projectId: nonEmpty(env, "CANVAS_PROJECT_ID", "project-demo"),
    boardId: nonEmpty(env, "CANVAS_BOARD_ID", "board-demo"),
    callerActorId: nonEmpty(env, "DEV_CALLER_ACTOR_ID", "human-demo"),
    agentActorId: nonEmpty(env, "AGENT_ACTOR_ID", "agent-demo"),
    providerId: nonEmpty(env, "PROVIDER_ID", providerMode === "aerial" ? "aerial-local" : "deterministic-fake-provider"),
    modelOrAgentId,
    enabledModelIds: enabledModelIds(env, modelOrAgentId, providerMode),
    capabilityContractVersion: nonEmpty(env, "CAPABILITY_CONTRACT_VERSION", "v1"),
    workerOwner: nonEmpty(env, "WORKER_OWNER", "local-product-runtime"),
    workerLeaseMs,
    workerHeartbeatMs,
    workerIdleBackoffMs: positiveInteger(env, "WORKER_IDLE_BACKOFF_MS", 100),
    relayPollMs: positiveInteger(env, "RELAY_POLL_MS", 100),
    devAuthEnabled,
    providerMode,
    aerialBaseUrl: nonEmpty(env, "AERIAL_BASE_URL", "http://127.0.0.1:18181/v1"),
    ...(aerialApiKeyFile === undefined ? {} : { aerialApiKeyFile }),
    aerialTimeoutMs: positiveInteger(env, "AERIAL_TIMEOUT_MS", 180_000),
  };
}
