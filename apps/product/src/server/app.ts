import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { PassThrough } from "node:stream";
import { promisify } from "node:util";
import { brotliCompress as brotliCompressCallback, constants as zlibConstants, gzip as gzipCallback } from "node:zlib";
import { isDiagramType, parseHtmlAppPurpose } from "@societas/prototype-artifacts";
import { generateRequestedArtifact } from "@societas/product-runtime";
import { parseArtifactEditInput } from "@societas/product-runtime/artifact-edit-input";
import { ARTIFACT_CAPABILITIES_HEADER, ArtifactCompatibilityError, parseArtifactCapabilitiesHeader } from "@societas/product-runtime/artifact-compatibility";
import { parsePrototypeGenerationImages } from "@societas/product-runtime/generation-images";
import { GENERATION_REQUEST_BODY_LIMIT } from "../generation-request-limits.js";
import {
  assertPublicModelEndpoint,
  normalizeModelConnectionDraft,
  probeModelConnection,
  type GenerationRequestCallbacks,
  type GitHubCopilotIntegration,
  type HtmlAppInspector,
  type ProductRuntimeApiHandler,
} from "@societas/product-runtime";
import { OpenAiPrototypeGenerationProvider } from "@societas/product-runtime/prototype-generation-provider";
import { GenerationInteractionBroker } from "./generation-interactions.js";
import { registerGitHubCopilotRoutes } from "./github-copilot.js";
import { GenerationFailure, generationFailureDetails } from "@societas/product-runtime/generation-failure";
import { createGenerationLog } from "./generation-logging.js";
import { GenerationDeploymentGate } from "./generation-deployment.js";

import {
  registerGoogleAuthRoutes,
  type ProductAuthService,
  type ProductRequestIdentity,
} from "./google-auth.js";

export interface ApiHandlerResponse {
  statusCode: number;
  body: unknown;
  headers?: Record<string, string>;
}

export type ApiHandler = ProductRuntimeApiHandler;

export interface ProductApiHandlers {
  workspace: ApiHandler;
  workflowGraph: ApiHandler;
  workflowRun: ApiHandler;
  workflowSchedule: ApiHandler;
  boardCommand: ApiHandler;
  candidateApply: ApiHandler;
  undoRedo: ApiHandler;
  presence: ApiHandler;
  agentLifecycle: ApiHandler;
}

export interface ProductRuntimeReadiness {
  isReady(): boolean;
}

export interface ProductRateLimitOptions {
  windowMs: number;
  authMax: number;
  readMax: number;
  writeMax: number;
  maxEntries: number;
  now?: () => number;
}

export interface ProductHttpBoundaryOptions {
  production: boolean;
  publicOrigin?: string;
  trustProxyHops: number;
  headersTimeoutMs: number;
  requestTimeoutMs: number;
  handlerExecutionTimeoutMs: number;
  keepAliveTimeoutMs: number;
  maxHeadersCount: number;
  maxRequestsPerSocket: number;
  rateLimit: ProductRateLimitOptions;
}

export interface ProductServerOptions {
  htmlAppInspector?: HtmlAppInspector;
  generationDeploymentGate?: GenerationDeploymentGate;
  generationInteractions?: GenerationInteractionBroker;
  githubCopilot?: GitHubCopilotIntegration;
  apiHandlers?: ProductApiHandlers;
  logger?: boolean;
  runtime?: ProductRuntimeReadiness;
  serveStatic?: boolean;
  staticRoot?: string;
  auth?: ProductAuthService;
  httpBoundary?: ProductHttpBoundaryOptions;
  modelFetch?: typeof fetch;
}

const DEFAULT_HTTP_BOUNDARY: ProductHttpBoundaryOptions = {
  production: false,
  trustProxyHops: 0,
  headersTimeoutMs: 66_000,
  requestTimeoutMs: 330_000,
  handlerExecutionTimeoutMs: 300_000,
  keepAliveTimeoutMs: 65_000,
  maxHeadersCount: 64,
  maxRequestsPerSocket: 1_000,
  rateLimit: {
    windowMs: 60_000,
    authMax: 30,
    readMax: 600,
    writeMax: 120,
    maxEntries: 10_000,
  },
};

const brotliCompressAsync = promisify(brotliCompressCallback);
const gzipAsync = promisify(gzipCallback);
const COMPRESSION_MIN_BYTES = 1_024;
const BROTLI_MAX_PAYLOAD_BYTES = 256 * 1_024;
const DYNAMIC_BROTLI_QUALITY = 3;
const IMMUTABLE_STATIC_CACHE_CONTROL = "public, max-age=31536000, immutable";
const PRIVATE_IMMUTABLE_API_CACHE_CONTROL = "private, max-age=31536000, immutable";
const STATIC_REVALIDATE_CACHE_CONTROL = "no-cache";
const STATIC_PRECOMPRESSED_EXTENSIONS = new Set([".br", ".gz"]);
const DYNAMIC_COMPRESS_TYPES = new Set([
  "application/json",
  "application/javascript",
  "application/ecmascript",
  "application/xml",
  "application/xhtml+xml",
  "application/wasm",
  "application/manifest+json",
  "application/problem+json",
  "image/svg+xml",
]);
const NON_COMPRESSIBLE_TYPES = new Set([
  "application/x-ndjson",
  "text/event-stream",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/avif",
  "image/gif",
  "font/woff2",
  "font/woff",
  "application/zip",
  "application/gzip",
  "application/x-gzip",
  "application/br",
  "model/gltf-binary",
  "application/pdf",
  "application/octet-stream",
]);

function normalizeContentType(header: unknown): string {
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== "string") return "";
  return (value.split(";", 1)[0] ?? "").trim().toLowerCase();
}

function isCompressibleContentType(contentType: string): boolean {
  if (contentType.length === 0 || NON_COMPRESSIBLE_TYPES.has(contentType)) return false;
  if (contentType.startsWith("text/")) return true;
  if (DYNAMIC_COMPRESS_TYPES.has(contentType)) return true;
  return contentType.endsWith("+json") || contentType.endsWith("+xml");
}

function appendVaryHeader(reply: FastifyReply, token: string): void {
  const existing = reply.getHeader("vary");
  const normalizedTarget = token.toLowerCase();
  const currentList = existing === undefined
    ? []
    : (Array.isArray(existing) ? existing.map(String) : [String(existing)])
      .flatMap((entry) => entry.split(","))
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0);
  if (currentList.some((entry) => entry === "*" || entry.toLowerCase() === normalizedTarget)) {
    return;
  }
  currentList.push(token);
  reply.header("vary", currentList.join(", "));
}

function negotiateCompressionEncoding(
  acceptEncodingHeader: string | string[] | undefined,
  allowBrotli = true,
): "br" | "gzip" | undefined {
  if (acceptEncodingHeader === undefined) return undefined;
  const raw = Array.isArray(acceptEncodingHeader) ? acceptEncodingHeader.join(",") : acceptEncodingHeader;
  if (raw.trim().length === 0) return undefined;
  let brQ = -1;
  let gzipQ = -1;
  let wildcardQ = -1;
  for (const part of raw.split(",")) {
    const segments = part.trim().split(";");
    const encoding = (segments[0] ?? "").trim().toLowerCase();
    if (encoding.length === 0) continue;
    let q = 1;
    for (let index = 1; index < segments.length; index += 1) {
      const param = segments[index]!.trim().toLowerCase();
      if (!param.startsWith("q=")) continue;
      const parsed = Number(param.slice(2));
      q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
      break;
    }
    if (encoding === "br") brQ = Math.max(brQ, q);
    else if (encoding === "gzip" || encoding === "x-gzip") gzipQ = Math.max(gzipQ, q);
    else if (encoding === "*") wildcardQ = Math.max(wildcardQ, q);
  }
  const effectiveBr = allowBrotli && brQ >= 0 ? brQ : 0;
  const effectiveGzip = gzipQ >= 0 ? gzipQ : (wildcardQ > 0 ? wildcardQ : 0);
  if (effectiveBr <= 0 && effectiveGzip <= 0) return undefined;
  return effectiveBr >= effectiveGzip && effectiveBr > 0 ? "br" : "gzip";
}

function weakenStrongEtag(etag: string): string {
  const trimmed = etag.trim();
  if (trimmed.length === 0 || trimmed.startsWith("W/") || trimmed.startsWith("w/")) return trimmed;
  return `W/${trimmed}`;
}

