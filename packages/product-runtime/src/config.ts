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
  workflowSchedulePollMs: number;
  relayPollMs: number;
  webhookSigningKeyFile?: string;
  webhookPollMs: number;
  webhookTimeoutMs: number;
  devAuthEnabled: boolean;
  googleAuthEnabled: boolean;
  googleClientId?: string;
  googleClientSecret?: string;
  googleClientSecretFile?: string;
  googleRedirectUri?: string;
  authAllowedEmails: string[];
  authAllowedDomains: string[];
  workspaceOwnerEmails: string[];
  authSessionTtlMs: number;
  authCookieSecure: boolean;
  providerMode: "fake" | "aerial";
  aerialBaseUrl: string;
  aerialApiKeyFile?: string;
  aerialTimeoutMs: number;
  browserRunnerUrl?: string;
  browserRunnerTokenFile?: string;
  browserRunnerTimeoutMs: number;
  imageGenerationEnabled: boolean;
  imageModelId?: string;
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

function positiveIntegerAtMost(env: Env, key: string, fallback: number, maximum: number): number {
  const value = positiveInteger(env, key, fallback);
  if (value > maximum) {
    throw new Error(`ProductRuntime config: ${key} must be at most ${maximum}`);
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

function optional(env: Env, key: string): string | undefined {
  const value = env[key]?.trim();
  return value === undefined || value.length === 0 ? undefined : value;
}

function normalizedList(env: Env, key: string, maximum: number): string[] {
  const values = [...new Set((env[key] ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean))];
  if (values.length > maximum || values.some((value) => value.length > 320)) {
    throw new Error(`ProductRuntime config: ${key} must contain at most ${maximum} bounded values`);
  }
  return values;
}

function googleRedirectUri(value: string | undefined, production: boolean): string | undefined {
  if (value === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("ProductRuntime config: GOOGLE_REDIRECT_URI must be an absolute URL");
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    || parsed.username !== ""
    || parsed.password !== ""
    || parsed.hash !== ""
    || parsed.search !== ""
    || parsed.pathname !== "/api/auth/google/callback"
    || (production && parsed.protocol !== "https:")
  ) {
    throw new Error("ProductRuntime config: GOOGLE_REDIRECT_URI must use the Google callback path and production HTTPS");
  }
  return parsed.toString();
}

function browserRunnerUrl(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("ProductRuntime config: BROWSER_RUNNER_URL must be an absolute URL");
  }
  const localHttp = parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  if (
    (parsed.protocol !== "https:" && !localHttp)
    || parsed.username !== ""
    || parsed.password !== ""
    || (parsed.pathname !== "" && parsed.pathname !== "/")
    || parsed.search !== ""
    || parsed.hash !== ""
  ) throw new Error("ProductRuntime config: BROWSER_RUNNER_URL must use HTTPS or loopback HTTP with no path");
  return parsed.toString().replace(/\/$/u, "");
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
  const googleClientId = optional(env, "GOOGLE_CLIENT_ID");
  const googleClientSecret = optional(env, "GOOGLE_CLIENT_SECRET");
  const googleClientSecretFile = optional(env, "GOOGLE_CLIENT_SECRET_FILE");
  const redirectUri = googleRedirectUri(optional(env, "GOOGLE_REDIRECT_URI"), rawNodeEnv === "production");
  if (googleClientSecret !== undefined && googleClientSecretFile !== undefined) {
    throw new Error("ProductRuntime config: configure only one Google client secret source");
  }
  const googleParts = [
    googleClientId !== undefined,
    googleClientSecret !== undefined || googleClientSecretFile !== undefined,
    redirectUri !== undefined,
  ];
  if (googleParts.some(Boolean) && !googleParts.every(Boolean)) {
    throw new Error("ProductRuntime config: Google auth requires client id, secret, and redirect URI");
  }
  const googleAuthEnabled = googleParts.every(Boolean);
  if (rawNodeEnv === "production" && !googleAuthEnabled) {
    throw new Error("ProductRuntime config: Google auth is required in production");
  }
  const authCookieSecure = boolean(env, "AUTH_COOKIE_SECURE", rawNodeEnv === "production");
  if (rawNodeEnv === "production" && !authCookieSecure) {
    throw new Error("ProductRuntime config: secure auth cookies are required in production");
  }
  const authSessionTtlHours = positiveInteger(env, "AUTH_SESSION_TTL_HOURS", 168);
  if (authSessionTtlHours > 720) {
    throw new Error("ProductRuntime config: AUTH_SESSION_TTL_HOURS must be at most 720");
  }
  const authAllowedEmails = normalizedList(env, "AUTH_ALLOWED_EMAILS", 500);
  if (authAllowedEmails.some((email) => !/^[^@\s]+@[^@\s]+$/u.test(email))) {
    throw new Error("ProductRuntime config: AUTH_ALLOWED_EMAILS contains an invalid email");
  }
  const authAllowedDomains = normalizedList(env, "AUTH_ALLOWED_DOMAINS", 100);
  if (authAllowedDomains.some((domain) => !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(domain))) {
    throw new Error("ProductRuntime config: AUTH_ALLOWED_DOMAINS contains an invalid domain");
  }
  const workspaceOwnerEmails = normalizedList(env, "WORKSPACE_OWNER_EMAILS", 50);
  if (workspaceOwnerEmails.some((email) => !/^[^@\s]+@[^@\s]+$/u.test(email))) {
    throw new Error("ProductRuntime config: WORKSPACE_OWNER_EMAILS contains an invalid email");
  }
  if (rawNodeEnv === "production" && workspaceOwnerEmails.length === 0) {
    throw new Error("ProductRuntime config: WORKSPACE_OWNER_EMAILS is required in production");
  }
  const webhookSigningKeyFile = optional(env, "WEBHOOK_SIGNING_KEY_FILE");
  if (rawNodeEnv === "production" && webhookSigningKeyFile === undefined) {
    throw new Error("ProductRuntime config: WEBHOOK_SIGNING_KEY_FILE is required in production");
  }
  const accessRestricted = authAllowedEmails.length > 0 || authAllowedDomains.length > 0;
  if (accessRestricted && workspaceOwnerEmails.some((email) => {
    const domain = email.slice(email.lastIndexOf("@") + 1);
    return !authAllowedEmails.includes(email) && !authAllowedDomains.includes(domain);
  })) {
    throw new Error("ProductRuntime config: every workspace owner must satisfy the Google access policy");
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
  const runnerUrl = browserRunnerUrl(optional(env, "BROWSER_RUNNER_URL"));
  const browserRunnerTokenFile = optional(env, "BROWSER_RUNNER_TOKEN_FILE");
  if ((runnerUrl === undefined) !== (browserRunnerTokenFile === undefined)) {
    throw new Error("ProductRuntime config: Browser runner requires URL and token file together");
  }
  if (providerMode === "aerial" && runnerUrl === undefined) {
    throw new Error("ProductRuntime config: aerial mode requires the isolated Browser runner");
  }
  const workerLeaseMs = positiveInteger(env, "WORKER_LEASE_MS", 30_000);
  const workerHeartbeatMs = positiveInteger(env, "WORKER_HEARTBEAT_MS", 5_000);
  if (workerHeartbeatMs >= workerLeaseMs) {
    throw new Error("ProductRuntime config: WORKER_HEARTBEAT_MS must be less than WORKER_LEASE_MS");
  }
  const modelOrAgentId = nonEmpty(env, "MODEL_OR_AGENT_ID", providerMode === "aerial" ? "gpt-5.6-sol" : "deterministic-fake-v1");
  const imageModelId = optional(env, "IMAGE_MODEL_ID") ?? (providerMode === "fake" ? "deterministic-image-v1" : undefined);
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
    workflowSchedulePollMs: positiveIntegerAtMost(env, "WORKFLOW_SCHEDULE_POLL_MS", 1_000, 60_000),
    relayPollMs: positiveInteger(env, "RELAY_POLL_MS", 100),
    ...(webhookSigningKeyFile === undefined ? {} : { webhookSigningKeyFile }),
    webhookPollMs: positiveIntegerAtMost(env, "WEBHOOK_POLL_MS", 1_000, 60_000),
    webhookTimeoutMs: positiveIntegerAtMost(env, "WEBHOOK_TIMEOUT_MS", 10_000, 30_000),
    devAuthEnabled,
    googleAuthEnabled,
    ...(googleClientId === undefined ? {} : { googleClientId }),
    ...(googleClientSecret === undefined ? {} : { googleClientSecret }),
    ...(googleClientSecretFile === undefined ? {} : { googleClientSecretFile }),
    ...(redirectUri === undefined ? {} : { googleRedirectUri: redirectUri }),
    authAllowedEmails,
    authAllowedDomains,
    workspaceOwnerEmails,
    authSessionTtlMs: authSessionTtlHours * 60 * 60 * 1_000,
    authCookieSecure,
    providerMode,
    aerialBaseUrl: nonEmpty(env, "AERIAL_BASE_URL", "http://127.0.0.1:18181/v1"),
    ...(aerialApiKeyFile === undefined ? {} : { aerialApiKeyFile }),
    aerialTimeoutMs: positiveInteger(env, "AERIAL_TIMEOUT_MS", 180_000),
    ...(runnerUrl === undefined ? {} : { browserRunnerUrl: runnerUrl }),
    ...(browserRunnerTokenFile === undefined ? {} : { browserRunnerTokenFile }),
    browserRunnerTimeoutMs: positiveIntegerAtMost(env, "BROWSER_RUNNER_TIMEOUT_MS", 300_000, 300_000),
    imageGenerationEnabled: imageModelId !== undefined,
    ...(imageModelId === undefined ? {} : { imageModelId }),
  };
}
