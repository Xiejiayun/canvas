import { lookup } from "node:dns/promises";
import { randomUUID } from "node:crypto";
import { request as requestHttp, type IncomingHttpHeaders } from "node:http";
import { request as requestHttps, type RequestOptions } from "node:https";
import { isIP } from "node:net";

import type {
  ClaimedProjectWebhookDelivery,
  PostgresProjectWebhookStore,
} from "@societas/persistence-postgres";

import type { RuntimeWorker } from "./runtime.js";
import { logRuntimeLoopError, nextBackoffMs } from "./runtime-logging.js";
import { deriveProjectWebhookSecret, signProjectWebhookPayload } from "./project-webhook.js";
import { isPublicResearchAddress, type ResolvedPublicAddress } from "./research-url-importer.js";

export interface ProjectWebhookDeliveryResponse {
  statusCode: number;
  headers: IncomingHttpHeaders;
}

export interface ProjectWebhookDeliveryRequest {
  endpoint: URL;
  address: ResolvedPublicAddress;
  body: Uint8Array;
  headers: Record<string, string>;
  signal: AbortSignal;
}

export interface ProjectWebhookDeliveryClientOptions {
  production: boolean;
  timeoutMs: number;
  resolve?: (hostname: string) => Promise<ResolvedPublicAddress[]>;
  request?: (input: ProjectWebhookDeliveryRequest) => Promise<ProjectWebhookDeliveryResponse>;
}

export type ProjectWebhookDeliveryResult =
  | { delivered: true; statusCode: number }
  | { delivered: false; errorCode: string; retryable?: false; statusCode?: number };

const MAX_WEBHOOK_PAYLOAD_BYTES = 512 * 1_024;

function hostname(url: URL): string {
  return url.hostname.startsWith("[") && url.hostname.endsWith("]")
    ? url.hostname.slice(1, -1)
    : url.hostname;
}

async function defaultResolve(value: string): Promise<ResolvedPublicAddress[]> {
  const results = await lookup(value, { all: true, verbatim: true });
  return results.flatMap((result) => result.family === 4 || result.family === 6
    ? [{ address: result.address, family: result.family }]
    : []);
}