function isContentAddressedImmutableApiAsset(request: FastifyRequest, pathname: string, reply: FastifyReply): boolean {
  if ((request.method !== "GET" && request.method !== "HEAD") || reply.statusCode !== 200) return false;
  if (/^\/api\/projects\/[^/]+\/image-assets\/[^/]+\/content$/u.test(pathname)) {
    const rawHeaderHash = reply.getHeader("x-canvas-content-hash");
    const existingCacheControl = reply.getHeader("cache-control");
    return (typeof rawHeaderHash === "string" && rawHeaderHash.length > 0)
      || existingCacheControl === PRIVATE_IMMUTABLE_API_CACHE_CONTROL;
  }
  if (/^\/api(?:\/v1)?\/projects\/[^/]+\/artifact-resources\/[^/]+$/u.test(pathname)) {
    const existingCacheControl = reply.getHeader("cache-control");
    if (existingCacheControl === PRIVATE_IMMUTABLE_API_CACHE_CONTROL) return true;
    const rawHeaderHash = reply.getHeader("x-canvas-content-hash");
    const hasContentHashHeader = typeof rawHeaderHash === "string" && rawHeaderHash.length > 0;
    const rawUrl = request.raw.url ?? request.url;
    const queryIndex = rawUrl.indexOf("?");
    if (queryIndex >= 0 && hasContentHashHeader) {
      const params = new URLSearchParams(rawUrl.slice(queryIndex + 1));
      if (params.has("artifactId") && params.has("revisionId")) return true;
    }
    return false;
  }
  return false;
}

function stripEtagWeakPrefixAndQuotes(value: string): string {
  const trimmed = value.trim();
  const withoutWeak = trimmed.startsWith("W/") || trimmed.startsWith("w/") ? trimmed.slice(2).trim() : trimmed;
  if (withoutWeak.length >= 2 && withoutWeak.startsWith("\"") && withoutWeak.endsWith("\"")) {
    return withoutWeak.slice(1, -1);
  }
  return withoutWeak;
}

function parseIfNoneMatchTags(header: string): string[] {
  const tags: string[] = [];
  let start = 0;
  let inQuotes = false;
  let escaped = false;
  for (let index = 0; index < header.length; index += 1) {
    const ch = header[index]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\" && inQuotes) {
      escaped = true;
      continue;
    }
    if (ch === "\"") {
      inQuotes = !inQuotes;
      continue;
    }
    if (ch === "," && !inQuotes) {
      const candidate = header.slice(start, index).trim();
      if (candidate.length > 0) tags.push(candidate);
      start = index + 1;
    }
  }
  const tail = header.slice(start).trim();
  if (tail.length > 0) tags.push(tail);
  return tags;
}

function matchesIfNoneMatch(ifNoneMatchHeader: string | string[] | undefined, etag: string): boolean {
  if (ifNoneMatchHeader === undefined) return false;
  const raw = Array.isArray(ifNoneMatchHeader) ? ifNoneMatchHeader.join(",") : ifNoneMatchHeader;
  const target = stripEtagWeakPrefixAndQuotes(etag);
  for (const token of parseIfNoneMatchTags(raw)) {
    if (token === "*") return true;
    if (stripEtagWeakPrefixAndQuotes(token) === target) return true;
  }
  return false;
}

function sanitizeEtagToken(value: string): string {
  return value.replace(/[^A-Za-z0-9:._-]/gu, "_");
}

function computePostAuthEtag(
  pathname: string,
  reply: FastifyReply,
  payload: string | Buffer | Uint8Array,
): string | undefined {
  const artifactResourceMatch = /^\/api(?:\/v1)?\/projects\/[^/]+\/artifact-resources\/([^/]+)$/u.exec(pathname);
  if (artifactResourceMatch !== null) {
    const rawHeaderHash = reply.getHeader("x-canvas-content-hash");
    const headerHash = typeof rawHeaderHash === "string" && rawHeaderHash.length > 0 ? rawHeaderHash : undefined;
    let rawHash = headerHash;
    if (rawHash === undefined) {
      try {
        rawHash = decodeURIComponent(artifactResourceMatch[1]!);
      } catch {
        rawHash = artifactResourceMatch[1]!;
      }
    }
    if (rawHash.length > 0) return `"${sanitizeEtagToken(rawHash)}"`;
  }

  const imageContentMatch = /^\/api\/projects\/[^/]+\/image-assets\/([^/]+)\/content$/u.exec(pathname);
  if (imageContentMatch !== null) {
    const rawHeaderHash = reply.getHeader("x-canvas-content-hash");
    if (typeof rawHeaderHash === "string" && rawHeaderHash.length > 0) {
      return `"${sanitizeEtagToken(rawHeaderHash)}"`;
    }
    let revisionId: string;
    try {
      revisionId = decodeURIComponent(imageContentMatch[1]!);
    } catch {
      revisionId = imageContentMatch[1]!;
    }
    const digest = createHash("sha256").update(payload).digest("base64url").slice(0, 22);
    return `"${sanitizeEtagToken(revisionId)}-${digest}"`;
  }

  if (
    /^\/api\/projects\/[^/]+\/(?:workspace|canvases|artifact-library)$/u.test(pathname)
    || /^\/api\/v1\/projects\/[^/]+\/artifact-library$/u.test(pathname)
  ) {
    const digest = createHash("sha256").update(payload).digest("base64url").slice(0, 27);
    return `W/"${digest}"`;
  }

  return undefined;
}

function isStaticImmutableAssetPath(clientDirectory: string, filePath: string): boolean {
  let rel = relative(clientDirectory, filePath);
  if (sep !== "/") rel = rel.split(sep).join("/");
  for (const ext of STATIC_PRECOMPRESSED_EXTENSIONS) {
    if (rel.endsWith(ext)) {
      rel = rel.slice(0, -ext.length);
      break;
    }
  }
  return rel.startsWith("assets/") && !rel.startsWith("assets/../");
}

type RateLimitBucket = "auth" | "read" | "write";
type RequestIdentityCache = WeakMap<FastifyRequest, ProductRequestIdentity>;
const REQUEST_IDENTITIES: RequestIdentityCache = new WeakMap();
// A 2 MiB native App source tree may expand when JSON escapes its source strings.
const APP_SOURCE_BODY_LIMIT = 16 * 1_024 * 1_024;
const GENERATION_INTERACTIONS = new WeakMap<FastifyInstance, { broker: GenerationInteractionBroker; gate: GenerationDeploymentGate }>();

interface NormalizedHttpBoundary extends ProductHttpBoundaryOptions {
  publicOrigin?: string;
}

function boundedInteger(value: number, label: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new TypeError(`${label} must be an integer from ${minimum} through ${maximum}.`);
  }
  return value;
}

function normalizedOrigin(value: string | undefined, production: boolean): string | undefined {
  if (value === undefined) {
    if (production) throw new TypeError("httpBoundary.publicOrigin is required in production.");
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError("httpBoundary.publicOrigin must be an absolute HTTP or HTTPS origin.");
  }
  const loopbackHttp = url.protocol === "http:"
    && (url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]");
  if (
    (url.protocol !== "https:" && !loopbackHttp)
    || (production && url.protocol !== "https:")
    || url.username !== ""
    || url.password !== ""
    || (url.pathname !== "" && url.pathname !== "/")
    || url.search !== ""
    || url.hash !== ""
  ) throw new TypeError("httpBoundary.publicOrigin must be a production HTTPS or loopback HTTP origin.");
  return url.origin;
}

function normalizeHttpBoundary(value: ProductHttpBoundaryOptions | undefined): NormalizedHttpBoundary {
  const options = value ?? DEFAULT_HTTP_BOUNDARY;
  const trustProxyHops = boundedInteger(options.trustProxyHops, "httpBoundary.trustProxyHops", 0, 3);
  if (options.production && trustProxyHops === 0) {
    throw new TypeError("httpBoundary.trustProxyHops must be at least one in production.");
  }
  const rateLimit = options.rateLimit;
  if (typeof rateLimit !== "object" || rateLimit === null) {
    throw new TypeError("httpBoundary.rateLimit is required.");
  }
  if (rateLimit.now !== undefined && typeof rateLimit.now !== "function") {
    throw new TypeError("httpBoundary.rateLimit.now must be a function.");
  }
  const publicOrigin = normalizedOrigin(options.publicOrigin, options.production);
  return {
    production: options.production,
    ...(publicOrigin === undefined ? {} : { publicOrigin }),
    trustProxyHops,
    headersTimeoutMs: boundedInteger(options.headersTimeoutMs, "httpBoundary.headersTimeoutMs", 1_000, 120_000),
    requestTimeoutMs: boundedInteger(options.requestTimeoutMs, "httpBoundary.requestTimeoutMs", 1_000, 600_000),
    handlerExecutionTimeoutMs: boundedInteger(options.handlerExecutionTimeoutMs, "httpBoundary.handlerExecutionTimeoutMs", 10, 600_000),
    keepAliveTimeoutMs: boundedInteger(options.keepAliveTimeoutMs, "httpBoundary.keepAliveTimeoutMs", 1_000, 120_000),
    maxHeadersCount: boundedInteger(options.maxHeadersCount, "httpBoundary.maxHeadersCount", 16, 256),
    maxRequestsPerSocket: boundedInteger(options.maxRequestsPerSocket, "httpBoundary.maxRequestsPerSocket", 1, 10_000),
    rateLimit: {
      windowMs: boundedInteger(rateLimit.windowMs, "httpBoundary.rateLimit.windowMs", 1_000, 3_600_000),
      authMax: boundedInteger(rateLimit.authMax, "httpBoundary.rateLimit.authMax", 1, 10_000),
      readMax: boundedInteger(rateLimit.readMax, "httpBoundary.rateLimit.readMax", 1, 100_000),
      writeMax: boundedInteger(rateLimit.writeMax, "httpBoundary.rateLimit.writeMax", 1, 100_000),
      maxEntries: boundedInteger(rateLimit.maxEntries, "httpBoundary.rateLimit.maxEntries", 128, 100_000),
      ...(rateLimit.now === undefined ? {} : { now: rateLimit.now }),
    },
  };
}

class ApiHandlerExecutionTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`API handler exceeded its ${timeoutMs}ms execution deadline.`);
    this.name = "ApiHandlerExecutionTimeoutError";
  }
}

async function executeApiHandler(
  handler: ApiHandler,
  raw: unknown,
  identity: ProductRequestIdentity | undefined,
  timeoutMs: number | undefined,
  signal?: AbortSignal,
  ...callbacks: GenerationRequestCallbacks
): Promise<ApiHandlerResponse> {
  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let rejectAborted: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAborted = () => reject(controller.signal.reason);
    if (controller.signal.aborted) rejectAborted();
    else controller.signal.addEventListener("abort", rejectAborted, { once: true });
  });
  const deadline = new Promise<never>((_resolve, reject) => {
    if (timeoutMs === undefined) return;
    timeout = setTimeout(() => {
      const error = new ApiHandlerExecutionTimeoutError(timeoutMs);
      reject(error);
      controller.abort(error);
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      controller.signal.aborted
        ? Promise.reject(controller.signal.reason)
        : handler(raw, identity, controller.signal, ...callbacks),
      deadline,
      aborted,
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
    if (rejectAborted !== undefined) controller.signal.removeEventListener("abort", rejectAborted);
  }
}

function handlerExecutionTimeoutResponse(): ApiHandlerResponse {
  return {
    statusCode: 504,
    headers: { "cache-control": "no-store" },
    body: {
      error: {
        code: "handler_execution_timeout",
        message: "Request handling exceeded its execution deadline. Check the operation status before retrying.",
      },
    },
  };
}

function withApiHandlerExecutionDeadline(handler: ApiHandler, timeoutMs: number): ApiHandler {
  return async (raw, identity, signal, ...callbacks) => {
    try {
      const request = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
      const generation = isGenerationRoute(request["method"], request["path"]);
      return await executeApiHandler(handler, raw, identity, generation ? undefined : timeoutMs, signal, ...callbacks);
    } catch (error) {
      if (error instanceof ApiHandlerExecutionTimeoutError) return handlerExecutionTimeoutResponse();
      throw error;
    }
  };
}

function isGenerationRoute(method: unknown, path: unknown): boolean {
  if (method !== "POST" || typeof path !== "string") return false;
  const pathname = path.split("?", 1)[0] ?? "";
  return /^\/api\/projects\/[^/]+\/generations(?:\/[^/]+\/resume)?$/u.test(pathname) || pathname === "/api/account/model-connection/generate";
}

function withApiHandlerExecutionDeadlines(handlers: ProductApiHandlers, timeoutMs: number): ProductApiHandlers {
  return {
    workspace: withApiHandlerExecutionDeadline(handlers.workspace, timeoutMs),
    workflowGraph: withApiHandlerExecutionDeadline(handlers.workflowGraph, timeoutMs),
    workflowRun: withApiHandlerExecutionDeadline(handlers.workflowRun, timeoutMs),
    workflowSchedule: withApiHandlerExecutionDeadline(handlers.workflowSchedule, timeoutMs),
    boardCommand: withApiHandlerExecutionDeadline(handlers.boardCommand, timeoutMs),
    candidateApply: withApiHandlerExecutionDeadline(handlers.candidateApply, timeoutMs),
    undoRedo: withApiHandlerExecutionDeadline(handlers.undoRedo, timeoutMs),
    presence: withApiHandlerExecutionDeadline(handlers.presence, timeoutMs),
    agentLifecycle: withApiHandlerExecutionDeadline(handlers.agentLifecycle, timeoutMs),
  };
}

function requestPath(request: FastifyRequest): string {
  return (request.raw.url ?? request.url).split("?", 1)[0] ?? "";
}

function rateLimitBucket(request: FastifyRequest): RateLimitBucket | undefined {
  const path = requestPath(request);
  if (!path.startsWith("/api/")) return undefined;
  if (path === "/api/auth" || path.startsWith("/api/auth/")) return "auth";
  return request.method === "GET" || request.method === "HEAD" ? "read" : "write";
}

function registerHttpBoundary(app: FastifyInstance, boundary: NormalizedHttpBoundary): void {
  const counters = new Map<string, { count: number; windowStart: number }>();
  const now = boundary.rateLimit.now ?? Date.now;
  let activeWindowStart = -1;
  let latestTime = 0;
  const maximums: Readonly<Record<RateLimitBucket, number>> = {
    auth: boundary.rateLimit.authMax,
    read: boundary.rateLimit.readMax,
    write: boundary.rateLimit.writeMax,
  };

  app.addHook("onRequest", async (request, reply) => {
    const bucket = rateLimitBucket(request);
    if (bucket !== undefined) {
      const observedTime = now();
      if (!Number.isFinite(observedTime) || observedTime < 0) throw new Error("HTTP rate-limit clock returned an invalid time.");
      const at = Math.max(observedTime, latestTime);
      latestTime = at;
      const windowStart = Math.floor(at / boundary.rateLimit.windowMs) * boundary.rateLimit.windowMs;
      if (windowStart !== activeWindowStart) {
        counters.clear();
        activeWindowStart = windowStart;
      }
      const key = `${bucket}\0${request.ip}`;
      const existing = counters.get(key);
      const previousCount = existing !== undefined && existing.windowStart === windowStart ? existing.count : undefined;
      if (existing !== undefined) {
        // Refresh insertion order for LRU eviction.
        counters.delete(key);
      }
      if (previousCount === undefined && counters.size >= boundary.rateLimit.maxEntries) {
        for (const [entryKey, entry] of counters) {
          if (entry.windowStart !== windowStart) counters.delete(entryKey);
          if (counters.size < boundary.rateLimit.maxEntries) break;
        }
        while (counters.size >= boundary.rateLimit.maxEntries) {
          const oldestKey = counters.keys().next().value;
          if (oldestKey === undefined) break;
          counters.delete(oldestKey);
        }
      }
      const nextCount = (previousCount ?? 0) + 1;
      counters.set(key, { count: nextCount, windowStart });
      if (nextCount > maximums[bucket]) {
        const retryAfterSeconds = Math.max(1, Math.ceil((windowStart + boundary.rateLimit.windowMs - at) / 1_000));
        return reply
          .header("cache-control", "no-store")
          .header("retry-after", String(retryAfterSeconds))
          .code(429)
          .send({ error: { code: "rate_limit_exceeded", message: `Too many ${bucket} requests.` } });
      }
    }

    const path = requestPath(request);
    const accountBearerMutation = /^\/api\/account\/(?:model-connection(?:\/(?:test|generate))?|github-copilot(?:\/(?:models|test|deactivate))?|generation-interactions\/[a-zA-Z0-9-]+)$/u.test(path)
      && /^Bearer [^\s]+$/u.test(request.headers.authorization ?? "");
    if (
      boundary.production
      && request.method !== "GET"
      && request.method !== "HEAD"
      && request.method !== "OPTIONS"
      && path.startsWith("/api/")
      && !path.startsWith("/api/v1/")
      && !accountBearerMutation
      && request.headers.origin !== boundary.publicOrigin
    ) {
      return reply
        .header("cache-control", "no-store")
        .code(403)
        .send({ error: { code: "origin_not_allowed", message: "Cookie-authenticated mutations require the Product origin." } });
    }
  });

  app.addHook("onSend", async (request, reply, payload) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-frame-options", "DENY");
    reply.header(
      "permissions-policy",
      "accelerometer=(), autoplay=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()",
    );
    const pathname = requestPath(request);
    if (pathname.startsWith("/api/")) {
      const existingCacheControl = reply.getHeader("cache-control");
      if (isContentAddressedImmutableApiAsset(request, pathname, reply)) {
        reply.header("cache-control", PRIVATE_IMMUTABLE_API_CACHE_CONTROL);
      } else if (existingCacheControl !== "private, no-store") {
        reply.header("cache-control", "no-store");
      }
    }
    if (boundary.production) reply.header("strict-transport-security", "max-age=31536000");

    // Precompressed static assets served by @fastify/static must always advertise Vary: Accept-Encoding.
    if (reply.getHeader("content-encoding") !== undefined) {
      appendVaryHeader(reply, "Accept-Encoding");
    }

    // Post-auth conditional ETag / 304 Not Modified for heavy GET API read endpoints.
    // Runs in onSend after authentication, authorization, and handler execution.
    if (
      (request.method === "GET" || request.method === "HEAD")
      && reply.statusCode === 200
      && payload !== null
      && payload !== undefined
      && (typeof payload === "string" || Buffer.isBuffer(payload) || payload instanceof Uint8Array)
    ) {
      let etag = reply.getHeader("etag");
      if (typeof etag !== "string" || etag.length === 0) {
        const computed = computePostAuthEtag(pathname, reply, payload);
        if (computed !== undefined) {
          etag = computed;
          reply.header("etag", etag);
        }
      }
      if (typeof etag === "string" && etag.length > 0 && matchesIfNoneMatch(request.headers["if-none-match"], etag)) {
        reply.code(304);
        reply.removeHeader("content-length");
        reply.removeHeader("content-type");
        reply.removeHeader("content-encoding");
        return "";
      }
    }

    // Dynamic response compression using Node built-in zlib (br quality 3 <=256 KiB, gzip level 6 fallback).
    // Precompressed static assets already carry Content-Encoding; streams (including NDJSON)
    // and binary media types are strictly bypassed.
    if (
      request.method === "HEAD"
      || reply.statusCode === 204
      || reply.statusCode === 304
      || reply.getHeader("content-encoding") !== undefined
      || (typeof payload !== "string" && !Buffer.isBuffer(payload) && !(payload instanceof Uint8Array))
    ) {
      return payload;
    }

    const contentType = normalizeContentType(reply.getHeader("content-type"));
    if (!isCompressibleContentType(contentType)) {
      return payload;
    }

    const buffer = typeof payload === "string"
      ? Buffer.from(payload, "utf8")
      : Buffer.isBuffer(payload)
        ? payload
        : Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength);

    if (buffer.byteLength < COMPRESSION_MIN_BYTES) {
      return payload;
    }

    appendVaryHeader(reply, "Accept-Encoding");
    const allowBrotli = buffer.byteLength <= BROTLI_MAX_PAYLOAD_BYTES;
    const encoding = negotiateCompressionEncoding(request.headers["accept-encoding"], allowBrotli);
    if (encoding === undefined) {
      return payload;
    }

    const compressed = encoding === "br"
      ? await brotliCompressAsync(buffer, {
        params: {
          [zlibConstants.BROTLI_PARAM_QUALITY]: DYNAMIC_BROTLI_QUALITY,
          [zlibConstants.BROTLI_PARAM_SIZE_HINT]: buffer.byteLength,
        },
      })
      : await gzipAsync(buffer, { level: 6 });

    if (compressed.byteLength >= buffer.byteLength) {
      return payload;
    }

    const currentEtag = reply.getHeader("etag");
    if (typeof currentEtag === "string" && currentEtag.length > 0) {
      reply.header("etag", weakenStrongEtag(currentEtag));
    }

    reply.header("content-encoding", encoding);
    reply.header("content-length", String(compressed.byteLength));
    return compressed;
  });
}

