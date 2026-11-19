import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const ENTRY_DIAGNOSIS_SCHEMA = "canvas-production-entry-diagnosis@1";
export const UNROUTED_404_RECOMMENDED_CHECKS = Object.freeze([
  "dns-resolution-and-cname",
  "containerapp-custom-domain-and-certificate",
  "containerapp-ingress-and-traffic-weights",
  "active-revision-and-replica-logs",
]);
export const DEACTIVATED_REVISION_RECOMMENDED_CHECKS = Object.freeze([
  "containerapp-revision-list-and-active-state",
  "containerapp-revision-activate-or-redeploy",
  "containerapp-ingress-and-traffic-weights",
]);

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;
const MAX_JSON_BYTES = 64 * 1024;
const MAX_HTML_BYTES = 512 * 1024;
const MAX_ERROR_SNIPPET_BYTES = 16 * 1024;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const EXPECTED_CALLBACK_LOCATION = "/?copilotError=session_expired";
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const ACA_STOPPED_HEADER_NAMES = [
  "x-ms-containerapp-status",
  "x-ms-containerapp-state",
  "x-ms-containerapp-revision-status",
];

const ACA_STOPPED_BODY_PATTERNS = [
  {
    signal: "azure-container-app-unavailable-title",
    pattern: /<title>\s*azure container app\s*-\s*unavailable\s*<\/title>/iu,
  },
  {
    signal: "container-app-stopped-message",
    pattern: /\bthis container app is stopped(?:\s+or does not exist)?\b/iu,
  },
  {
    signal: "container-app-currently-stopped-message",
    pattern: /\bcontainer app(?:\s+you have attempted to reach)?\s+is\s+(?:currently\s+)?(?:stopped|deactivated)\b/iu,
  },
  {
    signal: "container-app-revision-deactivated-message",
    pattern: /\bcontainer app\b[\s\S]{0,200}\brevision\b[\s\S]{0,80}\b(?:deactivated|stopped|inactive)\b/iu,
  },
];

export function matchAzureContainerAppStoppedSignature({ headers, body } = {}) {
  if (headers) {
    for (const headerName of ACA_STOPPED_HEADER_NAMES) {
      const value = typeof headers.get === "function" ? headers.get(headerName) : headers[headerName];
      if (typeof value === "string" && /\b(?:stopped|deactivated|inactive)\b/iu.test(value)) {
        return { detected: true, signal: `header:${headerName}` };
      }
    }
  }
  if (typeof body === "string" && body.length > 0) {
    for (const { signal, pattern } of ACA_STOPPED_BODY_PATTERNS) {
      if (pattern.test(body)) {
        return { detected: true, signal };
      }
    }
  }
  return { detected: false, signal: null };
}

function positiveIntegerString(value, name) {
  if (!/^\d+$/u.test(value)) throw new Error(`${name} must be a positive integer`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) throw new Error(`${name} must be a positive integer`);
  return parsed;
}

function booleanString(value, name) {
  if (value !== "true" && value !== "false") throw new Error(`${name} must be true or false`);
  return value === "true";
}

function semverString(value, name) {
  if (typeof value !== "string" || !SEMVER.test(value)) {
    throw new Error(`${name} must be a semver string in major.minor.patch form`);
  }
  return value;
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
  ) {
    throw new Error(`${name} must be an origin URL without credentials, path, query, or fragment`);
  }
  const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !loopback) {
    throw new Error(`${name} must use HTTPS or loopback HTTP`);
  }
  return parsed.origin;
}

function resolveRealWithTail(targetPath) {
  let cursor = targetPath;
  const tail = [];
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) break;
    tail.unshift(basename(cursor));
    cursor = parent;
  }
  const realBase = existsSync(cursor) ? realpathSync(cursor) : cursor;
  return tail.length === 0 ? realBase : join(realBase, ...tail);
}

function isGitIgnored(root, target) {
  const result = spawnSync("git", ["check-ignore", "--quiet", "--", target], {
    cwd: root,
    windowsHide: true,
  });
  return !result.error && result.status === 0;
}

