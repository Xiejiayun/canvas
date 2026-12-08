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
import { GenerationDeploymentGate, startGenerationDeploymentControl } from "./generation-deployment.js";

const unavailableHandler: ApiHandler = async () => ({
  statusCode: 501,
  body: {
    rejection: {
      code: "product_route_not_available",
      message: "This product route is not available in the lifecycle Demo runtime.",
    },
  },
});

function createHttpFactory(config: ProductRuntimeConfig): PostgresRuntimeHttpFactory {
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
          headersTimeoutMs: Math.max(
            config.httpHeadersTimeoutMs ?? 15_000,
            Math.min(60_000, (config.httpKeepAliveTimeoutMs ?? 5_000) + 1_000),
          ),
          requestTimeoutMs: config.httpRequestTimeoutMs ?? 330_000,
          handlerExecutionTimeoutMs: config.httpHandlerExecutionTimeoutMs ?? 300_000,
          keepAliveTimeoutMs: config.httpKeepAliveTimeoutMs ?? 5_000,
          maxHeadersCount: config.httpMaxHeadersCount ?? 64,
          maxRequestsPerSocket: config.httpMaxRequestsPerSocket ?? 100,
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
          if (config.nodeEnv === "production") deploymentControl = await startGenerationDeploymentControl(generationDeploymentGate);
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
const runtime = new ProductRuntime(
  createPostgresRuntimeComposition(config, createHttpFactory(config)),
);

async function shutdown(signal: string): Promise<void> {
  console.info(`Shutting down product runtime after ${signal}`);
  try {
    await runtime.stop();
    process.exitCode = 0;
  } catch (error) {
    console.error("Product runtime shutdown failed", error);
    process.exitCode = 1;
  }
}

try {
  await runtime.start();
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
} catch (error) {
  console.error("Product runtime startup failed", error);
  process.exitCode = 1;
}
