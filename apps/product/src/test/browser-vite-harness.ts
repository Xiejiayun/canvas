import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type InlineConfig, type ViteDevServer } from "vite";

import { BROWSER_TEST_OPTIMIZE_DEPS_INCLUDE, BROWSER_TEST_VITE_SEED_ENV } from "./browser-vite-global-setup";

const PRODUCT_ROOT = fileURLToPath(new URL("../..", import.meta.url));
export const BROWSER_TEST_MOUNT_TIMEOUT_MS = 60_000;

export function createIsolatedBrowserViteCache(cacheRoot: string, prefix = "vite-"): { cacheDir: string; cleanup: () => void } {
  mkdirSync(cacheRoot, { recursive: true });
  const cacheDir = mkdtempSync(resolve(cacheRoot, prefix));
  const seedDir = process.env[BROWSER_TEST_VITE_SEED_ENV];
  if (seedDir && existsSync(seedDir)) {
    cpSync(seedDir, cacheDir, { recursive: true });
  }
  return {
    cacheDir,
    cleanup() {
      if (dirname(cacheDir) !== cacheRoot) {
        throw new Error("Vite test cache escaped its cleanup directory.");
      }
      rmSync(cacheDir, { recursive: true, force: true });
    },
  };
}

export async function startWarmBrowserViteServer(
  config: InlineConfig,
  virtualEntries: readonly string[] = [],
): Promise<ViteDevServer> {
  const existingOptimize = config.optimizeDeps ?? {};
  const optimizeDeps = existingOptimize.noDiscovery
    ? existingOptimize
    : {
        ...existingOptimize,
        include: existingOptimize.entries !== undefined
          ? existingOptimize.include
          : [...new Set([...BROWSER_TEST_OPTIMIZE_DEPS_INCLUDE, ...(existingOptimize.include ?? [])])],
      };
  const vite = await createServer({
    root: PRODUCT_ROOT,
    configFile: false,
    appType: "custom",
    logLevel: "error",
    esbuild: { jsx: "automatic" },
    ...config,
    optimizeDeps,
    server: {
      host: "127.0.0.1",
      port: 0,
      hmr: false,
      watch: null,
      ...config.server,
    },
  });
  await vite.listen();
  try {
    const optimizer = vite.environments["client"]?.depsOptimizer;
    await optimizer?.scanProcessing;
    await Promise.all(optimizer?.metadata.depInfoList.map((dependency) => dependency.processing) ?? []);
    for (const entry of virtualEntries) {
      await vite.transformRequest(entry);
    }
    if (virtualEntries.length > 0) {
      await vite.waitForRequestsIdle();
      await optimizer?.scanProcessing;
      await Promise.all(optimizer?.metadata.depInfoList.map((dependency) => dependency.processing) ?? []);
    }
  } catch (error) {
    await vite.close();
    throw error;
  }
  return vite;
}
