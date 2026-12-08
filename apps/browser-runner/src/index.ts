import { createBrowserRunnerServer, createRotatingTokenFileReader } from "./server.js";
import { PlaywrightBrowserSessionManager } from "./session-manager.js";
import { PlaywrightUiRenderer } from "./ui-renderer.js";
import { FirefoxUiRenderer } from "./firefox-ui-renderer.js";
import { createNativeRenderer, nativeEngine } from "./native-renderer.js";

const SHUTDOWN_TIMEOUT_MS = 20_000;

function positiveInteger(name: string, fallback: number): number {
  const raw = process.env[name];
  const value = raw === undefined ? fallback : Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${name} must be a positive safe integer.`);
  return value;
}

async function start(): Promise<void> {
  const tokenFile = process.env["BROWSER_RUNNER_TOKEN_FILE"]?.trim();
  if (tokenFile === undefined || tokenFile.length === 0) throw new Error("BROWSER_RUNNER_TOKEN_FILE is required.");
  const getToken = createRotatingTokenFileReader(tokenFile);
  // Fail fast at boot if the initial token file is unreadable or invalid.
  await getToken();
  const nodeEnv = process.env["NODE_ENV"] ?? "development";
  const allowPrivateNetwork = process.env["BROWSER_RUNNER_ALLOW_PRIVATE_NETWORK"] === "true";
  if (nodeEnv === "production" && allowPrivateNetwork) throw new Error("Private Browser networking is forbidden in production.");
  const manager = new PlaywrightBrowserSessionManager({
    maximumSessions: positiveInteger("BROWSER_RUNNER_MAX_SESSIONS", 4),
    allowPrivateNetwork,
    ...(process.env["BROWSER_EXECUTABLE_PATH"] === undefined ? {} : { executablePath: process.env["BROWSER_EXECUTABLE_PATH"] }),
  });
  const uiEngine = process.env["BROWSER_RUNNER_UI_ENGINE"] ?? "chromium";
  if (uiEngine !== "chromium" && uiEngine !== "firefox") throw new Error("BROWSER_RUNNER_UI_ENGINE must be chromium or firefox.");
  const renderer = uiEngine === "firefox" ? new FirefoxUiRenderer({
    maximumConcurrentRenders: positiveInteger("BROWSER_RUNNER_MAX_RENDERS", 2),
    ...(process.env["BROWSER_RUNNER_FIREFOX_EXECUTABLE_PATH"] === undefined ? {} : { executablePath: process.env["BROWSER_RUNNER_FIREFOX_EXECUTABLE_PATH"] }),
  }) : new PlaywrightUiRenderer({
    maximumConcurrentRenders: positiveInteger("BROWSER_RUNNER_MAX_RENDERS", 2),
    ...(process.env["BROWSER_EXECUTABLE_PATH"] === undefined ? {} : { executablePath: process.env["BROWSER_EXECUTABLE_PATH"] }),
  });
  const maximumNativeRequests = positiveInteger("BROWSER_RUNNER_MAX_NATIVE_RENDERS", 2);
  const nativeRenderEngine = nativeEngine(process.env["BROWSER_RUNNER_NATIVE_ENGINE"]);
  const nativeExecutable = process.env[nativeRenderEngine === "firefox" ? "BROWSER_RUNNER_FIREFOX_EXECUTABLE_PATH" : "BROWSER_EXECUTABLE_PATH"];
  const nativeRenderer = createNativeRenderer(nativeRenderEngine, { maximumConcurrentRenders: maximumNativeRequests,
    ...(nativeExecutable === undefined ? {} : { executablePath: nativeExecutable }),
  });
  let shuttingDown = false;
  const app = createBrowserRunnerServer({
    getToken,
    isReady: () => !shuttingDown,
    manager,
    renderer,
    nativeRenderer,
    maximumNativeRequests,
    logger: true,
  });
  const host = process.env["HOST"]?.trim() || "0.0.0.0";
  const port = positiveInteger("PORT", 3200);
  if (port > 65_535) throw new Error("PORT must be at most 65535.");

  let shutdownPromise: Promise<void> | undefined;
  const shutdown = (signal: string): Promise<void> => {
    if (shutdownPromise !== undefined) return shutdownPromise;
    shuttingDown = true;
    console.info(`Shutting down Browser runner after ${signal}`);
    const forcedExit = setTimeout(() => {
      console.error(`Browser runner shutdown exceeded ${SHUTDOWN_TIMEOUT_MS}ms; forcing exit.`);
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forcedExit.unref();
    shutdownPromise = (async () => {
      try {
        await app.close();
        process.exitCode = 0;
      } catch (error) {
        console.error("Browser runner shutdown failed", error);
        process.exitCode = 1;
      } finally {
        clearTimeout(forcedExit);
      }
    })();
    return shutdownPromise;
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));

  await app.listen({ host, port });
}

await start();