async function defaultRequest(input: ProjectWebhookDeliveryRequest): Promise<ProjectWebhookDeliveryResponse> {
  return new Promise((resolve, reject) => {
    const options: RequestOptions = {
      protocol: input.endpoint.protocol,
      hostname: input.address.address,
      family: input.address.family,
      port: input.endpoint.port === "" ? (input.endpoint.protocol === "https:" ? 443 : 80) : Number(input.endpoint.port),
      path: `${input.endpoint.pathname}${input.endpoint.search}`,
      method: "POST",
      ...(isIP(hostname(input.endpoint)) === 0 ? { servername: hostname(input.endpoint) } : {}),
      signal: input.signal,
      headers: {
        host: input.endpoint.host,
        accept: "application/json",
        "content-type": "application/json; charset=utf-8",
        "content-length": input.body.byteLength,
        "accept-encoding": "identity",
        "user-agent": "SocietasCanvasWebhooks/1.0",
        ...input.headers,
      },
    };
    const onResponse = (response: import("node:http").IncomingMessage) => {
      let responseBytes = 0;
      response.on("data", (chunk: Buffer) => {
        responseBytes += chunk.byteLength;
        if (responseBytes > 64 * 1_024) response.destroy(new Error("webhook_response_too_large"));
      });
      response.on("end", () => resolve({ statusCode: response.statusCode ?? 0, headers: response.headers }));
      response.on("error", reject);
    };
    const request = input.endpoint.protocol === "https:"
      ? requestHttps(options, onResponse)
      : requestHttp(options, onResponse);
    request.on("error", reject);
    request.end(input.body);
  });
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("Webhook payload contains a non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value !== "object") throw new TypeError("Webhook payload contains a non-JSON value");
  const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}

export class SafeProjectWebhookDeliveryClient {
  readonly #production: boolean;
  readonly #timeoutMs: number;
  readonly #resolve: NonNullable<ProjectWebhookDeliveryClientOptions["resolve"]>;
  readonly #request: NonNullable<ProjectWebhookDeliveryClientOptions["request"]>;

  constructor(options: ProjectWebhookDeliveryClientOptions) {
    this.#production = options.production;
    this.#timeoutMs = options.timeoutMs;
    this.#resolve = options.resolve ?? defaultResolve;
    this.#request = options.request ?? defaultRequest;
  }

  async deliver(
    delivery: ClaimedProjectWebhookDelivery,
    secret: string,
    signedAt: number,
  ): Promise<ProjectWebhookDeliveryResult> {
    let endpoint: URL;
    try {
      endpoint = new URL(delivery.endpointUrl);
    } catch {
      return { delivered: false, errorCode: "invalid_endpoint", retryable: false };
    }
    const loopbackHttp = !this.#production
      && endpoint.protocol === "http:"
      && (endpoint.hostname === "127.0.0.1" || endpoint.hostname === "localhost" || endpoint.hostname === "[::1]");
    if (
      (endpoint.protocol !== "https:" && !loopbackHttp)
      || endpoint.username !== ""
      || endpoint.password !== ""
      || endpoint.hash !== ""
      || (this.#production && endpoint.port !== "")
    ) return { delivered: false, errorCode: "invalid_endpoint", retryable: false };
    let addresses: ResolvedPublicAddress[];
    try {
      addresses = await this.#resolve(hostname(endpoint));
    } catch {
      return { delivered: false, errorCode: "dns_failed" };
    }
    if (addresses.length === 0) return { delivered: false, errorCode: "dns_failed" };
    if (this.#production && addresses.some((address) => !isPublicResearchAddress(address.address, address.family))) {
      return { delivered: false, errorCode: "forbidden_address", retryable: false };
    }
    if (!this.#production && !loopbackHttp && addresses.some((address) => !isPublicResearchAddress(address.address, address.family))) {
      return { delivered: false, errorCode: "forbidden_address", retryable: false };
    }
    const body = Buffer.from(canonicalJson(delivery.payload), "utf8");
    if (body.byteLength > MAX_WEBHOOK_PAYLOAD_BYTES) {
      return { delivered: false, errorCode: "payload_too_large", retryable: false };
    }
    const signature = signProjectWebhookPayload(secret, signedAt, body);
    try {
      const response = await this.#request({
        endpoint,
        address: addresses[0]!,
        body,
        headers: {
          "x-canvas-webhook-signature": signature,
          "x-canvas-webhook-timestamp": String(signedAt),
          "x-canvas-delivery-id": delivery.deliveryId,
          "x-canvas-event-id": delivery.eventId,
        },
        signal: AbortSignal.timeout(this.#timeoutMs),
      });
      return response.statusCode >= 200 && response.statusCode < 300
        ? { delivered: true, statusCode: response.statusCode }
        : { delivered: false, errorCode: `http_${response.statusCode}`, statusCode: response.statusCode };
    } catch (error) {
      if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) {
        return { delivered: false, errorCode: "timeout" };
      }
      if (error instanceof Error && error.message === "webhook_response_too_large") return { delivered: false, errorCode: "response_too_large" };
      return { delivered: false, errorCode: "network_error" };
    }
  }
}

const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000, 24 * 60 * 60_000, 24 * 60 * 60_000] as const;

export interface ProjectWebhookWorkerOptions {
  store: Pick<PostgresProjectWebhookStore, "enqueueProjectEvents" | "claimDueDelivery" | "recordDeliveryAttempt">;
  client: Pick<SafeProjectWebhookDeliveryClient, "deliver">;
  tenantId: string;
  projectId: string;
  signingKey: Uint8Array;
  owner: string;
  pollMs: number;
  maxBackoffMs?: number;
  leaseMs: number;
  now?: () => string;
  newId?: () => string;
  onError?: (error: unknown, backoffMs: number) => void;
}

export class ProjectWebhookWorker implements RuntimeWorker {
  readonly #store: ProjectWebhookWorkerOptions["store"];
  readonly #client: ProjectWebhookWorkerOptions["client"];
  readonly #tenantId: string;
  readonly #projectId: string;
  readonly #signingKey: Uint8Array;
  readonly #owner: string;
  readonly #pollMs: number;
  readonly #maxBackoffMs: number;
  readonly #leaseMs: number;
  readonly #now: () => string;
  readonly #newId: () => string;
  readonly #onError: ((error: unknown, backoffMs: number) => void) | undefined;
  #stopRequested = false;
  #wake: (() => void) | undefined;