const apiHandlerKeys = [
  "workspace",
  "workflowGraph",
  "workflowRun",
  "workflowSchedule",
  "boardCommand",
  "candidateApply",
  "undoRedo",
  "presence",
  "agentLifecycle",
] as const satisfies readonly (keyof ProductApiHandlers)[];

function validateApiHandlers(apiHandlers: unknown): ProductApiHandlers {
  if (typeof apiHandlers !== "object" || apiHandlers === null || Array.isArray(apiHandlers)) {
    throw new TypeError("apiHandlers must be an object with exactly nine handlers.");
  }

  const ownKeys = Reflect.ownKeys(apiHandlers);
  if (
    ownKeys.length !== apiHandlerKeys.length ||
    ownKeys.some(
      (key) => typeof key !== "string" || !apiHandlerKeys.includes(key as keyof ProductApiHandlers),
    )
  ) {
    throw new TypeError("apiHandlers must contain exactly the supported handler keys.");
  }

  for (const key of apiHandlerKeys) {
    if (typeof Reflect.get(apiHandlers, key) !== "function") {
      throw new TypeError(`apiHandlers.${key} must be a function.`);
    }
  }

  return apiHandlers as ProductApiHandlers;
}

function generationDeploymentInProgress(reply: FastifyReply): unknown {
  return reply.header("cache-control", "no-store").header("retry-after", "30").code(503).send({
    error: { code: "generation_deployment_in_progress", message: "Canvas is preparing an update. Please retry generation shortly." },
  });
}

function finishGenerationAfterResponse(gate: GenerationDeploymentGate, controller: AbortController, reply: FastifyReply): () => void {
  let handlerFinished = false;
  let responseFinished = false;
  const finish = () => {
    if (!handlerFinished || !responseFinished) return;
    reply.raw.removeListener("finish", responseDone);
    reply.raw.removeListener("close", responseDone);
    gate.finish(controller);
  };
  const responseDone = () => { responseFinished = true; finish(); };
  reply.raw.once("finish", responseDone);
  reply.raw.once("close", responseDone);
  return () => {
    handlerFinished = true;
    responseFinished ||= reply.raw.writableFinished || reply.raw.destroyed;
    finish();
  };
}

async function callApiHandler(
  handler: ApiHandler,
  raw: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
  auth: ProductAuthService | undefined,
): Promise<unknown> {
  const identity = auth === undefined ? undefined : REQUEST_IDENTITIES.get(request);
  if (auth !== undefined && identity === undefined) {
    return reply
      .header("cache-control", "no-store")
      .code(401)
      .send({ error: "authentication_required" });
  }
  try { raw = withArtifactCapabilities(raw, request); }
  catch (error) { return artifactCapabilitiesFailure(error, reply); }
  const acceptsProgress = request.headers.accept?.split(",").some((value) => value.trim().split(";", 1)[0] === "application/x-ndjson") === true;
  const path = requestPath(request);
  const generationRoute = isGenerationRoute(request.method, path);
  if (generationRoute) reply.header("vary", "Accept");
  const generationController = generationRoute ? new AbortController() : undefined;
  const interactions = GENERATION_INTERACTIONS.get(request.server)!;
  if (generationController !== undefined && !interactions.gate.tryStart(generationController)) return generationDeploymentInProgress(reply);
  const finishGeneration = generationController === undefined ? undefined : finishGenerationAfterResponse(interactions.gate, generationController, reply);
  const generationLog = generationRoute ? createGenerationLog(request) : undefined;
  if (generationLog !== undefined) reply.header("x-generation-id", generationLog.diagnosticId);
  let claimed = false;
  const onClaimed = generationRoute && identity !== undefined && path.startsWith("/api/projects/")
    ? () => { claimed = true; } : undefined;
  const clientDisconnected = (awaitingInput = false) => {
    if (generationController === undefined || generationController.signal.aborted || reply.raw.writableEnded) return;
    if (claimed && !awaitingInput) generationLog?.detached();
    else generationController.abort(new Error("Generation client disconnected."));
  };
  const failedGeneration = (error: unknown, cancelled: boolean): ApiHandlerResponse => {
    const failure = generationFailureDetails(error);
    return {
      statusCode: cancelled ? 499 : error instanceof GenerationFailure ? 502 : 500,
      body: { error: cancelled
        ? { code: "generation_cancelled", message: "Generation was cancelled." }
        : error instanceof GenerationFailure
          ? { code: failure.code, message: failure.message, ...(failure.diagnostic === undefined ? {} : { detail: failure.diagnostic }) }
          : { code: "generation_failed", message: "Generation could not be completed." } },
    };
  };
  if (acceptsProgress && generationRoute) {
    const stream = new PassThrough();
    const controller = generationController!;
    const heartbeat = setInterval(() => {
      if (!stream.destroyed && !stream.writableEnded) stream.write("\n");
    }, 15_000);
    heartbeat.unref();
    const write = (value: unknown) => {
      if (!stream.destroyed && !stream.writableEnded) stream.write(`${JSON.stringify(value)}\n`);
    };
    reply.header("content-type", "application/x-ndjson; charset=utf-8").header("cache-control", "no-store").header("x-accel-buffering", "no");
    const scope = identity?.authMethod !== "google" ? undefined : interactions.broker.open(
      identity.actorId, controller.signal, undefined,
      (interaction) => {
        if (reply.raw.destroyed || stream.destroyed || stream.writableEnded) controller.abort(new Error("Generation needs user input after disconnect."));
        else write({ type: "interaction", interaction });
      },
      () => controller.abort(new Error("Generation was cancelled while awaiting user input.")),
    );
    reply.raw.once("close", () => {
      clientDisconnected(scope?.hasPending);
      clearInterval(heartbeat);
      stream.destroy();
    });
    void (async () => {
      try {
        const response = generationLog!.finish(await handler(raw, identity, controller.signal, (progress) => {
          if (!controller.signal.aborted) {
            generationLog!.progress(progress);
            write({ type: "progress", progress });
          }
        }, scope?.onInteraction, onClaimed));
        write({ type: "result", statusCode: response.statusCode, body: response.body });
      } catch (error) {
        const response = generationLog!.finish(failedGeneration(error, controller.signal.aborted));
        write({ type: "result", statusCode: response.statusCode, body: response.body });
      } finally {
        clearInterval(heartbeat);
        finishGeneration!();
        scope?.close();
        stream.end();
      }
    })();
    return reply.send(stream);
  }
  let response: ApiHandlerResponse;
  const controller = generationController;
  const disconnect = () => clientDisconnected();
  if (controller !== undefined) reply.raw.once("close", disconnect);
  try {
    response = onClaimed === undefined
      ? await handler(raw, identity, controller?.signal)
      : await handler(raw, identity, controller?.signal, undefined, undefined, onClaimed);
  } catch (error) {
    if (generationLog === undefined) throw error;
    response = failedGeneration(error, controller?.signal.aborted ?? false);
  } finally {
    if (controller !== undefined) { finishGeneration!(); reply.raw.removeListener("close", disconnect); }
  }
  response = generationLog?.finish(response) ?? response;
  if (controller !== undefined && reply.raw.destroyed) return;
  for (const [name, value] of Object.entries(response.headers ?? {})) reply.header(name, safeHeaderValue(name, value));
  return reply.code(response.statusCode).send(response.body);
}

