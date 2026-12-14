import { cpSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { defineConfig } from "tsup";

export default defineConfig(options => {
  const httpOnly = options.env?.HTTP_ONLY === "true";
  return {
    entry: httpOnly ? ["src/index.ts"] : ["src/index.ts", "src/stdio.ts"],
    format: ["esm"], platform: "node", target: "node24", outDir: "dist", clean: true,
    splitting: false,
    removeNodeProtocol: false,
    external: ["@societas/browser-runner/offline"],
    noExternal: [/^@societas\/(?!browser-runner)/, "fflate"],
    banner: { js: 'import { createRequire as createBundledRequire } from "node:module"; const require = createBundledRequire(import.meta.url);' },
    onSuccess: async () => {
      if (httpOnly) return;
      const path = createRequire(import.meta.url).resolve("@societas/poster-core/assets/text-runtime/manifest.json");
      cpSync(dirname(path), "dist/poster-text-runtime", { recursive: true });
    },
  };
});
