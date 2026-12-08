import { createServer } from "node:http";

const LEASE_DURATION_MS = 15 * 60 * 1_000;
const LEASE_ID = /^[a-z0-9-]{1,80}$/u;
export const DEFAULT_GENERATION_CONTROL_PORT = 3001;

export function parseGenerationControlPort(
  env: Readonly<Record<string, string | undefined>>,
  appPort: number,
): number {
  const raw = env["GENERATION_CONTROL_PORT"]?.trim();
  const port = raw === undefined || raw.length === 0 ? DEFAULT_GENERATION_CONTROL_PORT : Number(raw);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error("GENERATION_CONTROL_PORT must be an integer from 1 through 65535.");
  }
  if (port === appPort) {
    throw new Error(`GENERATION_CONTROL_PORT (${port}) must not match PORT (${appPort}).`);
  }
  return port;
}

/** Tracks only interactive HTTP generations owned by this Product process. */
export class GenerationDeploymentGate {
  readonly #active = new Set<AbortController>();
  readonly #now: () => number;
  #lease: { id: string; expiresAt: number } | undefined;

  constructor(now: () => number = Date.now) { this.#now = now; }

  #expire(): void {
    if (this.#lease !== undefined && this.#lease.expiresAt <= this.#now()) this.#lease = undefined;
  }

  tryStart(controller: AbortController): boolean {
    this.#expire();
    if (this.#lease !== undefined) return false;
    this.#active.add(controller);
    return true;
  }

  finish(controller: AbortController): void { this.#active.delete(controller); }

  cancelAll(reason: Error): void {
    for (const controller of this.#active) controller.abort(reason);
  }

  status() {
    this.#expire();
    return {
      protocolVersion: 1 as const,
      draining: this.#lease !== undefined,
      activeGenerations: this.#active.size,
      leaseId: this.#lease?.id ?? null,
      leaseExpiresAt: this.#lease?.expiresAt ?? null,
    };
  }

  drain(leaseId: string): boolean {
    if (!LEASE_ID.test(leaseId)) throw new TypeError("Invalid deployment lease id.");
    this.#expire();
    if (this.#lease !== undefined && this.#lease.id !== leaseId) return false;
    this.#lease = { id: leaseId, expiresAt: this.#now() + LEASE_DURATION_MS };
    return true;
  }

  renew(leaseId: string): boolean {
    if (!LEASE_ID.test(leaseId)) throw new TypeError("Invalid deployment lease id.");
    this.#expire();
    if (this.#lease?.id !== leaseId) return false;
    this.#lease.expiresAt = this.#now() + LEASE_DURATION_MS;
    return true;
  }

  resume(leaseId: string): boolean {
    if (!LEASE_ID.test(leaseId)) throw new TypeError("Invalid deployment lease id.");
    this.#expire();
    if (this.#lease?.id !== leaseId) return false;
    this.#lease = undefined;
    return true;
  }
}

/** Separate loopback listener: deployment controls are never public app routes. */
export async function startGenerationDeploymentControl(gate: GenerationDeploymentGate, options: { port?: number } = {}): Promise<{ address: string; close(): Promise<void> }> {
  const server = createServer({ maxHeaderSize: 4_096, requestTimeout: 10_000 }, (request, response) => {
    const send = (statusCode: number, body: unknown) => {
      response.writeHead(statusCode, { "content-type": "application/json", "cache-control": "no-store", connection: "close" });
      response.end(JSON.stringify(body));
    };
    if (request.headers["transfer-encoding"] !== undefined || (request.headers["content-length"] !== undefined && request.headers["content-length"] !== "0")) {
      request.resume();
      send(400, { error: "request_body_not_allowed" });
      return;
    }
    if (request.method === "GET" && request.url === "/status") {
      send(200, gate.status());
      return;
    }
    const leaseId = request.url?.startsWith("/drain/") ? request.url.slice("/drain/".length) : undefined;
    if (leaseId === undefined || !["POST", "PUT", "DELETE"].includes(request.method ?? "")) {
      send(404, { error: "not_found" });
      return;
    }
    if (!LEASE_ID.test(leaseId)) {
      send(400, { error: "invalid_lease_id" });
      return;
    }
    const accepted = request.method === "POST" ? gate.drain(leaseId) : request.method === "PUT" ? gate.renew(leaseId) : gate.resume(leaseId) || gate.status().leaseId === null;
    send(accepted ? 200 : 409, accepted ? gate.status() : { error: "deployment_lease_conflict" });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 3001, "127.0.0.1", () => { server.removeListener("error", reject); resolve(); });
  });
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Deployment control listener did not bind to loopback.");
  let closing: Promise<void> | undefined;
  return {
    address: `http://${address.address}:${address.port}`,
    close() {
      closing ??= new Promise<void>((resolve, reject) => server.close(error => { if (error) reject(error); else resolve(); }));
      return closing;
    },
  };
}