async function callVersionedApiHandler(
  handler: ApiHandler,
  raw: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  reply.header("x-canvas-api-version", "1").header("cache-control", "no-store");
  const identity = REQUEST_IDENTITIES.get(request);
  if (identity === undefined) {
    return reply
      .header("www-authenticate", 'Bearer realm="canvas-api", error="invalid_token"')
      .code(401)
      .send({ error: { code: "invalid_api_token", message: "A valid Project API token is required." } });
  }
  try { raw = withArtifactCapabilities(raw, request); }
  catch (error) { return artifactCapabilitiesFailure(error, reply); }
  const response = await handler(raw, identity);
  for (const [name, value] of Object.entries(response.headers ?? {})) reply.header(name, safeHeaderValue(name, value));
  reply.header("x-canvas-api-version", "1");
  const cacheControl = reply.getHeader("cache-control");
  if (cacheControl !== PRIVATE_IMMUTABLE_API_CACHE_CONTROL) {
    reply.header("cache-control", "no-store");
  }
  return reply.code(response.statusCode).send(response.body);
}

function rfc5987Encode(value: string): string {
  return encodeURIComponent(value).replaceAll(/['()*]/gu, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

function safeHeaderValue(name: string, value: string): string {
  const sanitized = value.replaceAll(/[\r\n\0]+/gu, " ");
  if (!/[^\x20-\x7e]/u.test(sanitized)) return sanitized;
  if (name.toLowerCase() === "content-disposition") {
    const match = /^\s*(inline|attachment)\s*;\s*filename="([^"]*)"\s*$/iu.exec(sanitized);
    if (match !== null) {
      const disposition = match[1]!.toLowerCase();
      const rawFilename = match[2]!;
      const dotIndex = rawFilename.lastIndexOf(".");
      const stem = dotIndex > 0 ? rawFilename.slice(0, dotIndex) : rawFilename;
      const ext = dotIndex > 0 ? rawFilename.slice(dotIndex).replaceAll(/[^.A-Za-z0-9_-]+/gu, "") : "";
      const asciiStem = stem.normalize("NFKD").replaceAll(/[^A-Za-z0-9._-]+/gu, "-").replaceAll(/^[.-]+|[.-]+$/gu, "") || "download";
      return `${disposition}; filename="${asciiStem}${ext}"; filename*=UTF-8''${rfc5987Encode(rawFilename)}`;
    }
  }
  return sanitized.replaceAll(/[^\x20-\x7e]+/gu, "_");
}

function routeForwardsArtifactCapabilities(path: string): boolean {
  const pathname = path.split("?", 1)[0] ?? "";
  return /^\/api\/boards\/[^/]+\/candidate-sets\/[^/]+\/(?:preview|apply)$/u.test(pathname)
    || /^\/api\/projects\/[^/]+\/(?:workspace|context|generations|canvas-board|canvas-organization|placement-mutations|artifact-mutations|artifact-library|artifact-resource-uploads|artifact-resources|artifact-exports|artifact-drafts|artifacts|board-history|drafts|commands|undo|redo|native-user-reviews|app-user-reviews|webhooks|webhook-deliveries)(?:\/|$)/u.test(pathname);
}

function withArtifactCapabilities(raw: unknown, request: FastifyRequest): unknown {
  const occurrences = request.raw.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === ARTIFACT_CAPABILITIES_HEADER).length;
  if (occurrences > 1) throw new ArtifactCompatibilityError(400, "invalid_artifact_capabilities", "Only one artifact capabilities header is allowed.");
  const capabilities = parseArtifactCapabilitiesHeader(request.headers[ARTIFACT_CAPABILITIES_HEADER]);
  if (capabilities === undefined) return raw;
  const record = raw as Record<string, unknown>;
  const path = typeof record["path"] === "string" ? record["path"] : requestPath(request);
  return routeForwardsArtifactCapabilities(path) ? { ...record, artifactCapabilities: capabilities } : raw;
}

function artifactCapabilitiesFailure(error: unknown, reply: FastifyReply): unknown {
  if (!(error instanceof ArtifactCompatibilityError)) throw error;
  return reply.header("cache-control", "no-store").code(error.statusCode).send({ rejection: { code: error.code, message: error.message } });
}

function authenticateCookieOnRequest(auth: ProductAuthService) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const identity = await auth.authenticate(request.headers.cookie);
    if (identity === undefined) {
      return reply
        .header("cache-control", "no-store")
        .code(401)
        .send({ error: "authentication_required" });
    }
    REQUEST_IDENTITIES.set(request, identity);
  };
}

function authenticateApiTokenOnRequest(auth: ProductAuthService | undefined) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const identity = await auth?.authenticateApiToken(request.headers.authorization);
    if (identity === undefined) {
      return reply
        .header("x-canvas-api-version", "1")
        .header("cache-control", "no-store")
        .header("www-authenticate", 'Bearer realm="canvas-api", error="invalid_token"')
        .code(401)
        .send({ error: { code: "invalid_api_token", message: "A valid Project API token is required." } });
    }
    REQUEST_IDENTITIES.set(request, identity);
  };
}

function versionedInternalPath(rawPath: string): string | undefined {
  const queryIndex = rawPath.indexOf("?");
  const pathname = queryIndex < 0 ? rawPath : rawPath.slice(0, queryIndex);
  const query = queryIndex < 0 ? "" : rawPath.slice(queryIndex);
  const artifactExport = /^\/api\/v1\/projects\/([^/]+)\/artifacts\/([^/]+)\/revisions\/([^/]+)\/exports\/(svg|png|html|zip|pdf|pptx|docx|xlsx)$/u.exec(pathname);
  if (artifactExport !== null) {
    return `/api/projects/${artifactExport[1]}/artifacts/${artifactExport[2]}/revisions/${artifactExport[3]}/export.${artifactExport[4]}${query}`;
  }
  const rules: ReadonlyArray<readonly [RegExp, string]> = [
    [/^\/api\/v1\/projects\/([^/]+)\/(canvases|canvas-board|canvas-organization)(\/.*)?$/u, "/api/projects/$1/$2$3"],
    [/^\/api\/v1\/projects\/([^/]+)\/webhooks(\/.*)?$/u, "/api/projects/$1/webhooks$2"],
    [/^\/api\/v1\/projects\/([^/]+)\/webhook-deliveries$/u, "/api/projects/$1/webhook-deliveries"],
    [/^\/api\/v1\/projects\/([^/]+)\/graphs(\/.*)?$/u, "/api/projects/$1/workflows$2"],
    [/^\/api\/v1\/projects\/([^/]+)\/runs(\/.*)?$/u, "/api/projects/$1/workflow-runs$2"],
    [/^\/api\/v1\/projects\/([^/]+)\/schedules(\/.*)?$/u, "/api/projects/$1/workflow-schedules$2"],
    [/^\/api\/v1\/projects\/([^/]+)\/artifacts(\/.*)?$/u, "/api/projects/$1/artifacts$2"],
    [/^\/api\/v1\/projects\/([^/]+)\/(artifact-library|artifact-mutations|artifact-resource-uploads|artifact-resources|artifact-exports|board-history)(\/.*)?$/u, "/api/projects/$1/$2$3"],
    [/^\/api\/v1\/boards\/([^/]+)\/tasks(\/.*)?$/u, "/api/boards/$1/agent-tasks$2"],
    [/^\/api\/v1\/boards\/([^/]+)\/candidate-sets(\/.*)?$/u, "/api/boards/$1/candidate-sets$2"],
  ];
  for (const [pattern, replacement] of rules) {
    if (pattern.test(pathname)) return `${pathname.replace(pattern, replacement)}${query}`;
  }
  return undefined;
}