export function resolveDiagnosisOutputPath(outputPath, { repoRoot = REPOSITORY_ROOT, cwd = process.cwd() } = {}) {
  if (typeof outputPath !== "string" || outputPath.trim() === "" || outputPath.trim() !== outputPath) {
    throw new Error("--output must be a non-empty file path without leading or trailing whitespace");
  }
  if (outputPath.endsWith("/") || outputPath.endsWith("\\")) {
    throw new Error("--output must be a file path, not a directory");
  }
  const destination = resolve(cwd, outputPath);
  if (existsSync(destination) && lstatSync(destination).isDirectory()) {
    throw new Error("--output must be a file path, not a directory");
  }
  const realRoot = realpathSync(repoRoot);
  const realDestination = resolveRealWithTail(destination);
  const rel = relative(realRoot, realDestination);
  const insideRepo = rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
  if (insideRepo) {
    const segments = rel.split(/[\\/]+/u).filter(Boolean);
    if (segments.length < 2 || segments.includes(".git")) {
      throw new Error("--output inside the repository must be inside a Git-ignored directory");
    }
    const posixPath = segments.join("/");
    const parentDir = `${segments.slice(0, -1).join("/")}/`;
    if (!isGitIgnored(realRoot, posixPath) || !isGitIgnored(realRoot, parentDir)) {
      throw new Error("--output inside the repository must be inside a Git-ignored directory");
    }
  }
  return realDestination;
}

export function parseEntryDiagnosisArgs(argv, context = {}) {
  const values = new Map();
  const supported = new Set([
    "--product-url",
    "--expected-version",
    "--google-access-restricted",
    "--request-timeout-ms",
    "--output",
  ]);
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index];
    const value = argv[index + 1];
    if (name === undefined || !supported.has(name)) {
      throw new Error(`Unsupported argument: ${name ?? "<missing>"}`);
    }
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Missing value for ${name}`);
    }
    if (values.has(name)) {
      throw new Error(`Duplicate argument: ${name}`);
    }
    values.set(name, value);
  }
  const productUrl = values.get("--product-url");
  if (productUrl === undefined) {
    throw new Error("Missing required argument: --product-url");
  }
  const expectedVersion = values.has("--expected-version")
    ? semverString(values.get("--expected-version"), "--expected-version")
    : undefined;
  const googleAccessRestricted = values.has("--google-access-restricted")
    ? booleanString(values.get("--google-access-restricted"), "--google-access-restricted")
    : undefined;
  const requestTimeoutMs = positiveIntegerString(
    values.get("--request-timeout-ms") ?? String(DEFAULT_REQUEST_TIMEOUT_MS),
    "--request-timeout-ms",
  );
  const output = values.has("--output")
    ? resolveDiagnosisOutputPath(values.get("--output"), context)
    : undefined;
  return {
    productUrl: baseUrl(productUrl, "--product-url"),
    expectedVersion,
    googleAccessRestricted,
    requestTimeoutMs,
    output,
  };
}

function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function cancelBody(response) {
  await response.body?.cancel?.().catch(() => {});
}

async function readBoundedText(response, maxBytes, label) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`${label} response exceeded ${maxBytes} bytes`);
    }
    return text;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new Error(`${label} response exceeded ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