  constructor(options: ProjectWebhookWorkerOptions) {
    this.#store = options.store;
    this.#client = options.client;
    this.#tenantId = options.tenantId;
    this.#projectId = options.projectId;
    this.#signingKey = options.signingKey;
    this.#owner = options.owner;
    this.#pollMs = options.pollMs;
    this.#maxBackoffMs = Math.max(options.pollMs, options.maxBackoffMs ?? 5_000);
    this.#leaseMs = options.leaseMs;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#newId = options.newId ?? randomUUID;
    this.#onError = options.onError;
  }

  async run(): Promise<void> {
    const baseDelayMs = Math.max(100, this.#pollMs);
    let idleDelayMs = this.#pollMs;
    let errorDelayMs = 100;
    while (!this.#stopRequested) {
      let waitMs: number;
      try {
        const attempted = await this.runOnce();
        errorDelayMs = 100;
        if (attempted > 0) {
          idleDelayMs = this.#pollMs;
          continue;
        }
        waitMs = idleDelayMs;
        idleDelayMs = nextBackoffMs(idleDelayMs, baseDelayMs, this.#maxBackoffMs);
      } catch (error) {
        if (this.#stopRequested) break;
        waitMs = Math.min(errorDelayMs, this.#maxBackoffMs);
        errorDelayMs = nextBackoffMs(errorDelayMs, 100, this.#maxBackoffMs);
        logRuntimeLoopError("project-webhook-worker", error, {
          projectId: this.#projectId,
          backoffMs: waitMs,
        });
        this.#onError?.(error, waitMs);
      }
      if (this.#stopRequested) break;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, waitMs);
        timer.unref?.();
        this.#wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      this.#wake = undefined;
    }
  }

  async stop(): Promise<void> {
    this.#stopRequested = true;
    this.#wake?.();
  }

  async runOnce(): Promise<number> {
    const enqueueAt = this.#now();
    await this.#store.enqueueProjectEvents(this.#tenantId, this.#projectId, enqueueAt, this.#newId);
    let attempted = 0;
    while (attempted < 50 && !this.#stopRequested) {
      const claimAt = this.#now();
      const leaseToken = `${this.#owner}:${this.#newId()}`;
      const claimed = await this.#store.claimDueDelivery({
        tenantId: this.#tenantId,
        projectId: this.#projectId,
        now: claimAt,
        leaseToken,
        leaseUntil: new Date(Date.parse(claimAt) + this.#leaseMs).toISOString(),
      });
      if (claimed === undefined) break;
      attempted += 1;
      const signedAt = Math.floor(Date.parse(claimAt) / 1_000);
      const secret = deriveProjectWebhookSecret(this.#signingKey, this.#tenantId, this.#projectId, claimed.subscriptionId);
      const result = await this.#client.deliver(claimed, secret, signedAt);
      const attemptedAt = this.#now();
      const exhausted = claimed.attemptNumber >= 8 || (!result.delivered && result.retryable === false);
      const outcome = result.delivered ? "delivered" : exhausted ? "failed" : "retrying";
      const delay = result.delivered || exhausted ? undefined : RETRY_DELAYS_MS[claimed.attemptNumber - 1]!;
      await this.#store.recordDeliveryAttempt({
        tenantId: this.#tenantId,
        projectId: this.#projectId,
        deliveryId: claimed.deliveryId,
        leaseToken: claimed.leaseToken,
        attemptNumber: claimed.attemptNumber,
        attemptedAt,
        signedAt,
        outcome,
        ...(delay === undefined ? {} : { nextAttemptAt: new Date(Date.parse(attemptedAt) + delay).toISOString() }),
        ...(result.statusCode === undefined ? {} : { statusCode: result.statusCode }),
        ...(result.delivered ? {} : { errorCode: result.errorCode }),
      });
    }
    return attempted;
  }
}