function registerVersionedRoute(
  app: FastifyInstance,
  method: "GET" | "POST" | "DELETE",
  path: string,
  handler: ApiHandler,
  auth: ProductAuthService | undefined,
  bodyLimit?: number,
): void {
  app.route({
    method,
    url: path,
    ...(bodyLimit === undefined ? {} : { bodyLimit }),
    onRequest: authenticateApiTokenOnRequest(auth),
    handler: async (request, reply) => {
      const internalPath = versionedInternalPath(request.raw.url ?? "");
      if (internalPath === undefined) {
        return reply
          .header("x-canvas-api-version", "1")
          .header("cache-control", "no-store")
          .code(404)
          .send({ error: { code: "api_route_not_found", message: "API route was not found." } });
      }
      return callVersionedApiHandler(handler, {
        method: request.method,
        path: internalPath,
        ...(request.body === undefined ? {} : { body: request.body }),
      }, request, reply);
    },
  });
}

function registerVersionedApiRoutes(app: FastifyInstance, handlers: ProductApiHandlers, auth?: ProductAuthService): void {
  const route = (method: "GET" | "POST" | "DELETE", path: string, handler: ApiHandler, bodyLimit?: number) => {
    registerVersionedRoute(app, method, path, handler, auth, bodyLimit);
  };
  route("GET", "/api/v1/projects/:projectId/canvases", handlers.workspace);
  route("POST", "/api/v1/projects/:projectId/canvases", handlers.workspace);
  route("DELETE", "/api/v1/projects/:projectId/canvases/:canvasId", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/canvas-board", handlers.workspace);
  route("POST", "/api/v1/projects/:projectId/canvas-organization", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/webhooks", handlers.workspace);
  route("POST", "/api/v1/projects/:projectId/webhooks", handlers.workspace);
  route("POST", "/api/v1/projects/:projectId/webhooks/:subscriptionId/disable", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/webhooks/:subscriptionId/deliveries", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/webhook-deliveries", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/graphs", handlers.workflowGraph);
  route("POST", "/api/v1/projects/:projectId/graphs", handlers.workflowGraph);
  route("GET", "/api/v1/projects/:projectId/graphs/:graphId", handlers.workflowGraph);
  route("POST", "/api/v1/projects/:projectId/graphs/:graphId/save", handlers.workflowGraph);
  route("POST", "/api/v1/projects/:projectId/graphs/:graphId/runs", handlers.workflowRun);
  route("POST", "/api/v1/projects/:projectId/graphs/:graphId/schedules", handlers.workflowSchedule);
  route("GET", "/api/v1/projects/:projectId/runs/:runId", handlers.workflowRun);
  route("GET", "/api/v1/projects/:projectId/runs/:runId/events", handlers.workflowRun);
  route("POST", "/api/v1/projects/:projectId/runs/:runId/cancel", handlers.workflowRun);
  route("POST", "/api/v1/projects/:projectId/runs/:runId/retry", handlers.workflowRun);
  route("GET", "/api/v1/projects/:projectId/schedules", handlers.workflowSchedule);
  route("GET", "/api/v1/projects/:projectId/schedules/:scheduleId", handlers.workflowSchedule);
  route("GET", "/api/v1/projects/:projectId/schedules/:scheduleId/triggers", handlers.workflowSchedule);
  route("POST", "/api/v1/projects/:projectId/schedules/:scheduleId/pause", handlers.workflowSchedule);
  route("POST", "/api/v1/projects/:projectId/schedules/:scheduleId/resume", handlers.workflowSchedule);
  route("POST", "/api/v1/boards/:boardId/tasks", handlers.agentLifecycle);
  route("GET", "/api/v1/boards/:boardId/tasks/:taskId", handlers.agentLifecycle);
  route("GET", "/api/v1/boards/:boardId/tasks/:taskId/events", handlers.agentLifecycle);
  route("GET", "/api/v1/boards/:boardId/tasks/:taskId/candidate-sets", handlers.agentLifecycle);
  route("GET", "/api/v1/boards/:boardId/candidate-sets/:candidateSetId/preview", handlers.candidateApply);
  route("POST", "/api/v1/boards/:boardId/candidate-sets/:candidateSetId/apply", handlers.candidateApply);
  route("GET", "/api/v1/projects/:projectId/artifacts/:artifactId/revisions", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/artifacts/:artifactId/revisions/:revisionId", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/exports/:format", handlers.workspace);
  route("POST", "/api/v1/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/exports", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/artifact-exports/:exportId", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/artifact-exports/:exportId/download", handlers.workspace);
  route("POST", "/api/v1/projects/:projectId/artifact-exports/:exportId/cancel", handlers.workspace);
  route("POST", "/api/v1/projects/:projectId/artifact-exports/:exportId/retry", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/artifact-library", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/artifact-library/:artifactId/revisions", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/artifact-library/:artifactId/revisions/:revisionId", handlers.workspace);
  route("POST", "/api/v1/projects/:projectId/artifact-mutations", handlers.workspace, APP_SOURCE_BODY_LIMIT);
  route("POST", "/api/v1/projects/:projectId/artifact-resource-uploads", handlers.workspace, APP_SOURCE_BODY_LIMIT);
  route("GET", "/api/v1/projects/:projectId/artifact-resources/:hash", handlers.workspace);
  route("GET", "/api/v1/projects/:projectId/board-history", handlers.workspace);
  route("POST", "/api/v1/projects/:projectId/board-history/undo", handlers.workspace);
  route("POST", "/api/v1/projects/:projectId/board-history/redo", handlers.workspace);
}

function registerPostRoute(
  app: FastifyInstance,
  path: string,
  handler: ApiHandler,
  auth: ProductAuthService | undefined,
  bodyLimit?: number,
): void {
  const routeHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    return callApiHandler(handler, {
      method: request.method,
      path: request.raw.url,
      body: request.body,
    }, request, reply, auth);
  };
  const routeOptions = {
    ...(bodyLimit === undefined ? {} : { bodyLimit }),
    ...(auth === undefined ? {} : { onRequest: authenticateCookieOnRequest(auth) }),
  };
  app.post(path, routeOptions, routeHandler);
}

function requestRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new TypeError(`${label} must be an object.`);
  return value as Record<string, unknown>;
}

function registerAnonymousModelRoutes(
  app: FastifyInstance,
  production: boolean,
  fetchImpl: typeof fetch,
  htmlAppInspector?: HtmlAppInspector,
  auth?: ProductAuthService,
): void {
  const connection = async (body: Record<string, unknown>, requireModel: boolean) => {
    const value = normalizeModelConnectionDraft(body["connection"], {
      requireModel,
      allowLoopbackHttp: !production,
    });
    if (production) await assertPublicModelEndpoint(value.baseUrl);
    return value;
  };
  const productionAuthHook = production
    ? {
      onRequest: async (request: FastifyRequest, reply: FastifyReply) => {
        if (auth === undefined) {
          return reply
            .header("cache-control", "no-store")
            .code(403)
            .send({ error: { code: "anonymous_model_route_disabled", message: "Anonymous local model routes are disabled in production." } });
        }
        return authenticateAccountOnRequest(auth)(request, reply);
      },
    }
    : {};
  app.post("/api/local/model-connection/test", productionAuthHook, async (request, reply) => {
    try {
      const value = await connection(requestRecord(request.body, "Model connection test"), false);
      const result = await probeModelConnection(value, fetchImpl, { requirePublicAddress: production });
      return reply.code(200).send({ ok: true, models: result.models, message: result.message });
    } catch (error) {
      return reply.code(error instanceof TypeError ? 400 : 502).send({ error: { message: error instanceof Error ? error.message : "Model connection test failed." } });
    }
  });
  app.post("/api/local/prototype-generation", { ...productionAuthHook, bodyLimit: GENERATION_REQUEST_BODY_LIMIT }, async (request, reply) => {
    const controller = new AbortController();
    const gate = GENERATION_INTERACTIONS.get(app)!.gate;
    if (!gate.tryStart(controller)) return generationDeploymentInProgress(reply);
    const finishGeneration = finishGenerationAfterResponse(gate, controller, reply);
    const disconnect = () => { if (!reply.raw.writableEnded) controller.abort(new Error("Generation client disconnected.")); };
    reply.raw.once("close", disconnect);
    try {
      const body = requestRecord(request.body, "Prototype generation request");
      const settings = await connection(body, true);
      const intent = body["intent"];
      const prototypeId = body["prototypeId"];
      const artifactKind = body["artifactKind"];
      const purpose = parseHtmlAppPurpose(body["purpose"]);
      if (typeof intent !== "string" || intent.trim() === "" || intent.length > 20_000) throw new TypeError("Prototype intent is invalid.");
      if (typeof prototypeId !== "string" || prototypeId.trim() === "" || prototypeId.length > 320) throw new TypeError("Prototype id is invalid.");
      if (artifactKind !== "mobile" && artifactKind !== "web" && artifactKind !== "diagram" && artifactKind !== "scene" && artifactKind !== "poster" && !isDiagramType(artifactKind)) throw new TypeError("Requested prototype kind is unsupported.");
      const artifactEdit = body["artifactEdit"] === undefined ? undefined : parseArtifactEditInput(body["artifactEdit"], prototypeId.trim(), artifactKind);
      const result = await generateRequestedArtifact(new OpenAiPrototypeGenerationProvider({
        baseUrl: settings.baseUrl,
        model: settings.model,
        timeoutMs: settings.timeoutMs,
        protocol: settings.protocol,
        ...(settings.apiKey === undefined ? {} : { apiKey: settings.apiKey }),
        providerId: "user-ephemeral-model",
        fetchImpl,
        requirePublicAddress: production,
        ...(htmlAppInspector === undefined ? {} : { htmlAppInspector }),
      }), { kind: artifactKind, prototypeId: prototypeId.trim(), intent: intent.trim(), ...(purpose === undefined ? {} : { purpose }), ...(body["referenceImages"] === undefined ? {} : { referenceImages: parsePrototypeGenerationImages(body["referenceImages"]) }), now: new Date().toISOString(), signal: controller.signal, ...(artifactEdit === undefined ? {} : { artifactEdit }) });
      return reply.code(200).send(result);
    } catch (error) {
      return reply.code(error instanceof TypeError ? 400 : 502).send({ error: error instanceof GenerationFailure ? generationFailureDetails(error) : { message: error instanceof Error ? error.message : "Prototype generation failed." } });
    } finally {
      finishGeneration();
      reply.raw.removeListener("close", disconnect);
    }
  });
}

function authenticateAccountOnRequest(auth: ProductAuthService | undefined) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    let identity;
    try {
      identity = request.headers.authorization === undefined
        ? await auth?.authenticate(request.headers.cookie)
        : await auth?.authenticateGoogleAccessToken?.(request.headers.authorization);
    } catch {
      return reply.header("cache-control", "no-store").code(503).send({ error: "authentication_unavailable" });
    }
    if (identity?.authMethod !== "google") {
      return reply
        .header("cache-control", "no-store")
        .header("www-authenticate", 'Bearer realm="canvas-account"')
        .code(401)
        .send({ error: "authentication_required" });
    }
    REQUEST_IDENTITIES.set(request, identity);
  };
}

