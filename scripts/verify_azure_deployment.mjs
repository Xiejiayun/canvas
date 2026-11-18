import { pathToFileURL } from "node:url";

const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_INTERVAL_MS = 5_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 64 * 1024;

function positiveInteger(value, name) {
  if (!/^\d+$/u.test(value)) throw new Error(`${name} must be a positive integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

function boolean(value, name) {
  if (value !== "true" && value !== "false") throw new Error(`${name} must be true or false`);
  return value === "true";
}

function baseUrl(value, name) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute HTTP or HTTPS URL`);
  }
  if (
    (parsed.protocol !== "http:" && parsed.protocol !== "https:")
    || parsed.username !== ""
    || parsed.password !== ""
    || parsed.search !== ""
    || parsed.hash !== ""
    || (parsed.pathname !== "" && parsed.pathname !== "/")
  ) throw new Error(`${name} must be an origin URL without credentials, path, query, or fragment`);
  const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !loopback) throw new Error(`${name} must use HTTPS or loopback HTTP`);
  return parsed.origin;
}

export function parseVerifierArgs(argv) {
  const values = new Map();
  const supported = new Set([
    "--product-url",
    "--mcp-url",
    "--google-access-restricted",
    "--timeout-ms",
    "--interval-ms",
    "--request-timeout-ms",
  ]);
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (name === undefined || !supported.has(name)) throw new Error(`Unsupported argument: ${name ?? "<missing>"}`);
    if (value === undefined || value.startsWith("--")) throw new Error(`Missing value for ${name}`);
    if (values.has(name)) throw new Error(`Duplicate argument: ${name}`);
    values.set(name, value);
  }
  const productUrl = values.get("--product-url");
  const mcpUrl = values.get("--mcp-url");
  if (productUrl === undefined) throw new Error("Missing required argument: --product-url");
  if (mcpUrl === undefined) throw new Error("Missing required argument: --mcp-url");
  return {
    productUrl: baseUrl(productUrl, "--product-url"),
    mcpUrl: baseUrl(mcpUrl, "--mcp-url"),
    googleAccessRestricted: boolean(values.get("--google-access-restricted") ?? "false", "--google-access-restricted"),
    timeoutMs: positiveInteger(values.get("--timeout-ms") ?? String(DEFAULT_TIMEOUT_MS), "--timeout-ms"),
    intervalMs: positiveInteger(values.get("--interval-ms") ?? String(DEFAULT_INTERVAL_MS), "--interval-ms"),
    requestTimeoutMs: positiveInteger(
      values.get("--request-timeout-ms") ?? String(DEFAULT_REQUEST_TIMEOUT_MS),
      "--request-timeout-ms",
    ),
  };
}

async function readJson(response, label) {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new Error(`${label} returned content-type ${contentType || "<missing>"}`);
  }
  const body = await response.text();
  if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) throw new Error(`${label} response exceeded ${MAX_RESPONSE_BYTES} bytes`);
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${label} did not return valid JSON`);
  }
}

async function checkEndpoint(check, fetchImpl, requestTimeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestTimeoutMs);
  try {
    const response = await fetchImpl(check.url, {
      headers: { accept: "application/json", "user-agent": "societas-canvas-azure-verifier" },
      redirect: "error",
      signal: controller.signal,
    });
    if (response.status !== 200) throw new Error(`${check.label} returned HTTP ${response.status}`);
    const body = await readJson(response, check.label);
    check.validate(body);
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`${check.label} timed out after ${requestTimeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function status(expected) {
  return (body) => {
    if (typeof body !== "object" || body === null || Array.isArray(body) || body.status !== expected) {
      throw new Error(`expected JSON status=${expected}`);
    }
  };
}

function googleAuthConfig(body, googleAccessRestricted) {
  if (
    typeof body !== "object"
    || body === null
    || Array.isArray(body)
    || body.googleEnabled !== true
    || body.developmentAuth !== false
    || body.accessRestricted !== googleAccessRestricted
  ) {
    throw new Error(`expected Google auth enabled, development auth disabled, and accessRestricted=${googleAccessRestricted}`);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function verifyAzureDeployment(options, dependencies = {}) {
  const productUrl = baseUrl(options.productUrl, "productUrl");
  const mcpUrl = baseUrl(options.mcpUrl, "mcpUrl");
  const googleAccessRestricted = options.googleAccessRestricted ?? false;
  if (typeof googleAccessRestricted !== "boolean") throw new Error("googleAccessRestricted must be a boolean");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  for (const [value, name] of [[timeoutMs, "timeoutMs"], [intervalMs, "intervalMs"], [requestTimeoutMs, "requestTimeoutMs"]]) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
  }

  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const now = dependencies.now ?? Date.now;
  const wait = dependencies.sleep ?? sleep;
  const log = dependencies.log ?? ((message) => console.info(message));
  const checks = [
    { label: "Product health", url: `${productUrl}/health`, validate: status("ok") },
    { label: "Product readiness", url: `${productUrl}/ready`, validate: status("ready") },
    { label: "Google auth config", url: `${productUrl}/api/auth/config`, validate: (body) => googleAuthConfig(body, googleAccessRestricted) },
    { label: "MCP health", url: `${mcpUrl}/health`, validate: status("ok") },
    { label: "MCP readiness", url: `${mcpUrl}/ready`, validate: status("ready") },
  ];
  const deadline = now() + timeoutMs;
  let attempt = 0;
  let failures = [];

  do {
    attempt += 1;
    const results = await Promise.allSettled(checks.map((check) => checkEndpoint(check, fetchImpl, requestTimeoutMs)));
    failures = results.flatMap((result, index) => result.status === "fulfilled"
      ? []
      : [`${checks[index].label}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`]);
    if (failures.length === 0) {
      log(`Azure deployment smoke checks passed on attempt ${attempt}.`);
      return;
    }
    if (now() >= deadline) break;
    log(`Azure deployment is not ready (attempt ${attempt}): ${failures.join("; ")}`);
    await wait(Math.min(intervalMs, Math.max(1, deadline - now())));
  } while (now() < deadline);

  const bothProductEntry404 = failures.includes("Product health: Product health returned HTTP 404")
    && failures.includes("Product readiness: Product readiness returned HTTP 404");
  const hint = bothProductEntry404
    ? " (hint: both /health and /ready returned HTTP 404; check custom domain binding, DNS/ingress routing, and active revision traffic weights)"
    : "";
  throw new Error(`Azure deployment smoke checks failed after ${attempt} attempt(s): ${failures.join("; ")}${hint}`);
}

async function main() {
  const options = parseVerifierArgs(process.argv.slice(2));
  await verifyAzureDeployment(options);
}

if (process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
