import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const PRODUCT_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CACHE_BASE = resolve(PRODUCT_ROOT, "node_modules/.cache/browser-test-vite-seed");

export const BROWSER_TEST_VITE_SEED_ENV = "CANVAS_BROWSER_TEST_VITE_SEED_DIR";
export const BROWSER_TEST_OPTIMIZE_DEPS_INCLUDE = ["react-dom", "react-dom/client"] as const;

export async function setup(): Promise<() => Promise<void>> {
  mkdirSync(CACHE_BASE, { recursive: true });
  const seedDir = mkdtempSync(resolve(CACHE_BASE, "seed-"));
  const vite = await createServer({
    root: PRODUCT_ROOT,
    cacheDir: seedDir,
    configFile: false,
    appType: "custom",
    logLevel: "error",
    esbuild: { jsx: "automatic" },
    optimizeDeps: { include: [...BROWSER_TEST_OPTIMIZE_DEPS_INCLUDE] },
    server: { host: "127.0.0.1", port: 0, hmr: false, watch: null },
  });
  try {
    await vite.listen();
    const optimizer = vite.environments["client"]?.depsOptimizer;
    await optimizer?.scanProcessing;
    await Promise.all(optimizer?.metadata.depInfoList.map((dependency) => dependency.processing) ?? []);
  } finally {
    await vite.close();
  }
  process.env[BROWSER_TEST_VITE_SEED_ENV] = seedDir;
  return async () => {
    delete process.env[BROWSER_TEST_VITE_SEED_ENV];
    if (dirname(seedDir) !== CACHE_BASE) {
      throw new Error("Vite browser-test seed directory escaped its cleanup root.");
    }
    if (existsSync(seedDir)) {
      rmSync(seedDir, { recursive: true, force: true });
    }
  };
}