function registerGetRoute(
  app: FastifyInstance,
  path: string,
  handler: ApiHandler,
  auth: ProductAuthService | undefined,
): void {
  app.get(path, auth === undefined ? {} : { onRequest: authenticateCookieOnRequest(auth) }, async (request, reply) => {
    return callApiHandler(handler, {
      method: request.method,
      path: request.raw.url,
    }, request, reply, auth);
  });
}

function registerApiRoutes(app: FastifyInstance, handlers: ProductApiHandlers, auth?: ProductAuthService): void {
  app.get("/api/account/generation-interactions", { onRequest: authenticateAccountOnRequest(auth) }, async (request, reply) => {
    const actor = REQUEST_IDENTITIES.get(request);
    const taskId = (request.query as { taskId?: unknown }).taskId;
    if (typeof taskId !== "string" || !taskId || taskId.length > 240) return reply.code(400).send({ error: { code: "invalid_task_id", message: "A taskId is required." } });
    try {
      const interactions = actor === undefined ? [] : GENERATION_INTERACTIONS.get(app)?.broker.pending(actor.actorId, taskId) ?? [];
      return reply.header("cache-control", "no-store").send({ interactions });
    } catch { return reply.code(400).send({ error: { code: "invalid_task_id", message: "The taskId is invalid." } }); }
  });
  app.post("/api/account/generation-interactions/:interactionId", { onRequest: authenticateAccountOnRequest(auth), bodyLimit: 32_768 }, async (request, reply) => {
    const actor = REQUEST_IDENTITIES.get(request);
    const id = (request.params as { interactionId: string }).interactionId;
    try {
      const result = actor === undefined ? "unavailable" : GENERATION_INTERACTIONS.get(app)?.broker.respond(actor.actorId, id, request.body);
      return result === "accepted" ? reply.code(204).send() : reply.code(404).send({ error: { code: "interaction_unavailable", message: "This generation request is no longer waiting for a response." } });
    } catch { return reply.code(400).send({ error: { code: "invalid_interaction_response", message: "The response does not match the generation request." } }); }
  });
  const accountRoute = (method: "GET" | "POST" | "PUT" | "DELETE", path: string) => app.route({
    method,
    url: path,
    onRequest: authenticateAccountOnRequest(auth),
    ...(path.endsWith("/generate") ? { bodyLimit: GENERATION_REQUEST_BODY_LIMIT } : {}),
    handler: async (request, reply) => callApiHandler(handlers.workspace, {
      method: request.method,
      path: request.raw.url,
      ...(request.body === undefined ? {} : { body: request.body }),
    }, request, reply, auth),
  });
  accountRoute("GET", "/api/account/model-connection");
  accountRoute("POST", "/api/account/model-connection/test");
  accountRoute("POST", "/api/account/model-connection/generate");
  accountRoute("PUT", "/api/account/model-connection");
  accountRoute("DELETE", "/api/account/model-connection");
  registerGetRoute(app, "/api/workspace-access", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/access-requests", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/access-requests/me", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/access-requests", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/access-requests/:requestId/resolve", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/members", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/members/:actorId/role", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/members/:actorId/remove", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/api-tokens", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/api-tokens", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/api-tokens/:tokenId/revoke", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/webhooks", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/webhooks", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/webhooks/:subscriptionId/disable", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/webhooks/:subscriptionId/deliveries", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/webhook-deliveries", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/comments", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/comments", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/comments/:threadId/replies", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/comments/:threadId/status", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/share-links", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/share-links", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/share-links/:linkId/revoke", handlers.workspace, auth);
  registerGetRoute(app, "/api/share-links/:linkId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/presence", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/presence/sessions", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/presence/sessions/:sessionId/leave", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/workspace", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/canvases", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/canvases", handlers.workspace, auth);
  app.delete("/api/projects/:projectId/canvases/:canvasId", auth === undefined ? {} : { onRequest: authenticateCookieOnRequest(auth) }, async (request, reply) => callApiHandler(handlers.workspace, {
    method: request.method, path: request.raw.url, ...(request.body === undefined ? {} : { body: request.body }),
  }, request, reply, auth));
  registerGetRoute(app, "/api/projects/:projectId/membership", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/context", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/context", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/research-sources", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/research-sources", handlers.workspace, auth, 8 * 1_024 * 1_024);
  registerPostRoute(app, "/api/projects/:projectId/image-assets/uploads", handlers.workspace, auth, 28 * 1_024 * 1_024);
  registerGetRoute(app, "/api/projects/:projectId/image-assets/:revisionId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/image-assets/:revisionId/content", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/research-sources/:sourceId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/research-folders", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/research-folders", handlers.workspace, auth, 72 * 1_024 * 1_024);
  registerGetRoute(app, "/api/projects/:projectId/research-folders/:folderId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/research-folders/:folderId/syntheses", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/research-folders/:folderId/syntheses", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/research-folders/:folderId/syntheses/:synthesisId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/workflows", handlers.workflowGraph, auth);
  registerPostRoute(app, "/api/projects/:projectId/workflows", handlers.workflowGraph, auth);
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId",
    handlers.workflowGraph,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId/save",
    handlers.workflowGraph,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId/runs",
    handlers.workflowRun,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflows/:graphId/schedules",
    handlers.workflowSchedule,
    auth,
  );
  registerGetRoute(app, "/api/projects/:projectId/workflow-schedules", handlers.workflowSchedule, auth);
  registerGetRoute(app, "/api/projects/:projectId/workflow-schedules/:scheduleId", handlers.workflowSchedule, auth);
  registerGetRoute(app, "/api/projects/:projectId/workflow-schedules/:scheduleId/triggers", handlers.workflowSchedule, auth);
  registerPostRoute(app, "/api/projects/:projectId/workflow-schedules/:scheduleId/pause", handlers.workflowSchedule, auth);
  registerPostRoute(app, "/api/projects/:projectId/workflow-schedules/:scheduleId/resume", handlers.workflowSchedule, auth);
  registerGetRoute(app, "/api/projects/:projectId/workflow-models", handlers.workflowRun, auth);
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId",
    handlers.workflowRun,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/events",
    handlers.workflowRun,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/branches",
    handlers.workflowRun,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/cancel",
    handlers.workflowRun,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/workflow-runs/:runId/retry",
    handlers.workflowRun,
    auth,
  );
  registerPostRoute(app, "/api/projects/:projectId/workflow-runs/:runId/rerun", handlers.workflowRun, auth);
  registerGetRoute(app, "/api/projects/:projectId/workflow-runs/:runId/compare", handlers.workflowRun, auth);
  registerPostRoute(app, "/api/projects/:projectId/workflow-runs/:runId/promote", handlers.workflowRun, auth);
  registerPostRoute(app, "/api/projects/:projectId/workflow-runs/:runId/discard", handlers.workflowRun, auth);
  registerPostRoute(app, "/api/projects/:projectId/generations", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/generations/:generationId/resume", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/generations/:generationId/takeover", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/canvas-organization", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/placement-mutations", handlers.workspace, auth, APP_SOURCE_BODY_LIMIT);
  registerPostRoute(app, "/api/projects/:projectId/artifact-mutations", handlers.workspace, auth, APP_SOURCE_BODY_LIMIT);
  registerGetRoute(app, "/api/projects/:projectId/artifact-library", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/artifact-library/:artifactId/revisions", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/artifact-library/:artifactId/revisions/:revisionId", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/artifact-resource-uploads", handlers.workspace, auth, APP_SOURCE_BODY_LIMIT);
  registerGetRoute(app, "/api/projects/:projectId/artifact-resources/:hash", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/exports", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/artifact-exports/:exportId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/artifact-exports/:exportId/download", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/artifact-exports/:exportId/cancel", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/artifact-exports/:exportId/retry", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/artifact-drafts/:draftId", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/native-user-reviews", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/native-user-reviews", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/app-user-reviews", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/app-user-reviews", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/artifact-drafts/:draftId/checkpoint", handlers.workspace, auth, APP_SOURCE_BODY_LIMIT);
  registerPostRoute(app, "/api/projects/:projectId/artifact-drafts/:draftId/discard", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/board-history/undo", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/board-history/redo", handlers.workspace, auth);
  registerGetRoute(app, "/api/projects/:projectId/board-history", handlers.workspace, auth);
  registerGetRoute(
    app,
    "/api/projects/:projectId/generations/:generationId",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/generations/:generationId/drafts",
    handlers.workspace,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/drafts/:draftId/save",
    handlers.workspace,
    auth,
    APP_SOURCE_BODY_LIMIT,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/drafts/:draftId/keep",
    handlers.workspace,
    auth,
    APP_SOURCE_BODY_LIMIT,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/drafts/:draftId/discard",
    handlers.workspace,
    auth,
  );
  registerPostRoute(app, "/api/projects/:projectId/commands", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/undo", handlers.workspace, auth);
  registerPostRoute(app, "/api/projects/:projectId/redo", handlers.workspace, auth);
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions",
    handlers.workspace,
    auth,
  );
  registerPostRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/restore",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.svg",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.png",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.html",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.zip",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.pdf",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.pptx",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.docx",
    handlers.workspace,
    auth,
  );
  registerGetRoute(
    app,
    "/api/projects/:projectId/artifacts/:artifactId/revisions/:revisionId/export.xlsx",
    handlers.workspace,
    auth,
  );
  registerPostRoute(app, "/api/boards/:boardId/commands", handlers.boardCommand, auth);
  registerPostRoute(
    app,
    "/api/boards/:boardId/candidate-sets/:candidateSetId/apply",
    handlers.candidateApply,
    auth,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/candidate-sets/:candidateSetId/preview",
    handlers.candidateApply,
    auth,
  );
  registerPostRoute(app, "/api/boards/:boardId/undo", handlers.undoRedo, auth);
  registerPostRoute(app, "/api/boards/:boardId/redo", handlers.undoRedo, auth);
  registerGetRoute(app, "/api/boards/:boardId/presence/jobs", handlers.presence, auth);
  registerGetRoute(app, "/api/boards/:boardId/presence/jobs/:jobId", handlers.presence, auth);
  registerGetRoute(app, "/api/boards/:boardId/presence/members/:memberId", handlers.presence, auth);
  registerPostRoute(app, "/api/boards/:boardId/agent-tasks", handlers.agentLifecycle, auth);
  registerGetRoute(app, "/api/boards/:boardId/agent-tasks/:taskId", handlers.agentLifecycle, auth);
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/events",
    handlers.agentLifecycle,
    auth,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/candidate-sets",
    handlers.agentLifecycle,
    auth,
  );
  registerPostRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/retry",
    handlers.agentLifecycle,
    auth,
  );
  registerPostRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/cancel",
    handlers.agentLifecycle,
    auth,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/orchestration-runs",
    handlers.agentLifecycle,
    auth,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/orchestration-runs/:runId",
    handlers.agentLifecycle,
    auth,
  );
  registerGetRoute(
    app,
    "/api/boards/:boardId/agent-tasks/:taskId/orchestration-runs/:runId/artifacts/:artifactRef",
    handlers.agentLifecycle,
    auth,
  );
}