async function readBoundedSnippet(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== "function") {
    const text = await response.text().catch(() => "");
    return Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - total;
      if (value.byteLength >= remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } catch {
    await reader.cancel().catch(() => {});
  } finally {
    reader.releaseLock?.();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

async function detectAzureContainerAppStopped(response) {
  const headerMatch = matchAzureContainerAppStoppedSignature({ headers: response.headers });
  if (headerMatch.detected) {
    await cancelBody(response);
    return headerMatch;
  }
  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  const inspectableBody = contentType === ""
    || contentType.includes("text/html")
    || contentType.includes("text/plain")
    || contentType.includes("application/xhtml");
  if (!inspectableBody) {
    await cancelBody(response);
    return { detected: false, signal: null };
  }
  const snippet = await readBoundedSnippet(response, MAX_ERROR_SNIPPET_BYTES);
  return matchAzureContainerAppStoppedSignature({ body: snippet });
}

async function readBoundedJson(response, label) {
  const text = await readBoundedText(response, MAX_JSON_BYTES, label);
  try {
    return { parsed: JSON.parse(text), invalidJson: false };
  } catch {
    return { parsed: undefined, invalidJson: true };
  }
}

async function executeProbe({ path, expectedStatus, productUrl, fetchImpl, now, requestTimeoutMs, evaluate }) {
  const startedAt = now();
  const controller = new AbortController();
  let timer;
  let receivedStatus = null;
  const timeoutError = new Error(`${path} timed out after ${requestTimeoutMs}ms`);
  timeoutError.name = "AbortError";

  try {
    const outcome = await Promise.race([
      (async () => {
        const response = await fetchImpl(`${productUrl}${path}`, {
          method: "GET",
          headers: { "user-agent": "societas-canvas-entry-diagnostics" },
          redirect: "manual",
          signal: controller.signal,
        });
        receivedStatus = response.status;
        return await evaluate(response);
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(timeoutError);
        }, requestTimeoutMs);
      }),
    ]);
    return {
      path,
      expectedStatus,
      status: receivedStatus,
      ...outcome,
      latencyMs: Math.max(0, now() - startedAt),
    };
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
    const networkError = !timedOut && receivedStatus === null;
    const message = timedOut
      ? `${path} timed out after ${requestTimeoutMs}ms`
      : error instanceof Error ? error.message : String(error);
    return {
      path,
      expectedStatus,
      status: receivedStatus,
      ok: false,
      latencyMs: Math.max(0, now() - startedAt),
      error: message,
      details: {
        timedOut,
        networkError,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

async function evaluateHomepage(response, expectedVersion) {
  const contentType = response.headers.get("content-type") ?? null;
  const location = response.headers.get("location") ?? null;
  if (response.status !== 200) {
    const stoppedInfo = response.status === 404
      ? await detectAzureContainerAppStopped(response)
      : (await cancelBody(response), { detected: false, signal: null });
    return {
      ok: false,
      error: `/ returned HTTP ${response.status}`,
      details: {
        observedVersion: null,
        expectedVersion: expectedVersion ?? null,
        versionEvaluated: false,
        contentType,
        ...(location !== null ? { location } : {}),
        ...(stoppedInfo.detected ? {
          azureContainerAppStopped: true,
          azureContainerAppSignal: stoppedInfo.signal,
        } : {}),
      },
    };
  }
  const html = await readBoundedText(response, MAX_HTML_BYTES, "/");
  const versionTags = (html.match(/<meta\b[^>]*>/giu) ?? []).filter((tag) =>
    /\sname\s*=\s*["']canvas-version["']/iu.test(tag),
  );
  const rawContent = versionTags.length === 1
    ? versionTags[0].match(/\scontent\s*=\s*["']([^"']*)["']/iu)?.[1] ?? null
    : null;
  const validSemver = typeof rawContent === "string" && SEMVER.test(rawContent);
  const observedVersion = rawContent !== null && rawContent !== "" ? rawContent : null;
  let error = null;
  if (versionTags.length === 0) {
    error = "Missing <meta name=\"canvas-version\"> tag";
  } else if (versionTags.length > 1) {
    error = "Ambiguous multiple <meta name=\"canvas-version\"> tags";
  } else if (!validSemver) {
    error = `Invalid canvas-version meta value: ${rawContent ?? "<missing>"}`;
  } else if (expectedVersion !== undefined && rawContent !== expectedVersion) {
    error = `Expected canvas-version ${expectedVersion}, observed ${rawContent}`;
  }
  return {
    ok: error === null,
    error,
    details: {
      observedVersion,
      expectedVersion: expectedVersion ?? null,
      versionMetaCount: versionTags.length,
      versionEvaluated: true,
      contentType,
    },
  };
}

async function evaluateJsonContract(path, response, expectedStatus, validate) {
  const contentType = response.headers.get("content-type") ?? null;
  const location = response.headers.get("location") ?? null;
  if (response.status !== expectedStatus) {
    let bodyStatus = null;
    let stoppedInfo = { detected: false, signal: null };
    if (contentType?.toLowerCase().includes("application/json")) {
      stoppedInfo = response.status === 404
        ? matchAzureContainerAppStoppedSignature({ headers: response.headers })
        : stoppedInfo;
      const { parsed } = await readBoundedJson(response, path).catch(() => ({ parsed: undefined }));
      if (isPlainObject(parsed) && typeof parsed.status === "string") {
        bodyStatus = parsed.status;
      }
    } else if (response.status === 404) {
      stoppedInfo = await detectAzureContainerAppStopped(response);
    } else {
      await cancelBody(response);
    }
    return {
      ok: false,
      error: `${path} returned HTTP ${response.status} (expected ${expectedStatus})`,
      details: {
        contentType,
        ...(bodyStatus !== null ? { bodyStatus } : {}),
        ...(location !== null ? { location } : {}),
        ...(stoppedInfo.detected ? {
          azureContainerAppStopped: true,
          azureContainerAppSignal: stoppedInfo.signal,
        } : {}),
      },
    };
  }
  const { parsed, invalidJson } = await readBoundedJson(response, path);
  if (invalidJson) {
    return {
      ok: false,
      error: `${path} did not return valid JSON`,
      details: {
        invalidJson: true,
        contentType,
      },
    };
  }
  return validate(parsed, contentType);
}

function validateAuthConfig(body, contentType, googleAccessRestricted) {
  const isObj = isPlainObject(body);
  const googleEnabled = isObj && typeof body.googleEnabled === "boolean" ? body.googleEnabled : null;
  const developmentAuth = isObj && typeof body.developmentAuth === "boolean" ? body.developmentAuth : null;
  const accessRestricted = isObj && typeof body.accessRestricted === "boolean" ? body.accessRestricted : null;
  const issues = [];
  if (!isObj) {
    issues.push("body must be a JSON object");
  } else {
    if (body.googleEnabled !== true) issues.push(`googleEnabled=${String(body.googleEnabled)} (expected true)`);
    if (body.developmentAuth !== false) issues.push(`developmentAuth=${String(body.developmentAuth)} (expected false)`);
    if (typeof body.accessRestricted !== "boolean") {
      issues.push(`accessRestricted=${String(body.accessRestricted)} (expected boolean)`);
    } else if (googleAccessRestricted !== undefined && body.accessRestricted !== googleAccessRestricted) {
      issues.push(`accessRestricted=${body.accessRestricted} (expected ${googleAccessRestricted})`);
    }
  }
  return {
    ok: issues.length === 0,
    error: issues.length === 0 ? null : `/api/auth/config policy mismatch: ${issues.join(", ")}`,
    details: {
      googleEnabled,
      developmentAuth,
      accessRestricted,
      expectedAccessRestricted: googleAccessRestricted ?? null,
      contentType,
    },
  };
}

function classifyEntryRoutes(routes) {
  const root = routes["/"];
  const health = routes["/health"];
  const ready = routes["/ready"];
  const authConfig = routes["/api/auth/config"];
  const copilotAccount = routes["/api/account/github-copilot"];
  const copilotCallback = routes["/api/auth/github-copilot/callback"];
  const all = [root, health, ready, authConfig, copilotAccount, copilotCallback];

  if (all.every((route) => route.ok)) {
    return {
      classification: "healthy",
      recommendedChecks: [],
      remediation: null,
    };
  }
  if (root.status === 404 && health.status === 404 && ready.status === 404) {
    if ([root, health, ready].some((route) => route.details?.azureContainerAppStopped === true)) {
      return {
        classification: "container_app_revision_deactivated",
        recommendedChecks: [...DEACTIVATED_REVISION_RECOMMENDED_CHECKS],
        remediation:
          "Ingress, DNS, and TLS reached Azure Container Apps, but the app or active revision is stopped/deactivated. "
          + "Inspect revisions with `az containerapp revision list` and reactivate an existing revision with "
          + "`az containerapp revision activate` or deploy a new revision.",
      };
    }
    return {
      classification: "ingress_or_domain_unrouted_404",
      recommendedChecks: [...UNROUTED_404_RECOMMENDED_CHECKS],
      remediation:
        "Core routes returned HTTP 404 without an Azure Container Apps stopped-revision page. "
        + "Verify DNS/CNAME resolution, custom domain and certificate bindings, and ingress routing.",
    };
  }
  if ([health, ready].some((route) =>
    (route.status !== null && route.status >= 500 && route.status <= 599)
    || route.details?.timedOut === true
    || route.details?.networkError === true,
  )) {
    return {
      classification: "revision_unavailable_5xx",
      recommendedChecks: [
        "active-revision-and-replica-logs",
        "containerapp-ingress-and-traffic-weights",
        "containerapp-replica-health-and-readiness",
      ],
      remediation:
        "Core health or readiness probes failed with 5xx, timeout, or network error. "
        + "Inspect active revision state, replica health, and container logs.",
    };
  }
  const hasVersionDrift = root.status === 200 && root.details?.versionEvaluated === true && !root.ok;
  const hasAuthPolicyDrift = authConfig.status === 200 && authConfig.details?.invalidJson !== true && !authConfig.ok;
  if (
    root.status === 200
    && health.ok
    && ready.ok
    && authConfig.status === 200
    && authConfig.details?.invalidJson !== true
    && copilotAccount.ok
    && copilotCallback.ok
    && (hasVersionDrift || hasAuthPolicyDrift)
  ) {
    return {
      classification: "version_or_policy_drift",
      recommendedChecks: [
        "deployed-image-and-canvas-version",
        "containerapp-auth-config-and-env",
      ],
      remediation:
        "Core routes are reachable, but deployed version or auth policy drifted from expectations. "
        + "Verify the deployed image tag and Container App auth environment configuration.",
    };
  }
  return {
    classification: "partial_route_failure",
    recommendedChecks: [
      "containerapp-ingress-and-traffic-weights",
      "active-revision-and-replica-logs",
      "product-route-handlers-and-static-assets",
    ],
    remediation:
      "Some routes succeeded while others failed unexpectedly. "
      + "Inspect ingress traffic weights, active revision logs, and product route handlers.",
  };
}

export async function diagnoseProductionEntry(options, dependencies = {}) {
  const productUrl = baseUrl(options.productUrl, "productUrl");
  const expectedVersion = options.expectedVersion === undefined
    ? undefined
    : semverString(options.expectedVersion, "expectedVersion");
  const googleAccessRestricted = options.googleAccessRestricted;
  if (googleAccessRestricted !== undefined && typeof googleAccessRestricted !== "boolean") {
    throw new Error("googleAccessRestricted must be a boolean");
  }
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  if (!Number.isSafeInteger(requestTimeoutMs) || requestTimeoutMs <= 0) {
    throw new Error("requestTimeoutMs must be a positive integer");
  }

  const fetchImpl = dependencies.fetchImpl ?? fetch;
  const now = dependencies.now ?? Date.now;

  const probeSpecs = [
    {
      path: "/",
      expectedStatus: 200,
      evaluate: (response) => evaluateHomepage(response, expectedVersion),
    },
    {
      path: "/health",
      expectedStatus: 200,
      evaluate: (response) => evaluateJsonContract("/health", response, 200, (body, contentType) => {
        const bodyStatus = isPlainObject(body) && typeof body.status === "string" ? body.status : null;
        const ok = isPlainObject(body) && body.status === "ok";
        return {
          ok,
          error: ok ? null : '/health expected JSON { status: "ok" }',
          details: { bodyStatus, contentType },
        };
      }),
    },
    {
      path: "/ready",
      expectedStatus: 200,
      evaluate: (response) => evaluateJsonContract("/ready", response, 200, (body, contentType) => {
        const bodyStatus = isPlainObject(body) && typeof body.status === "string" ? body.status : null;
        const ok = isPlainObject(body) && body.status === "ready";
        return {
          ok,
          error: ok ? null : '/ready expected JSON { status: "ready" }',
          details: { bodyStatus, contentType },
        };
      }),
    },
    {
      path: "/api/auth/config",
      expectedStatus: 200,
      evaluate: (response) => evaluateJsonContract("/api/auth/config", response, 200, (body, contentType) =>
        validateAuthConfig(body, contentType, googleAccessRestricted),
      ),
    },
    {
      path: "/api/account/github-copilot",
      expectedStatus: 401,
      evaluate: (response) => evaluateJsonContract("/api/account/github-copilot", response, 401, (body, contentType) => {
        const errorCode = isPlainObject(body) && isPlainObject(body.error) && typeof body.error.code === "string"
          ? body.error.code
          : null;
        const ok = errorCode === "authentication_required";
        return {
          ok,
          error: ok ? null : '/api/account/github-copilot expected JSON error.code="authentication_required"',
          details: { errorCode, contentType },
        };
      }),
    },
    {
      path: "/api/auth/github-copilot/callback",
      expectedStatus: 302,
      evaluate: async (response) => {
        const stoppedInfo = response.status === 404
          ? await detectAzureContainerAppStopped(response)
          : (await cancelBody(response), { detected: false, signal: null });
        const location = response.headers.get("location") ?? null;
        let error = null;
        if (response.status !== 302) {
          error = `/api/auth/github-copilot/callback returned HTTP ${response.status} (expected 302)`;
        } else if (location !== EXPECTED_CALLBACK_LOCATION) {
          error = `/api/auth/github-copilot/callback returned location ${location ?? "<missing>"} (expected ${EXPECTED_CALLBACK_LOCATION})`;
        }
        return {
          ok: error === null,
          error,
          details: {
            location,
            expectedLocation: EXPECTED_CALLBACK_LOCATION,
            ...(stoppedInfo.detected ? {
              azureContainerAppStopped: true,
              azureContainerAppSignal: stoppedInfo.signal,
            } : {}),
          },
        };
      },
    },
  ];

  const results = await Promise.all(probeSpecs.map((spec) => executeProbe({
    path: spec.path,
    expectedStatus: spec.expectedStatus,
    productUrl,
    fetchImpl,
    now,
    requestTimeoutMs,
    evaluate: spec.evaluate,
  })));
  const routes = Object.fromEntries(results.map((result) => [result.path, result]));
  const { classification, recommendedChecks, remediation } = classifyEntryRoutes(routes);
  const observedVersion = routes["/"].details?.observedVersion ?? null;

  return {
    schema: ENTRY_DIAGNOSIS_SCHEMA,
    status: classification === "healthy" ? "healthy" : "unhealthy",
    classification,
    productionWrites: false,
    productUrl,
    checkedAt: new Date(now()).toISOString(),
    expectedVersion: expectedVersion ?? null,
    observedVersion,
    googleAccessRestricted: googleAccessRestricted ?? null,
    routes,
    recommendedChecks,
    remediation,
  };
}

function writeDiagnosisReport(outputPath, report) {
  const safePath = resolveDiagnosisOutputPath(outputPath);
  mkdirSync(dirname(safePath), { recursive: true });
  const verifiedPath = resolveDiagnosisOutputPath(outputPath);
  writeFileSync(verifiedPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
}

async function main() {
  const options = parseEntryDiagnosisArgs(process.argv.slice(2));
  const report = await diagnoseProductionEntry(options);
  const serialized = `${JSON.stringify(report, null, 2)}\n`;
  if (options.output !== undefined) {
    writeDiagnosisReport(options.output, report);
  }
  process.stdout.write(serialized);
  if (report.classification !== "healthy") {
    process.exitCode = 1;
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
