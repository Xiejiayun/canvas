import { randomBytes } from "node:crypto";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createBrowserRunnerServer } from "../../apps/browser-runner/src/server.js";
import { PlaywrightBrowserSessionManager } from "../../apps/browser-runner/src/session-manager.js";
import { PlaywrightUiRenderer } from "../../apps/browser-runner/src/ui-renderer.js";
import { PlaywrightNativeRenderer } from "../../apps/browser-runner/src/native-renderer.js";

/** Real authenticated runner HTTP with compiled native assets; no rendering or transport mocks. */
export async function startNativeRunnerHttp(root: string, output: string) {
  await mkdir(output, { recursive: true });
  const token = randomBytes(32).toString("base64url");
  const tokenFile = resolve(output, "runner-token.tmp");
  const executablePath = process.env.BROWSER_EXECUTABLE_PATH ?? process.env.A26_CHROMIUM_PATH;
  const browser = executablePath ? { executablePath } : {};
  const app = createBrowserRunnerServer({ token,
    manager: new PlaywrightBrowserSessionManager({ maximumSessions: 1, allowPrivateNetwork: false, ...browser }),
    renderer: new PlaywrightUiRenderer({ maximumConcurrentRenders: 1, ...browser }),
    nativeRenderer: new PlaywrightNativeRenderer({ maximumConcurrentRenders: 1, ...browser, assetDirectory: resolve(root, "apps/browser-runner/dist/native-renderer") }),
    maximumNativeRequests: 1,
  });
  await writeFile(tokenFile, token, { mode: 0o600 });
  try {
    const url = await app.listen({ host: "127.0.0.1", port: 0 });
    return { url, tokenFile, async close() { try { await app.close(); } finally { await unlink(tokenFile); } } };
  } catch (error) { await app.close(); await unlink(tokenFile); throw error; }
}