export async function createProductServer(
  options: ProductServerOptions = {},
): Promise<FastifyInstance> {
  const httpBoundary = normalizeHttpBoundary(options.httpBoundary);
  const apiHandlers = options.apiHandlers === undefined
    ? undefined
    : withApiHandlerExecutionDeadlines(
        validateApiHandlers(options.apiHandlers),
        httpBoundary.handlerExecutionTimeoutMs,
      );
  const app = Fastify({
    logger: options.logger ? { serializers: { req(request: FastifyRequest) {
      const url = request.url ?? "";
      return { method: request.method, url: url.startsWith("/api/auth/github-copilot/") ? url.split("?", 1)[0] : url, hostname: request.hostname, remoteAddress: request.ip };
    } } } : false,
    routerOptions: { maxParamLength: 512 },
    trustProxy: httpBoundary.trustProxyHops === 0 ? false : httpBoundary.trustProxyHops,
    requestTimeout: httpBoundary.requestTimeoutMs,
    keepAliveTimeout: httpBoundary.keepAliveTimeoutMs,
    maxRequestsPerSocket: httpBoundary.maxRequestsPerSocket,
  });
  const generationInteractions = options.generationInteractions ?? new GenerationInteractionBroker();
  const generationDeploymentGate = options.generationDeploymentGate ?? new GenerationDeploymentGate();
  GENERATION_INTERACTIONS.set(app, { broker: generationInteractions, gate: generationDeploymentGate });
  app.addHook("preClose", async () => {
    generationDeploymentGate.cancelAll(new Error("Generation server is shutting down."));
    generationInteractions.close();
  });
  app.server.headersTimeout = httpBoundary.headersTimeoutMs;
  app.server.maxHeadersCount = httpBoundary.maxHeadersCount;
  registerHttpBoundary(app, httpBoundary);
  registerAnonymousModelRoutes(app, httpBoundary.production, options.modelFetch ?? fetch, options.htmlAppInspector, options.auth);
  registerGitHubCopilotRoutes(app, options.auth, options.githubCopilot);

  app.get("/health", async () => ({ status: "ok" as const }));
  app.get("/ready", async (_request, reply) => {
    if (options.runtime?.isReady() ?? true) {
      return reply.code(200).send({ status: "ready" as const });
    }

    return reply.code(503).send({ status: "not_ready" as const });
  });

  if (apiHandlers !== undefined) {
    if (options.auth !== undefined) registerGoogleAuthRoutes(app, options.auth);
    registerApiRoutes(app, apiHandlers, options.auth);
    registerVersionedApiRoutes(app, apiHandlers, options.auth);
  }

  if (options.serveStatic ?? true) {
    const currentDirectory = dirname(fileURLToPath(import.meta.url));
    const clientDirectory = options.staticRoot === undefined
      ? resolve(currentDirectory, "../client")
      : resolve(options.staticRoot);

    if (!existsSync(clientDirectory)) {
      throw new Error(`Built client assets were not found at ${clientDirectory}.`);
    }

    const precompressedOriginals = new Set<string>();
    const collectPrecompressed = async (dir: string): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true });
      await Promise.all(entries.map(async (entry) => {
        const fullPath = resolve(dir, entry.name);
        if (entry.isDirectory()) {
          await collectPrecompressed(fullPath);
        } else if (entry.name.endsWith(".br")) {
          precompressedOriginals.add(fullPath.slice(0, -3));
        } else if (entry.name.endsWith(".gz")) {
          precompressedOriginals.add(fullPath.slice(0, -3));
        }
      }));
    };
    await collectPrecompressed(clientDirectory);

    await app.register(fastifyStatic, {
      root: clientDirectory,
      wildcard: false,
      preCompressed: true,
      cacheControl: false,
      etag: true,
      lastModified: true,
      globIgnore: ["**/*.br", "**/*.gz"],
      setHeaders: (res, filePath) => {
        if (isStaticImmutableAssetPath(clientDirectory, filePath)) {
          res.setHeader("Cache-Control", IMMUTABLE_STATIC_CACHE_CONTROL);
        } else {
          res.setHeader("Cache-Control", STATIC_REVALIDATE_CACHE_CONTROL);
        }
        if (
          filePath.endsWith(".br")
          || filePath.endsWith(".gz")
          || precompressedOriginals.has(filePath)
        ) {
          res.setHeader("Vary", "Accept-Encoding");
        }
      },
    });
  }

  app.setNotFoundHandler(async (request, reply) => {
    const requestPath = request.url.split("?", 1)[0];
    if (
      request.url.startsWith("/api/") ||
      requestPath === "/health" ||
      requestPath === "/ready"
    ) {
      return reply.code(404).send({ error: "not_found" });
    }

    if (options.serveStatic ?? true) {
      return reply.sendFile("index.html");
    }

    return reply.code(404).send({ error: "not_found" });
  });

  return app;
}
