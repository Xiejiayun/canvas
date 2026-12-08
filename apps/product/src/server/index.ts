import {
  createPostgresRuntimeComposition,
  HttpHtmlAppInspector,
  parseProductRuntimeConfig,
  ProductRuntime,
  type PostgresRuntimeHttpFactory,
  type ProductRuntimeConfig,
} from "@societas/product-runtime";
import { readFile } from "node:fs/promises";

import { createProductServer, type ApiHandler } from "./app.js";
import { createGoogleAuthService } from "./google-auth.js";
import { GenerationDeploymentGate, parseGenerationControlPort, startGenerationDeploymentControl } from "./generation-deployment.js";

const unavailableHandler: ApiHandler = async () => ({
  statusCode: 501,
  body: {
    rejection: {
      code: "product_route_not_available",
      message: "This product route is not available in the lifecycle Demo runtime.",
    },
  },
});

const DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 65_000;
const DEFAULT_MAX_REQUESTS_PER_SOCKET = 1_000;
const SHUTDOWN_TIMEOUT_MS = 20_000;

function createHttpFactory(config: ProductRuntimeConfig, generationControlPort: number | undefined): PostgresRuntimeHttpFactory {
  return {
    async build(input) {
      const googleClientSecret = config.googleClientSecret
        ?? (config.googleClientSecretFile === undefined
          ? undefined
          : (await readFile(config.googleClientSecretFile, "utf8")).trim());
      if (config.googleAuthEnabled && (googleClientSecret === undefined || googleClientSecret.length === 0)) {
        throw new Error("Google client secret is empty");
      }
      const auth = createGoogleAuthService({
        store: input.authStore,
        apiTokens: input.apiTokenStore,
        googleEnabled: config.googleAuthEnabled,
        clientId: config.googleClientId,
        clientSecret: googleClientSecret,
        redirectUri: config.googleRedirectUri,
        allowedEmails: config.authAllowedEmails,
        allowedDomains: config.authAllowedDomains,
        sessionTtlMs: config.authSessionTtlMs,
        cookieSecure: config.authCookieSecure,
        developmentAuth: config.devAuthEnabled,
        developmentActorId: config.callerActorId,
      });
      const generationDeploymentGate = new GenerationDeploymentGate();
      const keepAliveTimeoutMs = process.env["HTTP_KEEP_ALIVE_TIMEOUT_MS"] === undefined
        ? DEFAULT_KEEP_ALIVE_TIMEOUT_MS
        : (config.httpKeepAliveTimeoutMs ?? DEFAULT_KEEP_ALIVE_TIMEOUT_MS);
      const maxRequestsPerSocket = process.env["HTTP_MAX_REQUESTS_PER_SOCKET"] === undefined
        ? DEFAULT_MAX_REQUESTS_PER_SOCKET
        : (config.httpMaxRequestsPerSocket ?? DEFAULT_MAX_REQUESTS_PER_SOCKET);
      const headersTimeoutMs = Math.max(
        config.httpHeadersTimeoutMs ?? 15_000,
        Math.min(120_000, keepAliveTimeoutMs + 1_000),
      );
      const app = await createProductServer({
        generationDeploymentGate,
        ...(config.browserRunnerUrl === undefined || config.browserRunnerTokenFile === undefined ? {} : {
          htmlAppInspector: new HttpHtmlAppInspector({ baseUrl: config.browserRunnerUrl, tokenFile: config.browserRunnerTokenFile, timeoutMs: config.browserRunnerTimeoutMs }),
        }),
        ...(input.generationInteractions === undefined ? {} : { generationInteractions: input.generationInteractions }),
        ...(input.githubCopilot === undefined ? {} : { githubCopilot: input.githubCopilot }),
        logger: true,
        runtime: { isReady: input.isReady },
        auth,
        httpBoundary: {
          production: config.nodeEnv === "production",
          ...(config.publicOrigin === undefined ? {} : { publicOrigin: config.publicOrigin }),
          trustProxyHops: config.httpTrustProxyHops ?? (config.nodeEnv === "production" ? 1 : 0),
          headersTimeoutMs,
          requestTimeoutMs: config.httpRequestTimeoutMs ?? 330_000,
          handlerExecutionTimeoutMs: config.httpHandlerExecutionTimeoutMs ?? 300_000,
          keepAliveTimeoutMs,
          maxHeadersCount: config.httpMaxHeadersCount ?? 64,
          maxRequestsPerSocket,
          rateLimit: {
            windowMs: config.httpRateLimitWindowMs ?? 60_000,
            authMax: config.httpRateLimitAuthMax ?? 30,
            readMax: config.httpRateLimitReadMax ?? 600,
            writeMax: config.httpRateLimitWriteMax ?? 120,
            maxEntries: config.httpRateLimitMaxEntries ?? 10_000,
          },
        },
        apiHandlers: {
          workspace: input.workspaceHandler,
          workflowGraph: input.workflowGraphHandler,
          workflowRun: input.workflowRunHandler,
          workflowSchedule: input.workflowScheduleHandler,
          boardCommand: unavailableHandler,
          candidateApply: input.candidateHandler,
          undoRedo: unavailableHandler,
          presence: input.presenceHandler,
          agentLifecycle: input.handler,
        },
      });
      let deploymentControl: Awaited<ReturnType<typeof startGenerationDeploymentControl>> | undefined;
      return {
        async listen() {
          if (config.nodeEnv === "production") {
            deploymentControl = await startGenerationDeploymentControl(generationDeploymentGate, {
              ...(generationControlPort === undefined ? {} : { port: generationControlPort }),
            });
          }
          await app.listen({ host: config.host, port: config.port });
        },
        async close() {
          try { await app.close(); }
          finally { await deploymentControl?.close(); }
        },
      };
    },
  };
}

const config = parseProductRuntimeConfig(process.env);
const generationControlPort = config.nodeEnv === "production" || process.env["GENERATION_CONTROL_PORT"] !== undefined
  ? parseGenerationControlPort(process.env, config.port)
  : undefined;
const runtime = new ProductRuntime(
  createPostgresRuntimeComposition(config, createHttpFactory(config, generationControlPort)),
);

let shutdownPromise: Promise<void> | undefined;
let started = false;
let startupPromise: Promise<void> | undefined;

function shutdown(signal: string): Promise<void> {
  if (shutdownPromise !== undefined) return shutdownPromise;
  console.info(`Shutting down product runtime after ${signal}`);
  const forcedExit = setTimeout(() => {
    console.error(`Product runtime shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms; forcing exit.`);
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forcedExit.unref();
  shutdownPromise = (async () => {
    try {
      if (!started && startupPromise !== undefined) {
        await Promise.race([
          startupPromise.catch(() => undefined),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, Math.floor(SHUTDOWN_TIMEOUT_MS / 2));
            timer.unref();
          }),
        ]);
      }
      await runtime.stop();
      process.exitCode = 0;
    } catch (error) {
      console.error("Product runtime shutdown failed", error);
      process.exitCode = 1;
    } finally {
      clearTimeout(forcedExit);
    }
  })();
  return shutdownPromise;
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));

try {
  startupPromise = runtime.start();
  await startupPromise;
  started = true;
} catch (error) {
  console.error("Product runtime startup failed", error);
  process.exitCode = 1;
  await runtime.stop().catch(() => undefined);
}
