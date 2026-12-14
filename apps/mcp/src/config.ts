export interface McpRuntimeConfig {
  nodeEnv: "development" | "test" | "production";
  host: string;
  port: number;
  canvasBaseUrl: string;
  canvasApiTimeoutMs: number;
  maxExportBytes: number;
  requestBodyLimitBytes: number;
  maxConcurrentRequests: number;
  allowedHosts: ReadonlySet<string>;
  allowedOrigins: ReadonlySet<string>;
}

type Env = Readonly<Record<string, string | undefined>>;

function integer(env: Env, key: string, fallback: number, minimum: number, maximum: number): number {
  const raw = env[key];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`CanvasMcp config: ${key} must be an integer from ${minimum} through ${maximum}`);
  }
  return value;
}

function nonEmpty(env: Env, key: string, fallback?: string): string {
  const value = env[key] ?? fallback;
  if (value === undefined || value.trim().length === 0) {
    throw new Error(`CanvasMcp config: ${key} must be non-empty`);
  }
  return value.trim();
}

function baseUrl(raw: string, production: boolean): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("CanvasMcp config: CANVAS_BASE_URL must be an absolute HTTP or HTTPS URL");
  }
  const localHttp = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
  if (
    (url.protocol !== "https:" && !localHttp)
    || (production && url.protocol !== "https:")
    || url.username !== ""
    || url.password !== ""
    || url.search !== ""
    || url.hash !== ""
  ) throw new Error("CanvasMcp config: CANVAS_BASE_URL must use HTTPS or loopback HTTP without credentials, query, or fragment");
  return url.toString().replace(/\/$/u, "");
}

function hosts(raw: string | undefined, production: boolean): ReadonlySet<string> {
  const values = new Set((raw ?? "")
    .split(",")
    .map((value) => value.trim().toLowerCase())
    .filter(Boolean));
  if (values.size > 50 || [...values].some((value) => value.length > 253 || !/^(?:\[[0-9a-f:]+\]|[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)$/u.test(value))) {
    throw new Error("CanvasMcp config: MCP_ALLOWED_HOSTS must contain bounded hostnames or IP literals");
  }
  if (production && values.size === 0) {
    throw new Error("CanvasMcp config: MCP_ALLOWED_HOSTS is required in production");
  }
  if (!production) {
    values.add("127.0.0.1");
    values.add("localhost");
    values.add("[::1]");
  }
  return values;
}

function origins(raw: string | undefined, production: boolean): ReadonlySet<string> {
  const result = new Set<string>();
  for (const value of (raw ?? "").split(",").map((item) => item.trim()).filter(Boolean)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error("CanvasMcp config: MCP_ALLOWED_ORIGINS must contain absolute HTTP or HTTPS origins");
    }
    const localHttp = url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
    if (
      (url.protocol !== "https:" && !localHttp)
      || (production && url.protocol !== "https:")
      || url.pathname !== "/"
      || url.search !== ""
      || url.hash !== ""
      || url.username !== ""
      || url.password !== ""
    ) {
      throw new Error("CanvasMcp config: MCP_ALLOWED_ORIGINS must contain origins without path, credentials, query, or fragment");
    }
    result.add(url.origin);
  }
  if (result.size > 50) throw new Error("CanvasMcp config: MCP_ALLOWED_ORIGINS must contain at most 50 origins");
  return result;
}

export function parseMcpRuntimeConfig(env: Env): McpRuntimeConfig {
  const rawNodeEnv = env["NODE_ENV"] ?? "development";
  if (rawNodeEnv !== "development" && rawNodeEnv !== "test" && rawNodeEnv !== "production") {
    throw new Error("CanvasMcp config: NODE_ENV is unsupported");
  }
  const production = rawNodeEnv === "production";
  return {
    nodeEnv: rawNodeEnv,
    host: nonEmpty(env, "HOST", "0.0.0.0"),
    port: integer(env, "PORT", 3100, 1, 65_535),
    canvasBaseUrl: baseUrl(nonEmpty(env, "CANVAS_BASE_URL"), production),
    canvasApiTimeoutMs: integer(env, "CANVAS_API_TIMEOUT_MS", 30_000, 1, 300_000),
    maxExportBytes: integer(env, "MCP_MAX_EXPORT_BYTES", 8 * 1_024 * 1_024, 1_024, 32 * 1_024 * 1_024),
    requestBodyLimitBytes: integer(env, "MCP_BODY_LIMIT_BYTES", 1 * 1_024 * 1_024, 1_024, 8 * 1_024 * 1_024),
    maxConcurrentRequests: integer(env, "MCP_MAX_CONCURRENT_REQUESTS", 32, 1, 256),
    allowedHosts: hosts(env["MCP_ALLOWED_HOSTS"], production),
    allowedOrigins: origins(env["MCP_ALLOWED_ORIGINS"], production),
  };
}

export function parseStdioConfig(argv: string[], env: Env) {
  const modes = argv.filter(value => value !== "--read-only");
  const mode = modes[0] ?? "--local";
  if (modes.length > 1 || (mode !== "--local" && mode !== "--project")) throw new Error("Usage: stdio.js [--local | --project] [--read-only]");
  const common = {
    readOnly: argv.includes("--read-only"),
    requestBodyLimitBytes: integer(env, "MCP_BODY_LIMIT_BYTES", 12 * 1024 * 1024, 1024, 32 * 1024 * 1024),
    maxExportBytes: integer(env, "MCP_MAX_EXPORT_BYTES", 16 * 1024 * 1024, 1024, 32 * 1024 * 1024),
    maxConcurrentRequests: integer(env, "MCP_MAX_CONCURRENT_REQUESTS", 8, 1, 256),
  };
  if (mode === "--local") return { ...common, mode: "local" as const, home: env.CANVAS_MCP_HOME };
  const projectId = nonEmpty(env, "CANVAS_PROJECT_ID");
  if (projectId.length > 240 || /[/\\]/u.test(projectId) || projectId === "." || projectId === "..") throw new Error("Invalid CANVAS_PROJECT_ID");
  return {
    ...common, mode: "project" as const, projectId,
    baseUrl: baseUrl(nonEmpty(env, "CANVAS_BASE_URL"), env.NODE_ENV === "production"), token: nonEmpty(env, "CANVAS_API_TOKEN"),
    timeoutMs: integer(env, "CANVAS_API_TIMEOUT_MS", 30_000, 1, 300_000),
  };
}
