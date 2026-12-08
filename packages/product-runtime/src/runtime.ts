import type { GoogleAuthStore, ProductRequestIdentity } from "./google-auth-store.js";
import type { ProjectApiTokenAuthenticationPort } from "./project-api-token.js";
import type { GitHubCopilotIntegration } from "./github-copilot-oauth.js";
import type { GenerationInteractionBroker } from "./generation-interaction-broker.js";
import { logRuntimeLoopError } from "./runtime-logging.js";

export interface RuntimePool {
  close(): Promise<void>;
}

export interface RuntimeWorker {
  run(): Promise<void>;
  stop(): Promise<void>;
}

export interface RuntimeRelay {
  run(): Promise<void>;
  stopAndDrain(): Promise<void>;
}

export interface RuntimeHttpServer {
  listen(): Promise<void>;
  close(): Promise<void>;
}

export type RuntimeApiHandler = (
  raw: unknown,
  identity?: ProductRequestIdentity,
) => Promise<{ statusCode: number; body: unknown; headers?: Record<string, string> }>;

export interface RuntimeComposition<TPool extends RuntimePool> {
  openPool(): Promise<TPool>;
  migrate(pool: TPool): Promise<void>;
  recover(pool: TPool): Promise<void>;
  buildLifecycle(pool: TPool): Promise<{
    generationInteractions?: GenerationInteractionBroker;
    githubCopilot?: GitHubCopilotIntegration;
    workspaceHandler: RuntimeApiHandler;
    workflowGraphHandler: RuntimeApiHandler;
    workflowRunHandler: RuntimeApiHandler;
    workflowScheduleHandler: RuntimeApiHandler;
    handler: RuntimeApiHandler;
    candidateHandler: RuntimeApiHandler;
    presenceHandler: RuntimeApiHandler;
    authStore: GoogleAuthStore;
    apiTokenStore: ProjectApiTokenAuthenticationPort;
    worker: RuntimeWorker;
    relay: RuntimeRelay;
  }>;
  buildHttp(input: {
    generationInteractions?: GenerationInteractionBroker;
    githubCopilot?: GitHubCopilotIntegration;
    workspaceHandler: RuntimeApiHandler;
    workflowGraphHandler: RuntimeApiHandler;
    workflowRunHandler: RuntimeApiHandler;
    workflowScheduleHandler: RuntimeApiHandler;
    handler: RuntimeApiHandler;
    candidateHandler: RuntimeApiHandler;
    presenceHandler: RuntimeApiHandler;
    authStore: GoogleAuthStore;
    apiTokenStore: ProjectApiTokenAuthenticationPort;
    isReady(): boolean;
  }): Promise<RuntimeHttpServer>;
}

type RuntimeState = "idle" | "starting" | "ready" | "stopping" | "stopped";

export class ProductRuntime<TPool extends RuntimePool> {
  readonly #composition: RuntimeComposition<TPool>;
  #state: RuntimeState = "idle";
  #pool: TPool | undefined;
  #worker: RuntimeWorker | undefined;
  #relay: RuntimeRelay | undefined;
  #http: RuntimeHttpServer | undefined;
  #workerRun: Promise<void> | undefined;
  #relayRun: Promise<void> | undefined;
  #backgroundError: unknown;
  #stopPromise: Promise<void> | undefined;

  constructor(composition: RuntimeComposition<TPool>) {
    this.#composition = composition;
  }

  isReady(): boolean {
    return this.#state === "ready" && this.#backgroundError === undefined;
  }

  async start(): Promise<void> {
    if (this.#state !== "idle") {
      throw new Error("ProductRuntime.start() may only be called once");
    }
    this.#state = "starting";
    try {
      this.#pool = await this.#composition.openPool();
      await this.#composition.migrate(this.#pool);
      await this.#composition.recover(this.#pool);
      const lifecycle = await this.#composition.buildLifecycle(this.#pool);
      this.#worker = lifecycle.worker;
      this.#relay = lifecycle.relay;
      this.#http = await this.#composition.buildHttp({
        ...(lifecycle.generationInteractions === undefined ? {} : { generationInteractions: lifecycle.generationInteractions }),
        ...(lifecycle.githubCopilot === undefined ? {} : { githubCopilot: lifecycle.githubCopilot }),
        workspaceHandler: lifecycle.workspaceHandler,
        workflowGraphHandler: lifecycle.workflowGraphHandler,
        workflowRunHandler: lifecycle.workflowRunHandler,
        workflowScheduleHandler: lifecycle.workflowScheduleHandler,
        handler: lifecycle.handler,
        candidateHandler: lifecycle.candidateHandler,
        presenceHandler: lifecycle.presenceHandler,
        authStore: lifecycle.authStore,
        apiTokenStore: lifecycle.apiTokenStore,
        isReady: () => this.isReady(),
      });
      this.#relayRun = this.#observe("relay", lifecycle.relay.run());
      this.#workerRun = this.#observe("worker", lifecycle.worker.run());
      await this.#http.listen();
      this.#state = "ready";
    } catch (error) {
      await this.#rollbackStart();
      throw error;
    }
  }

  async stop(): Promise<void> {
    if (this.#state === "stopped") return;
    if (this.#state === "idle") {
      this.#state = "stopped";
      return;
    }
    if (this.#stopPromise !== undefined) return this.#stopPromise;
    this.#state = "stopping";
    this.#stopPromise = this.#shutdown();
    return this.#stopPromise;
  }

  async #shutdown(): Promise<void> {
    const errors: unknown[] = [];
    await this.#attempt(() => this.#http?.close(), errors);
    await this.#attempt(() => this.#worker?.stop(), errors);
    await this.#attempt(() => this.#workerRun, errors);
    await this.#attempt(() => this.#relay?.stopAndDrain(), errors);
    await this.#attempt(() => this.#relayRun, errors);
    await this.#attempt(() => this.#pool?.close(), errors);
    this.#state = "stopped";
    if (errors.length > 0) throw new AggregateError(errors, "ProductRuntime shutdown failed");
  }

  async #observe(component: "worker" | "relay", promise: Promise<void>): Promise<void> {
    try {
      await promise;
    } catch (error) {
      logRuntimeLoopError(`product-runtime.${component}`, error);
      this.#backgroundError = error;
    }
  }

  async #attempt(operation: () => Promise<void> | undefined, errors: unknown[]): Promise<void> {
    try {
      await operation();
    } catch (error) {
      errors.push(error);
    }
  }

  async #rollbackStart(): Promise<void> {
    this.#state = "stopping";
    const errors: unknown[] = [];
    await this.#attempt(() => this.#http?.close(), errors);
    await this.#attempt(() => this.#worker?.stop(), errors);
    await this.#attempt(() => this.#workerRun, errors);
    await this.#attempt(() => this.#relay?.stopAndDrain(), errors);
    await this.#attempt(() => this.#relayRun, errors);
    await this.#attempt(() => this.#pool?.close(), errors);
    this.#state = "stopped";
  }
}
